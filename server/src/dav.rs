//! 转发网盘请求，供不允许网页直接连接的网盘使用。
//! 请求里只有服务编号，地址来自程序和部署配置。账号和内容不落盘、不记日志。
use crate::{
    App,
    error::{Code, Failure},
};
use axum::{
    body::Body,
    extract::{Request, State},
    http::{HeaderMap, Method, StatusCode, header},
    response::Response,
};
use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

/// 只能访问网盘里的这个目录。
const ROOT: &str = "NewChat-ui";
/// 同时转发的总数和每个网盘账号的上限。
const TOTAL: usize = 32;
const PER_ACCOUNT: usize = 6;
/// 账号不对时晚一点回答，避免被用来猜密码。
const WRONG: Duration = Duration::from_secs(1);
const FORWARDED: [header::HeaderName; 4] = [header::AUTHORIZATION, header::CONTENT_TYPE, header::IF_MATCH, header::IF_NONE_MATCH];

#[derive(Debug, PartialEq)]
pub struct Server {
    pub id: String,
    pub name: String,
    /// 末尾不带斜杠。
    pub base: String,
}

impl Server {
    /// 编号由地址算出。部署方改了地址，用户保存的编号随之失效，账号不会发到别的网盘。
    pub fn new(name: &str, base: String) -> Self {
        let id = Sha256::digest(&base)[..8].iter().map(|byte| format!("{byte:02x}")).collect();
        Server { id, name: name.into(), base }
    }
}

pub struct Dav {
    servers: Vec<Server>,
    http: reqwest::Client,
    total: Arc<Semaphore>,
    accounts: Arc<Mutex<HashMap<[u8; 32], usize>>>,
}

/// 占用一个名额，转发结束时归还。
struct Turn {
    _permit: OwnedSemaphorePermit,
    accounts: Arc<Mutex<HashMap<[u8; 32], usize>>>,
    account: [u8; 32],
}
impl Drop for Turn {
    fn drop(&mut self) {
        let mut accounts = self.accounts.lock().unwrap_or_else(|lock| lock.into_inner());
        if let Some(count) = accounts.get_mut(&self.account) {
            *count -= 1;
            if *count == 0 {
                accounts.remove(&self.account);
            }
        }
    }
}

impl Dav {
    pub fn new(servers: Vec<Server>, connect: Duration) -> reqwest::Result<Self> {
        // 不跟随重定向，账号不会被带到别处。
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .referer(false)
            .user_agent(ROOT)
            .pool_idle_timeout(Duration::from_secs(20))
            .connect_timeout(connect)
            .build()?;
        Ok(Dav { servers, http, total: Arc::new(Semaphore::new(TOTAL)), accounts: Default::default() })
    }

    fn turn(&self, account: &[u8]) -> Option<Turn> {
        let account = Sha256::digest(account).into();
        let permit = self.total.clone().try_acquire_owned().ok()?;
        let mut accounts = self.accounts.lock().unwrap_or_else(|lock| lock.into_inner());
        let count = accounts.entry(account).or_default();
        if *count >= PER_ACCOUNT {
            return None;
        }
        *count += 1;
        Some(Turn { _permit: permit, accounts: self.accounts.clone(), account })
    }
}

/// 同步用到的文件名只有这些字符。带编码、反斜杠或 `..` 的写法都不放行。
fn allowed(path: &str) -> bool {
    let mut parts = path.strip_suffix('/').unwrap_or(path).split('/');
    path.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'-' | b'.'))
        && parts.next() == Some(ROOT)
        && parts.all(|part| !part.is_empty() && !part.starts_with('.'))
}

pub async fn forward(State(app): State<Arc<App>>, request: Request) -> Result<Response, Failure> {
    let (parts, body) = request.into_parts();
    let missing = || Failure::new(Code::NotFound, "后端不转发这个网盘地址。");
    let (id, path) = parts.uri.path().strip_prefix("/backend/dav/").and_then(|rest| rest.split_once('/')).ok_or_else(missing)?;
    let server = app.dav.servers.iter().find(|server| server.id == id).ok_or_else(missing)?;
    let known = matches!(parts.method, Method::GET | Method::PUT | Method::DELETE) || matches!(parts.method.as_str(), "MKCOL" | "PROPFIND");
    if !known || !allowed(path) || parts.uri.query().is_some() {
        return Err(missing());
    }
    let account = parts.headers.get(header::AUTHORIZATION).filter(|value| value.as_bytes().starts_with(b"Basic "));
    let account = account.ok_or(Failure::new(Code::BadRequest, "请求缺少网盘账号。"))?;
    let turn = app.dav.turn(account.as_bytes()).ok_or(Failure::of(Code::Busy))?;

    let mut headers = HeaderMap::new();
    for name in FORWARDED {
        if let Some(value) = parts.headers.get(&name) {
            headers.insert(name, value.clone());
        }
    }
    // 不允许一次列出整个网盘。
    if parts.method.as_str() == "PROPFIND" {
        let depth = if parts.headers.get("depth").is_some_and(|value| value == "1") { "1" } else { "0" };
        headers.insert("depth", header::HeaderValue::from_static(depth));
    }
    let (body, held) = app.jobs.receive(body).await?;
    let sending = app.dav.http.request(parts.method, format!("{}/{path}", server.base)).headers(headers).body(body).send();
    let answer = tokio::select! {
        _ = app.jobs.closing.cancelled() => return Err(Failure::new(Code::Restarted, "后端已重启，同步没有完成，请重试。")),
        answer = tokio::time::timeout(app.jobs.limits.idle, sending) => {
            answer.map_err(|_| Failure::new(Code::Timeout, "等待网盘超时，同步没有完成。"))?
        }
    };
    drop(held);
    let answer = answer.map_err(|error| {
        if error.is_connect() {
            Failure::new(Code::Unreachable, "后端没有连上网盘，请稍后重试。")
        } else {
            Failure::new(Code::Interrupted, "与网盘的连接中断，同步没有完成。")
        }
    })?;
    if answer.status() == StatusCode::UNAUTHORIZED {
        tokio::time::sleep(WRONG).await;
    }
    // 按文件返回，不让浏览器当网页打开。不带 WWW-Authenticate，否则会弹出浏览器自带的登录框。
    let mut response = Response::builder()
        .status(answer.status())
        .header("x-accel-buffering", "no")
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::CONTENT_DISPOSITION, "attachment");
    for name in [header::ETAG, header::RETRY_AFTER] {
        if let Some(value) = answer.headers().get(&name) {
            response = response.header(name, value);
        }
    }
    let closing = app.jobs.closing.clone().cancelled_owned();
    let body = answer.bytes_stream().take_until(closing).map(move |part| {
        let _ = &turn;
        part
    });
    Ok(response.body(Body::from_stream(body)).expect("响应头来自合法的响应"))
}
