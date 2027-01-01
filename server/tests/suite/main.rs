//! 用真实的 HTTP 连接测试整个后端。上游是本机的模拟服务，按请求体里写好的步骤回答。
mod config;
mod dav;
mod forward;
mod jobs;
mod process;
mod site;

use axum::{
    Router,
    body::{Body, Bytes},
    extract::State,
    http::{HeaderMap, Method, Uri},
    response::Response,
};
use newchat_server::{App, config::Config, jobs::Limits, serve};
use reqwest::{Client, RequestBuilder, StatusCode};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex, atomic::AtomicUsize, atomic::Ordering::SeqCst},
    time::Duration,
};
use tokio::{net::TcpListener, task::JoinHandle, time::sleep};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

pub const KEY: &str = "sk-test-key-for-newchat";

pub fn ms(n: u64) -> Duration {
    Duration::from_millis(n)
}

/// 用完自动删除的目录。
pub struct Folder(pub PathBuf);
impl Folder {
    #[allow(clippy::new_without_default)]
    pub fn new() -> Self {
        let path = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(Uuid::new_v4().simple().to_string());
        std::fs::create_dir_all(&path).unwrap();
        Folder(path)
    }
    /// 目录里全部文件的内容，用来检查有没有留下不该留的东西。
    pub fn holds(&self, text: &str) -> bool {
        let files = std::fs::read_dir(&self.0).unwrap().map(|file| std::fs::read(file.unwrap().path()).unwrap_or_default());
        files.into_iter().any(|data| data.windows(text.len()).any(|part| part == text.as_bytes()))
    }
}
impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub struct Seen {
    pub path: String,
    pub headers: HeaderMap,
    pub body: Bytes,
}

#[derive(Default)]
pub struct Mock {
    pub seen: Mutex<Vec<Seen>>,
    /// 还没说完就被对方断开的次数。
    pub dropped: AtomicUsize,
}
impl Mock {
    pub fn count(&self) -> usize {
        self.seen.lock().unwrap().iter().filter(|seen| seen.headers.contains_key("authorization")).count()
    }
}

struct Unfinished(Arc<Mock>, bool);
impl Unfinished {
    fn finish(&mut self) {
        self.1 = true;
    }
}
impl Drop for Unfinished {
    fn drop(&mut self) {
        if !self.1 {
            self.0.dropped.fetch_add(1, SeqCst);
        }
    }
}

/// 请求体 `{"status","type","wait","steps":[[毫秒, 文字, 重复次数], …],"end":"cut"|"hang"}` 决定怎么回答，"location" 是重定向的目标。
async fn answer(State(mock): State<Arc<Mock>>, method: Method, uri: Uri, headers: HeaderMap, body: Bytes) -> Response {
    let plan: Value = serde_json::from_slice(&body).unwrap_or_default();
    let counted = headers.contains_key("authorization");
    mock.seen.lock().unwrap().push(Seen { path: format!("{method} {uri}"), headers, body });
    // 后端启动时的检查不带密钥，不计入。
    let mut guard = Unfinished(mock, !counted);
    sleep(ms(plan["wait"].as_u64().unwrap_or(0))).await;
    let kind = plan["type"].as_str().unwrap_or(if plan["steps"].is_array() { "text/event-stream" } else { "application/json" });
    let mut response =
        Response::builder().status(plan["status"].as_u64().unwrap_or(200) as u16).header("content-type", kind).header("retry-after", "7");
    response = response.header("www-authenticate", "Basic").header("etag", "\"e1\"");
    if let Some(to) = plan["location"].as_str() {
        response = response.header("location", to);
    }
    let steps = plan["steps"].as_array().cloned().unwrap_or_else(|| vec![json!([0, "{\"data\":[]}"])]);
    let stream = async_stream(move |out| async move {
        for step in steps {
            sleep(ms(step[0].as_u64().unwrap())).await;
            if out.send(Ok(Bytes::from(step[1].as_str().unwrap().repeat(step[2].as_u64().unwrap_or(1) as usize)))).await.is_err() {
                return;
            }
        }
        match plan["end"].as_str() {
            Some("cut") => drop(out.send(Err(std::io::ErrorKind::ConnectionReset.into())).await),
            Some("hang") => return out.closed().await,
            _ => {}
        }
        guard.finish();
    });
    response.body(stream).unwrap()
}

fn async_stream<F: Future<Output = ()> + Send + 'static>(run: impl FnOnce(tokio::sync::mpsc::Sender<std::io::Result<Bytes>>) -> F) -> Body {
    let (out, parts) = tokio::sync::mpsc::channel(1);
    tokio::spawn(run(out));
    Body::from_stream(futures_util::stream::unfold(parts, async |mut parts| parts.recv().await.map(|part| (part, parts))))
}

pub async fn mock() -> (String, Arc<Mock>) {
    let mock = Arc::<Mock>::default();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new().fallback(answer).layer(axum::extract::DefaultBodyLimit::disable()).with_state(mock.clone());
    tokio::spawn(async move { axum::serve(listener, app).await });
    (url, mock)
}

