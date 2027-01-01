use super::*;
use newchat_server::config::{merge, parse_site, read_env};

#[test]
fn 网盘只给网页编号和名称_关闭后不转发也不放宽策略() {
    let set = |env: &[(&str, &str)]| load(json!({ "apiBase": "https://api.test" }), env);
    let config = set(&[("CHAT_SYNC_SERVERS", "单位网盘=https://pan.test/dav/, 内网=http://10.0.0.2:5244/dav")]).unwrap();
    let names: Vec<_> = config.dav.iter().map(|server| (server.name.as_str(), server.base.as_str())).collect();
    assert_eq!(names, [("坚果云", "https://dav.jianguoyun.com/dav"), ("单位网盘", "https://pan.test/dav"), ("内网", "http://10.0.0.2:5244/dav")]);
    let shown = config.settings["syncServers"].to_string();
    assert!(shown.contains("单位网盘") && shown.contains(&config.dav[1].id) && !shown.contains("pan.test") && !shown.contains("10.0.0.2"));
    assert_eq!(config.policy.connect, "'self' https://api.test https:");
    let again = set(&[("CHAT_SYNC_SERVERS", "改名=https://pan.test/dav")]).unwrap();
    assert_eq!(again.dav[1].id, config.dav[1].id, "编号只随地址变化");

    assert_eq!(set(&[("CHAT_SYNC_CUSTOM", "false")]).unwrap().policy.connect, "'self' https://api.test");
    let off = set(&[("CHAT_SYNC", "false"), ("CHAT_SYNC_SERVERS", "a=https://pan.test")]).unwrap();
    assert_eq!((off.dav.len(), &off.settings["syncServers"], off.policy.connect.as_str()), (0, &json!([]), "'self' https://api.test"));
    for bad in [
        "https://secret.test/dav",
        "=https://secret.test",
        "a=secret.test",
        "a=ftp://secret.test",
        "a=https://u:secret@b.test",
        "a=https://b.test/?secret=1",
    ] {
        let error = set(&[("CHAT_SYNC_SERVERS", bad)]).err().unwrap_or_else(|| panic!("应当拒绝 {bad}"));
        assert!(error.contains("CHAT_SYNC_SERVERS") && !error.contains("secret"), "{error}");
    }
}

fn load(file: Value, env: &[(&str, &str)]) -> Result<Config, String> {
    let folder = Folder::new();
    let path = folder.0.join("config.json");
    std::fs::write(&path, file.to_string()).unwrap();
    let path = path.display().to_string();
    Config::load(&|name| {
        if name == "CONFIG_FILE" { Some(path.clone()) } else { env.iter().find(|(key, _)| *key == name).map(|(_, value)| value.to_string()) }
    })
}

#[test]
fn 检查规则与网页一致() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("../config-cases.json")).unwrap();
    for case in cases {
        let config = case["config"].as_object().unwrap();
        match parse_site(config, "https://chat.invalid") {
            Ok(site) => {
                assert!(case["error"].is_null(), "应当拒绝 {config:?}");
                assert_eq!((json!(site.api_base), json!(site.login_url)), (case["apiBase"].clone(), case["loginUrl"].clone()), "{config:?}");
                assert_eq!(json!(site.oauth_base), case["oauthBase"], "{config:?}");
            }
            Err(error) => assert!(case["error"].as_str().is_some_and(|part| error.contains(part)), "{config:?} {error}"),
        }
    }
}

#[test]
fn 示例里的每个变量都有用() {
    let example = include_str!("../../../.env.example");
    let known = include_str!("../../public-env.json");
    let names = example.lines().filter_map(|line| line.trim_start_matches(['#', ' ']).split_once('=')).map(|(name, _)| name);
    let names: Vec<_> = names.filter(|name| name.starts_with("CHAT_") && !matches!(*name, "CHAT_IMAGE_RELAY" | "CHAT_SYNC_SERVERS")).collect();
    assert!(names.len() > 30);
    for name in names {
        assert!(known.contains(&format!("\"{name}\"")), "{name}");
    }
}

