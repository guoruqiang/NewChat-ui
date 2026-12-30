use super::*;
use sqlx::Connection;
use std::sync::atomic::Ordering::SeqCst;

fn steps(count: usize, gap: u64) -> (Vec<Value>, String) {
    let parts: Vec<_> = (0..count).map(|n| event(&format!("第{n}段文字"))).collect();
    (parts.iter().map(|part| json!([gap, part])).collect(), parts.concat())
}

#[tokio::test]
async fn 同一编号只请求一次上游_内容和状态原样返回() {
    let data = Folder::new();
    let server = Server::start(&data, quick()).await;
    let (steps, full) = steps(20, 40);
    let id = Uuid::new_v4();
    let plan = json!({ "steps": steps }).to_string();
    for _ in 0..3 {
        let request =
            server.put(id, plan.clone()).header("content-type", "application/json").header("cookie", "a=1").header("x-forwarded-for", "9.9.9.9");
        let answer = request.send().await.unwrap();
        assert_eq!((answer.status(), head(&answer, "x-job-state")), (StatusCode::ACCEPTED, "pending".into()));
    }
    let got = server.collect(id, 0).await;
    assert_eq!((got.text(), got.status, got.kind.as_str()), (full, 200, "text/event-stream"));
    assert!(got.rounds > 1, "800 毫秒的回答要分几次取");
    assert_eq!(server.mock.count(), 1);

    let seen = server.mock.seen.lock().unwrap().pop().unwrap();
    assert_eq!((seen.path.as_str(), &seen.body[..]), ("POST /v1/responses", plan.as_bytes()));
    assert_eq!(seen.headers["authorization"], format!("Bearer {KEY}"));
    assert_eq!(seen.headers["x-forwarded-for"], "9.9.9.9, 127.0.0.1");
    assert!(!seen.headers.contains_key("cookie"));
}

#[tokio::test]
async fn 四种请求对应固定的上游地址_其他一律拒绝() {
    let data = Folder::new();
    let server = Server::start(&data, quick()).await;
    for (kind, path) in
        [("responses", "/v1/responses"), ("chat", "/v1/chat/completions"), ("image", "/v1/images/generations"), ("edit", "/v1/images/edits")]
    {
        let url = format!("{}/backend/jobs/{}?kind={kind}", server.url, Uuid::new_v4());
        assert_eq!(server.http.put(url).bearer_auth(KEY).body("{}").send().await.unwrap().status(), 202);
        until(|| server.mock.seen.lock().unwrap().iter().any(|seen| seen.path == format!("POST {path}"))).await;
    }
    let id = Uuid::new_v4();
    for path in [format!("jobs/{id}?kind=../admin"), format!("jobs/{id}"), "jobs/not-an-id?kind=chat".into()] {
        let answer = server.http.put(format!("{}/backend/{path}", server.url)).bearer_auth(KEY).send().await.unwrap();
        assert_eq!(answer.status(), 400, "{path}");
        assert_eq!(value(answer).await["error"]["type"], "backend_error");
    }
    // 缺少密钥不是 401，否则浏览器会以为密钥失效而退出登录。
    let answer = server.http.put(format!("{}/backend/jobs/{id}?kind=chat", server.url)).send().await.unwrap();
    assert_eq!(answer.status(), 400);
    assert_eq!(server.mock.count(), 4);
}

