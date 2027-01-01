use super::*;
use newchat_server::dav;

fn drive(server: &Server) -> String {
    format!("{}/backend/dav/{}", server.url, dav::Server::new("", server.upstream.clone() + "/dav").id)
}
fn method(name: &str) -> Method {
    Method::from_bytes(name.as_bytes()).unwrap()
}
const ACCOUNT: &str = "student@example.test";
const PASSWORD: &str = "app-password-123";

#[tokio::test]
async fn 只转发约定的网盘_方法和目录() {
    let data = Folder::new();
    let server = Server::start(&data, quick()).await;
    let ask = async |name: &str, url: String| {
        server.http.request(method(name), url).basic_auth(ACCOUNT, Some(PASSWORD)).send().await.unwrap().status().as_u16()
    };
    let base = drive(&server);
    for (name, path) in [
        ("GET", "/NewChat-ui/vault.json"),
        ("PUT", "/NewChat-ui/objects/0a/0a1b"),
        ("DELETE", "/NewChat-ui/objects/0a/0a1b"),
        ("MKCOL", "/NewChat-ui/objects/"),
        ("PROPFIND", "/NewChat-ui/devices/"),
        ("MKCOL", "/NewChat-ui"),
    ] {
        assert_eq!(ask(name, base.clone() + path).await, 200, "{name} {path}");
        assert_eq!(server.mock.seen.lock().unwrap().last().unwrap().path, format!("{name} /dav{path}"));
    }
    let seen = server.mock.count();
    for (name, path) in [
        ("POST", "/NewChat-ui/vault.json"),
        ("MOVE", "/NewChat-ui/vault.json"),
        ("PROPPATCH", "/NewChat-ui/vault.json"),
        ("LOCK", "/NewChat-ui/vault.json"),
        ("OPTIONS", "/NewChat-ui/vault.json"),
        ("GET", "/"),
        ("GET", "/Documents/a.txt"),
        ("GET", "/NewChat-ui-other/a"),
        ("PROPFIND", "//NewChat-ui/"),
        ("GET", "/NewChat-ui//a"),
        ("GET", "/NewChat-ui/%2e%2e/a"),
        ("GET", "/NewChat-ui/..%2fa"),
        ("GET", "/NewChat-ui/%252e%252e/a"),
        ("GET", "/NewChat-ui/..%5ca"),
        ("GET", "/NewChat-ui/a@evil.example"),
        ("GET", "/NewChat-ui/a?path=/b"),
    ] {
        assert_eq!(ask(name, base.clone() + path).await, 404, "{name} {path}");
    }
    for id in ["", "other", "https:", "127.0.0.1"] {
        assert_eq!(ask("GET", format!("{}/backend/dav/{id}/NewChat-ui/a", server.url)).await, 404, "{id}");
    }
    assert_eq!(server.mock.count(), seen);
}

#[tokio::test]
async fn 只带网盘账号_不带密钥和来源_不留痕迹() {
    let data = Folder::new();
    let server = Server::start(&data, quick()).await;
    let url = drive(&server) + "/NewChat-ui/objects/0a/0a1b";
    let request = server.http.put(&url).basic_auth(ACCOUNT, Some(PASSWORD)).header("if-none-match", "*");
    let request = request.header("x-forwarded-for", "1.2.3.4").header("cookie", "a=1").header("session-id", "s1").header("destination", "/b");
    assert_eq!(request.body("encrypted-sync-content").send().await.unwrap().status(), 200);
    {
        let seen = server.mock.seen.lock().unwrap();
        let last = seen.last().unwrap();
        assert_eq!((last.body.as_ref(), &last.headers["if-none-match"]), (b"encrypted-sync-content".as_ref(), &"*".parse().unwrap()));
        assert!(last.headers["authorization"].as_bytes().starts_with(b"Basic "));
        for name in ["x-forwarded-for", "cookie", "session-id", "destination", "origin", "referer"] {
            assert!(!last.headers.contains_key(name), "{name}");
        }
    }
    // 没有账号，或误把 API 密钥发过来时，都不转发。
    let seen = server.mock.count();
    assert_eq!(server.http.get(&url).send().await.unwrap().status(), 400);
    assert_eq!(server.http.get(&url).bearer_auth(KEY).send().await.unwrap().status(), 400);
    assert_eq!(server.mock.count(), seen);
    // 一次只能列出一层。
    for (asked, sent) in [("infinity", "0"), ("1", "1")] {
        let request = server.http.request(method("PROPFIND"), drive(&server) + "/NewChat-ui/devices/").header("depth", asked);
        request.basic_auth(ACCOUNT, Some(PASSWORD)).send().await.unwrap();
        assert_eq!(server.mock.seen.lock().unwrap().last().unwrap().headers["depth"], sent);
    }
    let saved = Folder(data.0.join("data"));
    for text in ["encrypted-sync-content", ACCOUNT, PASSWORD, "c3R1ZGVudEBleGFtcGxl"] {
        assert!(!saved.holds(text), "{text}");
    }
}

