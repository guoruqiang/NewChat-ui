//! 网页文件和响应头。规则与 v0.4.0 的容器一致。
use crate::App;
use axum::{
    body::Body,
    extract::{Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, Uri, header},
    response::{IntoResponse, Response},
};
use std::{io::ErrorKind, path::Path, sync::Arc};
use tower_http::services::ServeDir;

const ICONS: [&str; 4] = ["/favicon.ico", "/favicon-32.png", "/icon-192.png", "/apple-touch-icon.png"];

pub struct Site {
    files: ServeDir,
    settings: crate::config::Settings,
    main: HeaderValue,
    widget: HeaderValue,
    runner: HeaderValue,
}

impl Site {
    pub fn new(web: &Path, settings: crate::config::Settings, policy: &crate::config::Policy) -> Self {
        let crate::config::Policy { connect, frame, ancestors } = policy;
        let value = |text: String| HeaderValue::from_str(&text).expect("来源已经检查过");
        let main = format!(
            "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self'; \
             img-src 'self' data: blob: https:; media-src 'self' data: blob:; connect-src {connect}; frame-src {frame}; worker-src 'self'; \
             frame-ancestors {ancestors}; base-uri 'none'; form-action 'self'; object-src 'none'"
        );
        // 小工具和运行代码的页面没有同源权限，也不能联网。
        let sandbox = |rules: &str| {
            format!(
                "default-src 'none'; {rules}; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; \
                 sandbox allow-scripts; frame-ancestors {ancestors}"
            )
        };
        Site {
            files: ServeDir::new(web).append_index_html_on_directories(false).precompressed_br().precompressed_gzip(),
            settings,
            main: value(main),
            widget: value(sandbox("script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:")),
            runner: value(sandbox("script-src 'unsafe-inline' data: 'wasm-unsafe-eval'; worker-src data:")),
        }
    }

    async fn file(&self, path: &str, method: &Method, headers: &HeaderMap) -> Response {
        let mut request =
            Request::builder().method(method.clone()).uri(path.parse::<Uri>().unwrap_or_default()).body(Body::empty()).expect("路径来自已解析的请求");
        *request.headers_mut() = headers.clone();
        match self.files.clone().try_call(request).await {
            Ok(response) => response.map(Body::new),
            // 路径里把文件当成目录时，系统报的是「不是目录」。
            Err(error) if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory | ErrorKind::InvalidFilename) => {
                StatusCode::NOT_FOUND.into_response()
            }
            Err(error) => {
                tracing::error!(error = %error.kind(), "读取网页文件失败");
                StatusCode::INTERNAL_SERVER_ERROR.into_response()
            }
        }
    }
}

pub async fn page(State(app): State<Arc<App>>, request: Request) -> Response {
    let site = &app.site;
    let (method, headers) = (request.method(), request.headers());
    let path = request.uri().path();
    // 不含点号的路径都是网页自己的地址，例如 /oauth/callback。
    let path = if path.contains('.') { path } else { "/index.html" };
    let mut response = if path == "/config.json" && matches!(*method, Method::GET | Method::HEAD) {
        let mut settings = site.settings.clone();
        settings.insert("backend".into(), app.upstream.ready().await.into());
        axum::Json(settings).into_response()
    } else {
        site.file(path, method, headers).await
    };
    // 缺少文件时必须返回 404，不能把网页当成脚本返回。
    if response.status() == StatusCode::NOT_FOUND {
        let body = "<!doctype html><title>404</title><h1>404</h1>\n";
        response = (StatusCode::NOT_FOUND, [(header::CONTENT_TYPE, "text/html; charset=utf-8")], body).into_response();
    }
    let found = response.status().is_success() || response.status() == StatusCode::NOT_MODIFIED;
    let headers = response.headers_mut();
    let cache = match path {
        _ if !found => "no-store",
        _ if path.starts_with("/assets/") => "public, max-age=31536000, immutable",
        _ if ICONS.contains(&path) => "public, max-age=86400",
        _ => "no-store",
    };
    let policy = match path {
        "/widget.html" => &site.widget,
        "/runner.html" => &site.runner,
        _ => &site.main,
    };
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    headers.insert(header::CONTENT_SECURITY_POLICY, policy.clone());
    if matches!(path, "/widget.html" | "/runner.html") {
        headers.insert(header::X_DNS_PREFETCH_CONTROL, HeaderValue::from_static("off"));
    }
    // 不写明编码时，浏览器会按系统语言猜，直接打开文字文件可能是乱码。
    let kind = headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or_default();
    let words = kind.starts_with("text/") || matches!(kind, "application/javascript" | "application/json");
    if path.ends_with(".bcmap") && found {
        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/octet-stream"));
    } else if words && !kind.contains("charset") {
        let kind = HeaderValue::from_str(&format!("{kind}; charset=utf-8")).expect("原来的类型已经合法");
        headers.insert(header::CONTENT_TYPE, kind);
    }
    response
}
