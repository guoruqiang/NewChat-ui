use super::*;
use std::sync::atomic::Ordering::SeqCst;

#[tokio::test]
async fn 只转发需要的地址() {
    let data = Folder::new();
    let server = Server::start(&data, quick()).await;
    let ask = async |method: Method, path: &str| {
        let answer = server.http.request(method, format!("{}/backend/api{path}", server.url)).bearer_auth(KEY).body("{}").send().await.unwrap();
        (answer.status().as_u16(), answer.text().await.unwrap())
    };
    for (method, path) in [
        (Method::GET, "/v1/models"),
        (Method::GET, "/api/usage/token/"),
        (Method::POST, "/v1/alpha/search"),
        (Method::POST, "/v1/responses"),
        (Method::POST, "/v1/chat/completions"),
    ] {
        assert_eq!(ask(method.clone(), path).await, (200, "{\"data\":[]}".into()), "{path}");
        assert_eq!(server.mock.seen.lock().unwrap().last().unwrap().path, format!("{method} {path}"));
    }
    for (method, path) in [
        (Method::POST, "/v1/models"),
        (Method::GET, "/api/user/self"),
        (Method::GET, "/api/usage/token"),
        (Method::DELETE, "/v1/responses"),
        (Method::POST, "/v1/images/generations"),
        (Method::GET, "/v1/models/%2e%2e/api/user"),
        (Method::GET, "//evil.example/v1/models"),
    ] {
        let (status, text) = ask(method, path).await;
        assert!(status == 404 && text.contains("backend_error"), "{path} {status}");
    }
    assert_eq!(server.mock.count(), 5);
    // 压缩用的会话编号和声明要送到上游，其他自带的请求头不送。
    let request = server.http.post(format!("{}/backend/api/v1/responses", server.url)).bearer_auth(KEY).body("{}");
    let request = request.header("session-id", "s1").header("x-codex-beta-features", "remote_compaction_v2");
    request.header("x-other", "1").send().await.unwrap();
    let headers = server.mock.seen.lock().unwrap().last().unwrap().headers.clone();
    assert_eq!((&headers["session-id"], &headers["x-codex-beta-features"]), (&"s1".parse().unwrap(), &"remote_compaction_v2".parse().unwrap()));
    assert!(!headers.contains_key("x-other"));
    let answer = server.http.get(format!("{}/backend/api/v1/models", server.url)).send().await.unwrap();
    assert_eq!(answer.status(), 400);
    let answer = server.http.get(format!("{}/backend/other", server.url)).send().await.unwrap();
    assert_eq!((answer.status().as_u16(), head(&answer, "cache-control")), (404, "no-store".into()));
}

#[tokio::test]
async fn 边收边转_断开就中断上游_不留记录() {
    let data = Folder::new();
    let server = Server::start(&data, quick()).await;
    let send = |plan: Value| server.http.post(format!("{}/backend/api/v1/responses", server.url)).bearer_auth(KEY).body(plan.to_string()).send();
    let mut answer = send(json!({ "steps": [[0, event("临时聊天")]], "end": "hang" })).await.unwrap();
    assert_eq!(head(&answer, "content-type"), "text/event-stream");
    assert_eq!(answer.chunk().await.unwrap().unwrap(), event("临时聊天"));
    drop(answer);
    until(|| server.mock.dropped.load(SeqCst) == 1).await;
    // 还没开始回答就断开，也要中断。
    let waiting = tokio::spawn(send(json!({ "wait": 60_000 })));
    until(|| server.mock.count() == 2).await;
    waiting.abort();
    until(|| server.mock.dropped.load(SeqCst) == 2).await;
    assert_eq!(server.app.jobs.usage(), (0, 0, 0));
    assert!(!Folder(data.0.join("data")).holds("text/event-stream"));
}

#[tokio::test]
async fn 上游的报错原样返回_连不上时说明原因() {
    let data = Folder::new();
    let server = Server::start(&data, quick()).await;
    let url = "/backend/api/v1/responses";
    let answer = server.http.post(server.url.clone() + url).bearer_auth(KEY).body(json!({ "status": 429 }).to_string()).send().await.unwrap();
    assert_eq!((answer.status().as_u16(), head(&answer, "retry-after")), (429, "7".into()));

    let other = Folder::new();
    let server = Server::with(&other, quick(), "http://127.0.0.1:1".into(), server.mock.clone()).await;
    let answer = server.http.post(server.url.clone() + url).bearer_auth(KEY).send().await.unwrap();
    assert_eq!((answer.status().as_u16(), head(&answer, "x-job-state")), (502, "none".into()));
    assert_eq!(value(answer).await["error"]["code"], "upstream_unreachable");
}

#[tokio::test]
async fn 上游重定向时不跟随_密钥不会带到别处() {
    let data = Folder::new();
    let server = Server::start(&data, quick()).await;
    let (other, elsewhere) = mock().await;
    let plan = json!({ "status": 307, "location": other + "/v1/responses" });
    let answer = server.http.post(format!("{}/backend/api/v1/responses", server.url)).bearer_auth(KEY).body(plan.to_string()).send().await.unwrap();
    assert_eq!((answer.status().as_u16(), head(&answer, "location")), (307, String::new()));
    let answer = server.collect(server.submit(plan).await, 0).await;
    assert_eq!(answer.status, 307);
    assert!(elsewhere.seen.lock().unwrap().is_empty());
}