#[tokio::test]
async fn 从任意位置断开后续取_逐字节一致() {
    let data = Folder::new();
    let server = Server::start(&data, quick()).await;
    let (steps, full) = steps(30, 10);
    let id = server.submit(json!({ "steps": steps })).await;
    // 边生成边读，读到一半就断开，从断开的位置接着取。
    let mut body = vec![];
    for limit in [1, 20, 61, 200, 333] {
        let mut answer = server.get(id, body.len()).send().await.unwrap();
        while body.len() < limit {
            body.extend_from_slice(&answer.chunk().await.unwrap().unwrap());
        }
        body.truncate(limit);
    }
    body.extend(server.collect(id, body.len()).await.body);
    assert_eq!(String::from_utf8(body).unwrap(), full);
    // 结束后从每个位置都能取到剩余部分，包括汉字中间。
    for from in (0..=full.len()).step_by(7).chain([full.len()]) {
        assert_eq!(server.collect(id, from).await.body, &full.as_bytes()[from..], "{from}");
    }
    // 写明剩余长度，代理截断时浏览器才能发现。
    let answer = server.get(id, 10).send().await.unwrap();
    assert_eq!((head(&answer, "x-job-state"), answer.content_length()), ("done".into(), Some(full.len() as u64 - 10)));
    assert_eq!(server.collect(id, full.len() + 1).await.state, "none");
    assert_eq!(server.mock.count(), 1);
}

#[tokio::test]
async fn 没有新内容时回答_pending_不超过时限() {
    let data = Folder::new();
    let server = Server::start(&data, quick()).await;
    let id = server.submit(json!({ "wait": 700, "steps": [[0, event("好")]] })).await;
    let started = std::time::Instant::now();
    let answer = server.get(id, 0).send().await.unwrap();
    assert_eq!((answer.status(), head(&answer, "x-job-state")), (StatusCode::ACCEPTED, "pending".into()));
    assert!((380..650).contains(&started.elapsed().as_millis()));
    assert_eq!(server.collect(id, 0).await.text(), event("好"));
}

#[tokio::test]
async fn 只交出完整的事件_中断时补一条说明() {
    let data = Folder::new();
    let server = Server::start(&data, quick()).await;
    let half = "data: {\"delta\":\"没说";
    let id =
        server.submit(json!({ "steps": [[0, event("一")], [0, "data: {\"delta\":\"二"], [50, "\"}\n"], [50, "\n"], [0, half]], "end": "cut" })).await;
    let text = server.collect(id, 0).await.text();
    let rest = text.strip_prefix(&(event("一") + &event("二"))).expect("前两个事件完整");
    let note: Value = serde_json::from_str(rest.strip_prefix("data: ").unwrap().trim()).unwrap();
    assert_eq!(note["error"]["code"], "upstream_interrupted");
    assert!(note["error"]["message"].as_str().unwrap().contains("计费"));
    // 说明也可以从中间接着取。
    let at = text.len() - rest.len();
    assert_eq!(server.collect(id, at).await.text(), rest);
    assert_eq!(server.collect(id, text.len()).await.text(), "");
}

#[tokio::test]
async fn 普通回答中断时改成错误_不交出残缺内容() {
    let data = Folder::new();
    let server = Server::start(&data, quick()).await;
    let id = server.submit(json!({ "type": "application/json", "steps": [[0, "{\"data\":["], [20, "1,"]], "end": "cut" })).await;
    let got = server.collect(id, 0).await;
    assert_eq!((got.status, got.kind.as_str()), (502, "application/json"));
    assert_eq!(serde_json::from_slice::<Value>(&got.body).unwrap()["error"]["code"], "upstream_interrupted");
    assert_eq!(server.collect(id, 12).await.body, got.body[12..]);
}

#[tokio::test]
async fn 上游报错原样返回_后端自己不返回_401() {
    let data = Folder::new();
    let server = Server::start(&data, quick()).await;
    let error = "{\"error\":{\"message\":\"密钥无效\"}}";
    let id = server.submit(json!({ "status": 401, "type": "application/json", "steps": [[0, error]] })).await;
    let got = server.collect(id, 0).await;
    assert_eq!((got.status, got.text().as_str(), got.state.as_str()), (401, error, "done"));
    assert_eq!(server.get(id, 0).send().await.unwrap().status(), 200);
}

