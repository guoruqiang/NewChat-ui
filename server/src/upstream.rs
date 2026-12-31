//! 访问 New API。所有对外请求只从这里发出，地址只来自部署配置。
use axum::{
    body::Bytes,
    http::{HeaderMap, HeaderValue, Method, header},
};
use std::time::Duration;
use tokio::sync::watch;

/// 只转发这些请求头。浏览器带来的其他内容不会送到上游。最后两项用于官方的对话压缩：固定会话，声明支持。
const FORWARDED: [header::HeaderName; 5] = [
    header::AUTHORIZATION,
    header::CONTENT_TYPE,
    header::ACCEPT,
    header::HeaderName::from_static("session-id"),
    header::HeaderName::from_static("x-codex-beta-features"),
];
const FROM: &str = "x-forwarded-for";

pub struct Upstream {
    base: Option<String>,
    http: reqwest::Client,
    ready: watch::Sender<Option<bool>>,
}

impl Upstream {
    pub fn new(base: Option<String>, connect: Duration) -> reqwest::Result<Self> {
        // 不跟随重定向，密钥不会被带到别处。不重试、不复用空闲连接，才能分清请求有没有送达。
        // 不读取系统代理变量，密钥不会意外经过代理。
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .no_proxy()
            .referer(false)
            .http1_only()
            .pool_max_idle_per_host(0)
            .connect_timeout(connect)
            .build()?;
        let ready = watch::channel(if base.is_none() { Some(false) } else { None }).0;
        Ok(Upstream { base, http, ready })
    }

    /// 请求体已经收齐。返回的错误可以用 `is_connect` 判断有没有发出。
    pub async fn send(&self, method: Method, path: &str, headers: HeaderMap, body: Bytes) -> reqwest::Result<reqwest::Response> {
        let base = self.base.as_deref().unwrap_or_default();
        self.http.request(method, format!("{base}{path}")).headers(headers).body(body).send().await
    }

    /// 不带密钥请求一次模型列表。任何兼容服务都会回答 JSON，静态站点只会回答网页。
    /// 容器里访问不到 New API 时先让浏览器直连，连上后自动启用，之后不再改回。
    pub async fn watch(&self, limit: Duration, again: Duration) {
        while *self.ready.borrow() != Some(true) && self.base.is_some() {
            let found = match tokio::time::timeout(limit, self.send(Method::GET, "/v1/models", HeaderMap::new(), Bytes::new())).await {
                Ok(Ok(response)) => json(response.headers()),
                _ => false,
            };
            if found {
                tracing::info!("已连上 New API，对话和生图由后端处理");
            } else if self.ready.borrow().is_none() {
                tracing::warn!("后端连不上 New API，暂时由浏览器直连。请检查 API_UPSTREAM，容器里的 localhost 是容器自己。之后每分钟重试一次");
            }
            self.ready.send_replace(Some(found));
            if !found {
                tokio::time::sleep(again).await;
            }
        }
    }

    /// 等第一次检查有结果。
    pub async fn ready(&self) -> bool {
        let mut ready = self.ready.subscribe();
        ready.wait_for(Option::is_some).await.is_ok_and(|ready| *ready == Some(true))
    }

    pub fn state(&self) -> &'static str {
        match (*self.ready.borrow(), &self.base) {
            (Some(true), _) => "ok",
            (_, None) => "unset",
            _ => "unreachable",
        }
    }
}

fn json(headers: &HeaderMap) -> bool {
    headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).is_some_and(|v| v.to_lowercase().contains("json"))
}

/// 挑出要转发的请求头，并追加来源地址。否则在 New API 看来全站用户是同一个 IP。
pub fn forwarded(headers: &HeaderMap, peer: std::net::IpAddr) -> HeaderMap {
    let mut out = HeaderMap::new();
    for name in FORWARDED {
        if let Some(value) = headers.get(&name) {
            out.insert(name, value.clone());
        }
    }
    let known = headers.get(FROM).and_then(|v| v.to_str().ok()).map(|v| format!("{v}, ")).unwrap_or_default();
    if let Ok(value) = HeaderValue::from_str(&format!("{known}{}", peer.to_canonical())) {
        out.insert(FROM, value);
    }
    out
}
