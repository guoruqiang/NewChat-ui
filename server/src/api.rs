//! `/backend/` 下的接口：任务、转发、网盘和健康检查。
use crate::{
    App, dav,
    error::{Code, Failure},
    jobs::Submit,
    upstream::forwarded,
};
use axum::{
    Json, Router,
    body::Body,
    extract::{
        ConnectInfo, DefaultBodyLimit, Path, Query, Request, State,
        rejection::{PathRejection, QueryRejection},
    },
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{any, get, put},
};
use serde_json::json;
use std::{net::SocketAddr, sync::Arc};
use uuid::Uuid;

// 格式不对时也按本后端的错误格式回答。
type Id = Result<Path<Uuid>, PathRejection>;
type Asked<T> = Result<Query<T>, QueryRejection>;

pub fn router(app: Arc<App>) -> Router {
    Router::new()
        .route("/backend/health", get(health))
        .route("/backend/jobs/{id}", put(submit).get(read).delete(remove))
        .route("/backend/api/{*path}", any(forward))
        .route("/backend/dav/{*path}", any(dav::forward))
        .route("/backend/{*path}", any(async || Failure::of(Code::NotFound)))
        // 大小由任务内核按内存和单次上限控制。
        .layer(DefaultBodyLimit::disable())
        .layer(middleware::from_fn(private))
        .with_state(app)
}

async fn private(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    response
}

fn bearer(headers: &HeaderMap) -> Result<String, Failure> {
    let key = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer "));
    key.filter(|key| !key.is_empty()).map(str::to_owned).ok_or(Failure::new(Code::BadRequest, "请求缺少 API 密钥。"))
}

async fn health(State(app): State<Arc<App>>) -> Response {
    let fine = app.jobs.healthy().await;
    let status = if fine { StatusCode::OK } else { StatusCode::SERVICE_UNAVAILABLE };
    let state = if fine { "ok" } else { "storage" };
    (status, Json(json!({ "status": state, "version": env!("CARGO_PKG_VERSION"), "upstream": app.upstream.state() }))).into_response()
}

/// 请求里没有任何能拼接地址的内容。
#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Responses,
    Chat,
    Image,
    Edit,
}
#[derive(serde::Deserialize)]
struct Target {
    kind: Kind,
}

async fn submit(
    State(app): State<Arc<App>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    id: Id,
    target: Asked<Target>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, Failure> {
    let (Ok(Path(id)), Ok(Query(target))) = (id, target) else { return Err(Failure::of(Code::BadRequest)) };
    let path = match target.kind {
        Kind::Responses => "/v1/responses",
        Kind::Chat => "/v1/chat/completions",
        Kind::Image => "/v1/images/generations",
        Kind::Edit => "/v1/images/edits",
    };
    app.jobs.submit(Submit { id, path, key: bearer(&headers)?, headers: forwarded(&headers, peer.ip()), body }).await?;
    Ok((StatusCode::ACCEPTED, [("x-job-state", "pending")]).into_response())
}

#[derive(serde::Deserialize)]
struct Position {
    #[serde(default)]
    from: u64,
}

async fn read(State(app): State<Arc<App>>, id: Id, position: Asked<Position>, headers: HeaderMap) -> Result<Response, Failure> {
    let (Ok(Path(id)), Ok(Query(Position { from }))) = (id, position) else { return Err(Failure::of(Code::BadRequest)) };
    app.jobs.read(id, &bearer(&headers)?, from).await
}

async fn remove(State(app): State<Arc<App>>, id: Id, headers: HeaderMap) -> Result<Response, Failure> {
    let Ok(Path(id)) = id else { return Err(Failure::of(Code::BadRequest)) };
    app.jobs.remove(id, &bearer(&headers)?).await?;
    Ok((StatusCode::NO_CONTENT, [("x-job-state", "none")]).into_response())
}

/// 不需要取回的请求。收到什么就转什么，不写数据库，浏览器断开时立即中断上游。
async fn forward(State(app): State<Arc<App>>, ConnectInfo(peer): ConnectInfo<SocketAddr>, request: Request) -> Result<Response, Failure> {
    let (parts, body) = request.into_parts();
    let path = parts.uri.path().strip_prefix("/backend/api").unwrap_or_default();
    let known = match parts.method {
        Method::GET => matches!(path, "/v1/models" | "/api/usage/token/"),
        Method::POST => matches!(path, "/v1/alpha/search" | "/v1/responses" | "/v1/chat/completions"),
        _ => false,
    };
    if !known {
        return Err(Failure::new(Code::NotFound, "后端不转发这个地址。"));
    }
    bearer(&parts.headers)?;
    let (body, held) = app.jobs.receive(body).await?;
    let sending = app.upstream.send(parts.method, path, forwarded(&parts.headers, peer.ip()), body);
    let answer = tokio::select! {
        _ = app.jobs.closing.cancelled() => return Err(Failure::of(Code::Restarted)),
        answer = tokio::time::timeout(app.jobs.limits.idle, sending) => answer.map_err(|_| Failure::of(Code::Timeout))?,
    };
    drop(held);
    let answer = answer.map_err(|error| Failure::of(if error.is_connect() { Code::Unreachable } else { Code::Interrupted }))?;
    let mut response = Response::builder().status(answer.status()).header("x-accel-buffering", "no");
    for name in [header::CONTENT_TYPE, header::RETRY_AFTER] {
        if let Some(value) = answer.headers().get(&name) {
            response = response.header(name, value);
        }
    }
    let closing = app.jobs.closing.clone().cancelled_owned();
    let body = futures_util::StreamExt::take_until(answer.bytes_stream(), closing);
    Ok(response.body(Body::from_stream(body)).expect("响应头来自合法的响应"))
}