#[tokio::test]
async fn 连不上和长时间没有数据_说明是否可能计费() {
    let data = Folder::new();
    let server = Server::start(&data, Limits { idle: ms(200), ..quick() }).await;
    let id = server.submit(json!({ "steps": [[0, event("一")]], "end": "hang" })).await;
    let text = server.collect(id, 0).await.text();
    assert!(text.starts_with(&event("一")) && text.contains("upstream_timeout") && text.contains("计费"), "{text}");
    let id = server.submit(json!({ "wait": 5000 })).await;
    assert_eq!(server.collect(id, 0).await.status, 504);
    until(|| server.mock.dropped.load(SeqCst) == 2).await;

    let other = Folder::new();
    let server = Server::with(&other, quick(), "http://127.0.0.1:1".into(), server.mock.clone()).await;
    let id = server.submit(json!({})).await;
    let got = server.collect(id, 0).await;
    let error = &serde_json::from_slice::<Value>(&got.body).unwrap()["error"];
    assert_eq!((got.status, error["code"].as_str()), (502, Some("upstream_unreachable")));
    assert!(error["message"].as_str().unwrap().contains("没有发出"));
}

#[tokio::test]
async fn 总时限到了就结束_即使一直有数据() {
    let data = Folder::new();
    let server = Server::start(&data, Limits { total: ms(300), ..quick() }).await;
    let id = server.submit(json!({ "steps": steps(100, 20).0 })).await;
    let text = server.collect(id, 0).await.text();
    assert!(text.contains("第3段") && text.contains("upstream_timeout"), "{text}");
}

#[tokio::test]
async fn 停止会中断上游并删除内容() {
    let data = Folder::new();
    let server = Server::start(&data, quick()).await;
    let id = server.submit(json!({ "steps": [[0, event("一")]], "end": "hang" })).await;
    let mut reading = server.get(id, 0).send().await.unwrap();
    assert_eq!(reading.chunk().await.unwrap().unwrap(), event("一"));
    assert_eq!(server.delete(id).send().await.unwrap().status(), 204);
    assert!(reading.chunk().await.is_err(), "正在读取的连接应当中断，而不是当成正常结束");
    until(|| server.mock.dropped.load(SeqCst) == 1).await;
    assert_eq!(server.collect(id, 0).await.state, "none");
    assert_eq!(server.delete(id).send().await.unwrap().status(), 404);
    assert_eq!(server.app.jobs.usage(), (0, 0, 0));
}

#[tokio::test]
async fn 密钥不同时与编号不存在的回答一样() {
    let data = Folder::new();
    let server = Server::start(&data, quick()).await;
    let id = server.submit(json!({ "steps": [[0, event("秘密")]] })).await;
    server.collect(id, 0).await;
    let ask = async |request: RequestBuilder| {
        let answer = request.header("authorization", "Bearer sk-someone-else").send().await.unwrap();
        (answer.status(), answer.text().await.unwrap())
    };
    let url = |id: Uuid| format!("{}/backend/jobs/{id}?kind=chat", server.url);
    let missing = ask(server.http.get(url(Uuid::new_v4()))).await;
    assert_eq!(missing.0, 404);
    assert_eq!(ask(server.http.get(url(id))).await, missing);
    assert_eq!(ask(server.http.delete(url(id))).await, missing);
    assert_eq!(ask(server.http.put(url(id)).body("{}")).await, missing);
    assert_eq!(server.collect(id, 0).await.text(), event("秘密"));
}