#[test]
fn 环境变量按类型转换_报错只写变量名() {
    let env = |pairs: &'static [(&str, &str)]| read_env(&move |name| pairs.iter().find(|(key, _)| *key == name).map(|(_, value)| value.to_string()));
    let out = env(&[
        ("CHAT_SITE_NAME", " 校园助手 "),
        ("CHAT_DEFAULT_MODEL", ""),
        ("CHAT_MAX_FILE_MB", "12"),
        ("CHAT_USD_EXCHANGE_RATE", "7.3"),
        ("CHAT_OAUTH_ENABLED", "TRUE"),
        ("CHAT_WORK_MODE", "false"),
        ("CHAT_VISION_MODELS", "a, ,b"),
        ("CHAT_LOGIN_URL", ""),
        ("SECRET", "x"),
    ]);
    let expected = json!({ "siteName": "校园助手", "maxFileMB": 12, "usdExchangeRate": 7.3, "oauthEnabled": true,
        "features": { "work": false }, "visionModels": ["a", "b"], "loginUrl": "" });
    assert_eq!(Value::Object(out.unwrap()), expected);
    for (pairs, name) in [(&[("CHAT_MAX_FILE_MB", "十")] as &'static [_], "CHAT_MAX_FILE_MB"), (&[("CHAT_MEMORY", "maybe")], "CHAT_MEMORY")] {
        let error = env(pairs).unwrap_err();
        assert!(error.contains(name) && !error.contains(pairs[0].1), "{error}");
    }
}

#[test]
fn 合并时逐项覆盖_换了接口地址就重置登录地址() {
    let file = json!({ "apiBase": "https://a.test", "loginUrl": "https://a.test/login", "oauthBase": "https://a.test", "features": { "work": true, "code": false } });
    let set = |value: Value| value.as_object().unwrap().clone();
    let out = merge(file.clone(), set(json!({ "features": { "work": false } }))).unwrap();
    assert_eq!((&out["features"], &out["loginUrl"]), (&json!({ "work": false, "code": false }), &json!("https://a.test/login")));
    let out = merge(file.clone(), set(json!({ "apiBase": "https://b.test" }))).unwrap();
    assert_eq!((&out["loginUrl"], &out["oauthBase"]), (&json!(""), &json!("")));
    let out = merge(file, set(json!({ "apiBase": "https://b.test", "loginUrl": "https://c.test" }))).unwrap();
    assert_eq!(out["loginUrl"], "https://c.test");
    assert!(merge(json!([]), Default::default()).is_err());
}

#[test]
fn 拒绝任何层级的密钥_报错不带内容() {
    for file in [
        json!({ "apiKey": "x" }),
        json!({ "features": { "access_token": "x" } }),
        json!({ "list": [{ "CHAT_OAUTH_CLIENT_SECRET": "x" }] }),
        json!({ "siteName": "sk-abcdef" }),
        json!({ "authorization": "" }),
    ] {
        let error = load(file.clone(), &[]).err().unwrap_or_else(|| panic!("应当拒绝 {file}"));
        assert!(error.contains("credentials") && !error.contains("abcdef"));
    }
    assert!(load(json!({ "siteName": "关于 sk- 开头的说明", "oauthClientId": "chat" }), &[]).is_ok());
}

#[test]
fn 上游地址的来源() {
    let up = |file: Value, env: &[(&str, &str)]| load(file, env).map(|config| (config.upstream, config.warnings.len()));
    let api = || json!({ "apiBase": "https://api.test/new/", "imageRelay": true, "backend": true });
    assert_eq!(up(api(), &[]), Ok((Some("https://api.test/new".into()), 0)));
    assert_eq!(up(api(), &[("RELAY_UPSTREAM", "http://new-api:3000/")]), Ok((Some("http://new-api:3000".into()), 0)));
    assert_eq!(up(api(), &[("RELAY_UPSTREAM", "http://old"), ("API_UPSTREAM", "http://new/sub/")]), Ok((Some("http://new/sub".into()), 0)));
    assert_eq!(up(json!({}), &[]), Ok((None, 1)), "同源路径又没有填写时由浏览器直连");
    assert_eq!(up(json!({}), &[("API_UPSTREAM", "http://new-api:3000"), ("CHAT_IMAGE_RELAY", "false")]), Ok((Some("http://new-api:3000".into()), 1)));
    for bad in ["new-api:3000", "ftp://a", "http://u:p@a", "http://a/?b=1"] {
        assert!(up(api(), &[("API_UPSTREAM", bad)]).unwrap_err().contains("API_UPSTREAM"), "{bad}");
    }
    // 旧变量填错时忽略并提示，不能让原来能启动的站点停住。
    assert_eq!(up(api(), &[("RELAY_UPSTREAM", "new-api:3000")]), Ok((Some("https://api.test/new".into()), 1)));
    let settings = load(api(), &[]).unwrap().settings;
    assert!(!settings.contains_key("imageRelay") && !settings.contains_key("backend"));
}

#[test]
fn 内容安全策略随地址变化() {
    let policy = |env: &[(&str, &str)]| load(json!({ "apiBase": "https://api.test/v" }), env).unwrap().policy;
    let plain = policy(&[]);
    assert_eq!((plain.connect.as_str(), plain.frame.as_str(), plain.ancestors.as_str()), ("'self' https://api.test https:", "'self'", "'self'"));
    let full = policy(&[
        ("CHAT_OAUTH_ENABLED", "true"),
        ("CHAT_OAUTH_CLIENT_ID", "chat"),
        ("CHAT_OAUTH_BASE", "https://id.test"),
        ("CHAT_OAUTH_ON_PRESET", "true"),
        ("API_ORIGIN", "https://img.test/path"),
        ("CONSOLE_ORIGIN", "https://console.test"),
    ]);
    assert_eq!(full.connect, "'self' https://api.test https://id.test https://img.test https:");
    assert_eq!((full.frame.as_str(), full.ancestors.as_str()), ("'self' https://id.test", "'self' https://console.test"));
}