pub struct Server {
    pub url: String,
    pub upstream: String,
    pub app: Arc<App>,
    pub mock: Arc<Mock>,
    pub http: Client,
    stop: CancellationToken,
    task: JoinHandle<()>,
}

/// 测试用的短时限。
pub fn quick() -> Limits {
    Limits { wait: ms(400), idle: ms(1500), total: ms(6000), drain: ms(300), sweep: ms(50), ..Default::default() }
}

impl Server {
    pub async fn start(data: &Folder, limits: Limits) -> Self {
        let (upstream, mock) = mock().await;
        Self::with(data, limits, upstream, mock).await
    }
    pub async fn with(data: &Folder, limits: Limits, upstream: String, mock: Arc<Mock>) -> Self {
        let web = data.0.join("web");
        std::fs::create_dir_all(&web).unwrap();
        std::fs::write(web.join("config.json"), "{}").unwrap();
        let env = HashMap::from([
            ("CONFIG_FILE", web.join("config.json").display().to_string()),
            ("WEB_DIR", web.display().to_string()),
            ("DATA_DIR", data.0.join("data").display().to_string()),
            ("API_UPSTREAM", upstream.clone()),
            ("CHAT_SYNC_SERVERS", format!("测试网盘={upstream}/dav")),
        ]);
        let config = Config::load(&|name| env.get(name).cloned()).unwrap();
        let app = App::new(config, limits).await.unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let stop = CancellationToken::new();
        let task = tokio::spawn({
            let (app, stop) = (app.clone(), stop.clone());
            async move { serve(app, listener, stop.cancelled_owned()).await.unwrap() }
        });
        let http = Client::builder().no_proxy().build().unwrap();
        Server { url, upstream, app, mock, http, stop, task }
    }
    /// 正常退出，返回用时。
    pub async fn stop(self) -> Duration {
        let started = std::time::Instant::now();
        self.stop.cancel();
        self.task.await.unwrap();
        started.elapsed()
    }

    pub fn put(&self, id: Uuid, body: impl Into<reqwest::Body>) -> RequestBuilder {
        self.http.put(format!("{}/backend/jobs/{id}?kind=responses", self.url)).bearer_auth(KEY).body(body)
    }
    pub fn get(&self, id: Uuid, from: usize) -> RequestBuilder {
        self.http.get(format!("{}/backend/jobs/{id}?from={from}", self.url)).bearer_auth(KEY)
    }
    pub fn delete(&self, id: Uuid) -> RequestBuilder {
        self.http.delete(format!("{}/backend/jobs/{id}", self.url)).bearer_auth(KEY)
    }
    pub async fn submit(&self, plan: Value) -> Uuid {
        let id = Uuid::new_v4();
        let answer = self.put(id, plan.to_string()).send().await.unwrap();
        assert_eq!(answer.status(), StatusCode::ACCEPTED, "{}", answer.text().await.unwrap());
        id
    }
    /// 像浏览器一样从 `from` 取到 `done`。
    pub async fn collect(&self, id: Uuid, from: usize) -> Got {
        let mut got = Got { body: vec![], status: 0, kind: String::new(), rounds: 0, state: String::new() };
        loop {
            got.rounds += 1;
            assert!(got.rounds < 200, "一直没有结束");
            let mut answer = self.get(id, from + got.body.len()).send().await.unwrap();
            got.state = head(&answer, "x-job-state");
            if matches!(got.state.as_str(), "partial" | "done") {
                (got.status, got.kind) = (head(&answer, "x-job-status").parse().unwrap(), head(&answer, "x-job-type"));
            }
            while let Ok(Some(part)) = answer.chunk().await {
                got.body.extend_from_slice(&part);
            }
            if matches!(got.state.as_str(), "done" | "none") {
                return got;
            }
        }
    }
}

#[derive(Debug)]
pub struct Got {
    pub body: Vec<u8>,
    pub status: u16,
    pub kind: String,
    pub rounds: usize,
    pub state: String,
}
impl Got {
    pub fn text(&self) -> String {
        String::from_utf8(self.body.clone()).unwrap()
    }
}

pub fn head(answer: &reqwest::Response, name: &str) -> String {
    answer.headers().get(name).map(|v| v.to_str().unwrap().to_owned()).unwrap_or_default()
}

pub async fn value(answer: reqwest::Response) -> Value {
    serde_json::from_str(&answer.text().await.unwrap()).unwrap()
}

pub fn event(text: &str) -> String {
    format!("data: {{\"delta\":\"{text}\"}}\n\n")
}

/// 等到条件成立，最多 5 秒。
pub async fn until(mut check: impl FnMut() -> bool) {
    for _ in 0..500 {
        if check() {
            return;
        }
        sleep(ms(10)).await;
    }
    panic!("等待超时");
}