#[tokio::test]
async fn 超出容量时拒绝_浏览器能读到原因() {
    let data = Folder::new();
    let limits = Limits { body: 300_000, memory: 700_000, per_owner: 3, ..quick() };
    let server = Server::start(&data, limits).await;
    let refuse = async |size: usize| {
        let answer = server.put(Uuid::new_v4(), vec![b'x'; size]).send().await.unwrap();
        (answer.status().as_u16(), value(answer).await["error"]["code"].as_str().unwrap().to_owned())
    };
    assert_eq!(refuse(500_000).await, (413, "too_large".into()));
    // 别人正在上传时，内存额度不够就拒绝。
    let (feed, parts) = tokio::sync::mpsc::channel::<std::io::Result<Vec<u8>>>(8);
    let slow = Body::from_stream(futures_util::stream::unfold(parts, async |mut parts| parts.recv().await.map(|part| (part, parts))));
    let slow = server.put(Uuid::new_v4(), reqwest::Body::wrap_stream(slow.into_data_stream())).send();
    let slow = tokio::spawn(slow);
    for _ in 0..5 {
        feed.send(Ok(vec![b'x'; 50_000])).await.unwrap();
    }
    until(|| server.app.jobs.usage().1 >= 250_000).await;
    let (_, second) = (slow.abort(), feed);
    drop(second);
    until(|| server.app.jobs.usage() == (0, 0, 0)).await;
    assert_eq!(server.mock.count(), 0, "没有传完的请求不能发给上游");

    // 结果太大：保留已收到的部分。
    let big = event(&"长".repeat(100));
    let id = server.submit(json!({ "steps": [[0, &big, 600], [50, &big, 600]] })).await;
    let text = server.collect(id, 0).await.text();
    assert!(text.starts_with(&big.repeat(600)) && text.contains("too_large"));
    server.submit(json!({})).await;
    server.submit(json!({})).await;
    assert_eq!(refuse(10).await, (503, "busy".into()), "同一密钥的任务数已满");
    server.delete(id).send().await.unwrap();
    server.submit(json!({})).await;
}

#[tokio::test]
async fn 磁盘放不下最大的结果时不再受理_删除后恢复() {
    let data = Folder::new();
    let server = Server::start(&data, Limits { body: 300_000, disk: 500_000, ..quick() }).await;
    let plan = json!({ "steps": [[0, event(&"长".repeat(100)), 600]] });
    let first = server.submit(plan.clone()).await;
    server.collect(first, 0).await;
    let second = server.submit(plan).await;
    server.collect(second, 0).await;
    let answer = server.put(Uuid::new_v4(), "{}").send().await.unwrap();
    assert_eq!(answer.status(), 507);
    assert_eq!(value(answer).await["error"]["code"], "storage_full");
    assert_eq!(server.mock.count(), 2);
    server.delete(first).send().await.unwrap();
    server.submit(json!({})).await;
}

#[tokio::test]
async fn 过期后自动删除_空间还给磁盘() {
    let data = Folder::new();
    let server = Server::start(&data, Limits { keep: ms(500), ..quick() }).await;
    let id = server.submit(json!({ "type": "application/json", "steps": [[0, "\"0123456789\"", 250_000]] })).await;
    assert_eq!(server.collect(id, 0).await.body, "\"0123456789\"".repeat(250_000).as_bytes());
    until(|| server.app.jobs.usage() == (0, 0, 0)).await;
    assert_eq!(server.collect(id, 0).await.state, "none");
    let folder = data.0.join("data");
    server.stop().await;
    let size = std::fs::metadata(folder.join("newchat.db")).unwrap().len();
    assert!(size < 200_000, "{size}");
}

#[tokio::test]
async fn 硬盘上读不到提问_回答和密钥() {
    let data = Folder::new();
    let server = Server::start(&data, quick()).await;
    let id = server.submit(json!({ "steps": [[0, event("这是一段不能泄露的回答")]], "question": "这是一段不能泄露的提问" })).await;
    assert!(server.collect(id, 0).await.text().contains("不能泄露的回答"));
    sleep(ms(100)).await;
    let folder = Folder(data.0.join("data"));
    for text in ["不能泄露", KEY, "delta"] {
        assert!(!folder.holds(text), "{text}");
    }
    assert!(folder.holds("text/event-stream"), "应当查到类型，说明查的是正确的文件");
}

