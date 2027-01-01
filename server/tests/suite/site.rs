use super::*;

fn web(data: &Folder) {
    let web = data.0.join("web");
    for (name, text) in [
        ("index.html", "<title>首页</title>"),
        ("assets/app.js", "let app = 1"),
        ("assets/app.js.br", "br 压缩后的内容"),
        ("assets/app.js.gz", "gz 压缩后的内容"),
        ("widget.html", "w"),
        ("runner.html", "r"),
        ("favicon.ico", "i"),
        ("pdf/cmaps/a.bcmap", "c"),
    ] {
        let path = web.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
    std::fs::write(data.0.join("secret.txt"), "不能读到").unwrap();
}

#[tokio::test]
async fn 每类文件的响应头与旧容器一致() {
    let data = Folder::new();
    web(&data);
    let server = Server::start(&data, quick()).await;
    let get = async |path: &str| server.http.get(format!("{}{path}", server.url)).send().await.unwrap();
    for (path, status, cache, kind) in [
        ("/", 200, "no-store", "text/html; charset=utf-8"),
        ("/oauth/callback", 200, "no-store", "text/html; charset=utf-8"),
        ("/assets/app.js", 200, "public, max-age=31536000, immutable", "text/javascript; charset=utf-8"),
        ("/assets/gone.js", 404, "no-store", "text/html; charset=utf-8"),
        ("/assets/app.js/more.js", 404, "no-store", "text/html; charset=utf-8"),
        ("/favicon.ico", 200, "public, max-age=86400", "image/x-icon"),
        ("/pdf/cmaps/a.bcmap", 200, "no-store", "application/octet-stream"),
        ("/config.json", 200, "no-store", "application/json; charset=utf-8"),
        ("/%2e%2e/secret.txt", 404, "no-store", "text/html; charset=utf-8"),
        ("/..%2fsecret.txt", 404, "no-store", "text/html; charset=utf-8"),
    ] {
        let answer = get(path).await;
        assert_eq!(
            (answer.status().as_u16(), head(&answer, "cache-control").as_str(), head(&answer, "content-type").as_str()),
            (status, cache, kind),
            "{path}"
        );
        assert_eq!((head(&answer, "x-content-type-options"), head(&answer, "referrer-policy")), ("nosniff".into(), "no-referrer".into()));
        assert!(head(&answer, "content-security-policy").starts_with("default-src 'none'"));
        assert!(!answer.text().await.unwrap().contains("不能读到"));
    }
    for path in ["/widget.html", "/runner.html"] {
        let answer = get(path).await;
        assert!(head(&answer, "content-security-policy").contains("sandbox allow-scripts"));
        assert_eq!(head(&answer, "x-dns-prefetch-control"), "off");
    }
    assert!(!head(&get("/").await, "content-security-policy").contains("sandbox"));
}

#[tokio::test]
async fn 按浏览器支持的格式返回压缩文件() {
    let data = Folder::new();
    web(&data);
    let server = Server::start(&data, quick()).await;
    for (accept, encoding, text) in [("gzip, br", "br", "br 压缩后的内容"), ("gzip", "gzip", "gz 压缩后的内容"), ("identity", "", "let app = 1")]
    {
        let answer = server.http.get(format!("{}/assets/app.js", server.url)).header("accept-encoding", accept).send().await.unwrap();
        assert_eq!(
            (head(&answer, "content-encoding").as_str(), head(&answer, "content-type").as_str()),
            (encoding, "text/javascript; charset=utf-8")
        );
        assert!(head(&answer, "vary").to_lowercase().contains("accept-encoding"), "{accept}：缓存要区分格式");
        assert_eq!(answer.text().await.unwrap(), text);
    }
}

#[tokio::test]
async fn 公开配置说明后端是否可用_连上后自动启用() {
    let data = Folder::new();
    let server = Server::start(&data, quick()).await;
    let config = |server: &Server| server.http.get(format!("{}/config.json", server.url)).send();
    let shown = value(config(&server).await.unwrap()).await;
    assert_eq!((&shown["backend"], &shown["syncServers"][0]), (&json!(true), &json!({ "id": "jianguoyun", "name": "坚果云" })));
    let health = value(server.http.get(format!("{}/backend/health", server.url)).send().await.unwrap()).await;
    assert_eq!(health, json!({ "status": "ok", "version": env!("CARGO_PKG_VERSION"), "upstream": "ok" }));

    // 容器里访问不到 New API：先让浏览器直连，连上后自动启用。
    let holder = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = holder.local_addr().unwrap();
    drop(holder);
    let other = Folder::new();
    let server = Server::with(&other, quick(), format!("http://{address}"), server.mock.clone()).await;
    assert_eq!(value(config(&server).await.unwrap()).await["backend"], false);
    let listener = TcpListener::bind(address).await.unwrap();
    let app = Router::new().fallback(answer).with_state(server.mock.clone());
    tokio::spawn(async move { axum::serve(listener, app).await });
    for _ in 0..100 {
        if value(config(&server).await.unwrap()).await["backend"] == true {
            return;
        }
        sleep(ms(20)).await;
    }
    panic!("连上之后没有启用");
}