#[tokio::test]
async fn 网盘的回答只当作文件_不跟随重定向_不弹登录框() {
    let data = Folder::new();
    let server = Server::start(&data, quick()).await;
    let (other, elsewhere) = mock().await;
    let url = drive(&server) + "/NewChat-ui/vault.json";
    let send = async |plan: Value| server.http.put(&url).basic_auth(ACCOUNT, Some(PASSWORD)).body(plan.to_string()).send().await.unwrap();
    for plan in
        [json!({ "type": "text/html" }), json!({ "status": 401 }), json!({ "status": 302, "location": other + "/a" }), json!({ "status": 503 })]
    {
        let status = plan["status"].as_u64().unwrap_or(200);
        let answer = send(plan).await;
        assert_eq!(answer.status().as_u16() as u64, status);
        assert_eq!((head(&answer, "content-type"), head(&answer, "x-content-type-options")), ("application/octet-stream".into(), "nosniff".into()));
        assert_eq!((head(&answer, "www-authenticate"), head(&answer, "location")), (String::new(), String::new()));
        assert_eq!((head(&answer, "etag"), head(&answer, "retry-after"), head(&answer, "x-job-state")), ("\"e1\"".into(), "7".into(), String::new()));
    }
    assert!(elsewhere.seen.lock().unwrap().is_empty());
}

#[tokio::test]
async fn 同一账号占满名额时提示稍后重试_结束后归还() {
    let data = Folder::new();
    let server = Server::start(&data, quick()).await;
    let url = drive(&server) + "/NewChat-ui/a";
    let send = |account: &str, plan: Value| server.http.put(&url).basic_auth(account, Some(PASSWORD)).body(plan.to_string()).send();
    let mut open = vec![];
    for _ in 0..6 {
        open.push(send(ACCOUNT, json!({ "steps": [[0, "a"]], "end": "hang" })).await.unwrap());
    }
    let refused = send(ACCOUNT, json!({})).await.unwrap();
    assert_eq!((refused.status().as_u16(), head(&refused, "x-job-state")), (503, "none".into()));
    assert_eq!(send("other", json!({})).await.unwrap().status(), 200, "其他账号不受影响");
    drop(open);
    for _ in 0..200 {
        if send(ACCOUNT, json!({})).await.unwrap().status() == 200 {
            return;
        }
        sleep(ms(10)).await;
    }
    panic!("断开后没有归还名额");
}

#[tokio::test]
async fn 连不上网盘时说明原因() {
    let data = Folder::new();
    let server = Server::with(&data, quick(), "http://127.0.0.1:1".into(), Default::default()).await;
    let answer = server.http.get(drive(&server) + "/NewChat-ui/a").basic_auth(ACCOUNT, Some(PASSWORD)).send().await.unwrap();
    assert_eq!(answer.status(), 502);
    assert!(value(answer).await["error"]["message"].as_str().unwrap().contains("网盘"));
}