#[tokio::test]
async fn 正常退出保留内容_重新启动后接着取() {
    let data = Folder::new();
    let server = Server::start(&data, quick()).await;
    let done = server.submit(json!({ "steps": [[0, event("完成")]] })).await;
    server.collect(done, 0).await;
    let short = server.submit(json!({ "steps": [[0, event("前")], [150, event("后")]] })).await;
    let long = server.submit(json!({ "steps": [[0, event("前")]], "end": "hang" })).await;
    let mut reading = server.get(long, 0).send().await.unwrap();
    reading.chunk().await.unwrap();
    let (mock, limits) = (server.mock.clone(), quick());
    let took = server.stop().await;
    assert!(took < ms(900), "{took:?}");

    let server = Server::with(&data, limits, "http://127.0.0.1:1".into(), mock).await;
    assert_eq!(server.collect(done, 0).await.text(), event("完成"));
    assert_eq!(server.collect(short, 0).await.text(), event("前") + &event("后"), "退出前等它收完");
    let text = server.collect(long, 0).await.text();
    assert!(text.starts_with(&event("前")) && text.contains("\"restarted\""), "{text}");
    assert_eq!(server.mock.count(), 3, "重启不会重新请求");
}

#[tokio::test]
async fn 退出时不再接收新任务_慢速上传不会拖住() {
    let data = Folder::new();
    let server = Server::start(&data, Limits { drain: ms(600), ..quick() }).await;
    server.submit(json!({ "steps": [[0, event("前")]], "end": "hang" })).await;
    let (feed, parts) = tokio::sync::mpsc::channel::<std::io::Result<Vec<u8>>>(8);
    let slow = Body::from_stream(futures_util::stream::unfold(parts, async |mut parts| parts.recv().await.map(|part| (part, parts))));
    tokio::spawn(server.put(Uuid::new_v4(), reqwest::Body::wrap_stream(slow.into_data_stream())).send());
    feed.send(Ok(vec![0; 10])).await.unwrap();
    // 已有的连接上再提交，要读到原因而不是网络错误。
    let late = server.put(Uuid::new_v4(), "{}");
    let stopping = tokio::spawn(server.stop());
    sleep(ms(200)).await;
    if let Ok(answer) = late.send().await {
        assert_eq!(answer.status(), 503);
    }
    let took = stopping.await.unwrap();
    assert!(took < ms(2200), "{took:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn 两百路同时生成_互不影响() {
    let data = Folder::new();
    let server = Arc::new(Server::start(&data, Limits { per_owner: 400, wait: ms(1000), total: ms(30_000), idle: ms(20_000), ..quick() }).await);
    let mut all = vec![];
    for n in 0..200 {
        // 本机监听队列只有 128，错开一点避免测到的是系统限制。
        sleep(ms(2)).await;
        let server = server.clone();
        all.push(tokio::spawn(async move {
            let parts: Vec<_> = (0..40).map(|i| event(&format!("{n}-{i}"))).collect();
            let id = server.submit(json!({ "steps": parts.iter().map(|part| json!([15, part])).collect::<Vec<_>>() })).await;
            assert_eq!(server.collect(id, 0).await.text(), parts.concat());
            assert_eq!(server.delete(id).send().await.unwrap().status(), 204);
        }));
    }
    for task in all {
        task.await.unwrap();
    }
    assert_eq!((server.mock.count(), server.app.jobs.usage()), (200, (0, 0, 0)));
}

#[tokio::test]
async fn 上传停住时让出编号和内存_不请求上游() {
    let data = Folder::new();
    let server = Server::start(&data, Limits { stall: ms(300), ..quick() }).await;
    // 连接还在，但不再有数据，也收不到断开的通知。
    let (feed, parts) = tokio::sync::mpsc::channel::<std::io::Result<Vec<u8>>>(8);
    let body = Body::from_stream(futures_util::stream::unfold(parts, async |mut parts| parts.recv().await.map(|part| (part, parts))));
    let id = Uuid::new_v4();
    let slow = tokio::spawn(server.put(id, reqwest::Body::wrap_stream(body.into_data_stream())).send());
    feed.send(Ok(vec![b'x'; 50_000])).await.unwrap();
    until(|| server.app.jobs.usage().1 >= 50_000).await;
    let answer = slow.await.unwrap().unwrap();
    assert_eq!((answer.status().as_u16(), head(&answer, "x-job-state")), (400, "none".into()));
    assert!(answer.text().await.unwrap().contains("请求没有发出"));
    assert_eq!(server.app.jobs.usage(), (0, 0, 0));
    assert_eq!(server.collect(id, 0).await.state, "none");
    assert_eq!(server.mock.count(), 0);
    drop(feed);
}

#[tokio::test]
async fn 名额满时让出密钥无效的任务_正常的回答不受影响() {
    let data = Folder::new();
    let server = Server::start(&data, Limits { jobs: 3, ..quick() }).await;
    let good = server.submit(json!({ "steps": [[0, event("好")]] })).await;
    server.collect(good, 0).await;
    for status in [401, 403] {
        let id = server.submit(json!({ "status": status })).await;
        assert_eq!(server.collect(id, 0).await.status, status, "名额没满时照常可取");
    }
    server.submit(json!({})).await;
    server.submit(json!({})).await;
    assert_eq!(server.put(Uuid::new_v4(), "{}").send().await.unwrap().status(), 503);
    assert_eq!(server.collect(good, 0).await.text(), event("好"));
}

/// 占住数据库的写入锁，让后端的写入失败。SQLite 等 5 秒后报错。
async fn block(data: &Folder) -> sqlx::SqliteConnection {
    let file = data.0.join("data/newchat.db");
    let mut db = sqlx::SqliteConnection::connect(file.to_str().unwrap()).await.unwrap();
    sqlx::query("BEGIN IMMEDIATE").execute(&mut db).await.unwrap();
    db
}

#[tokio::test]
async fn 写盘失败时不会接错位置_重启后保留前面完整的部分() {
    let data = Folder::new();
    let limits = || Limits { idle: ms(20_000), total: ms(20_000), ..quick() };
    let server = Server::start(&data, limits()).await;
    let id = server.submit(json!({ "steps": [[0, event("一")], [600, event("二")], [400, event("三")]], "end": "hang" })).await;
    sleep(ms(300)).await;
    let db = block(&data).await;
    sleep(ms(7000)).await;
    db.close().await.unwrap();
    let text = server.collect(id, 0).await.text();
    assert!(text.starts_with(&(event("一") + &event("二") + &event("三"))), "{text}");
    assert!(text.contains("\"storage_full\"") || text.contains("\"storage_lost\""), "{text}");
    sleep(ms(200)).await;
    let mock = server.mock.clone();
    server.stop().await;

    let server = Server::with(&data, limits(), "http://127.0.0.1:1".into(), mock).await;
    let text = server.collect(id, 0).await.text();
    assert!(text.starts_with(&event("一")) && !text.contains("三") && text.contains("error"), "{text}");
    assert_eq!(server.mock.count(), 1);
}

#[tokio::test]
async fn 删除没写进磁盘时_恢复后自动补删() {
    let data = Folder::new();
    let server = Server::start(&data, quick()).await;
    let id = server.submit(json!({ "steps": [[0, event("要删的")]] })).await;
    server.collect(id, 0).await;
    sleep(ms(200)).await;
    let mut db = block(&data).await;
    assert_eq!(server.delete(id).send().await.unwrap().status(), 507);
    assert_eq!(server.collect(id, 0).await.state, "none");
    sqlx::query("COMMIT").execute(&mut db).await.unwrap();
    for _ in 0..100 {
        let left: i64 = sqlx::query_scalar("SELECT (SELECT count(*) FROM jobs) + (SELECT count(*) FROM chunks)").fetch_one(&mut db).await.unwrap();
        if left == 0 {
            return;
        }
        sleep(ms(20)).await;
    }
    panic!("内容还留在磁盘上");
}
