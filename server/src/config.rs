//! 读取公开配置。检查规则与 src/config/site.ts 一致，由 tests/config-cases.json 共同约束。
//! 报错只写变量名或字段名，不写值。
use crate::dav::Server;
use reqwest::Url;
use serde_json::{Map, Value, json};
use std::{collections::BTreeMap, path::PathBuf};

pub type Settings = Map<String, Value>;
pub type Env<'a> = &'a dyn Fn(&str) -> Option<String>;
type Result<T> = std::result::Result<T, String>;

/// 只用来补全同源路径。浏览器会换成自己的地址。
const LOCAL: &str = "https://chat.invalid";

pub struct Config {
    pub settings: Settings,
    pub policy: Policy,
    /// 后端访问 New API 的地址，末尾不带斜杠。
    pub upstream: Option<String>,
    /// 允许转发的网盘。
    pub dav: Vec<Server>,
    pub web: PathBuf,
    pub data: PathBuf,
    pub port: u16,
    pub warnings: Vec<&'static str>,
}

/// 内容安全策略里随配置变化的部分。
pub struct Policy {
    pub connect: String,
    pub frame: String,
    pub ancestors: String,
}

pub struct Site {
    pub api_base: String,
    pub login_url: String,
    pub oauth_base: Option<String>,
    pub oauth_on_preset: bool,
    pub sync: bool,
    /// 允许浏览器直连用户填写的网盘。
    pub sync_custom: bool,
}

#[derive(serde::Deserialize)]
struct Fields {
    text: BTreeMap<String, String>,
    number: BTreeMap<String, String>,
    flag: BTreeMap<String, String>,
    feature: BTreeMap<String, String>,
    list: BTreeMap<String, String>,
}

impl Config {
    pub fn load(env: Env) -> Result<Self> {
        let filled = |name: &str| env(name).map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
        let file = filled("CONFIG_FILE").unwrap_or_else(|| "dist/config.json".into());
        let file = std::fs::read_to_string(file).ok().and_then(|text| serde_json::from_str(&text).ok());
        let file = file.ok_or("Cannot read config.json. Check its location and JSON syntax.")?;
        let mut settings = merge(file, read_env(env)?)?;
        let site = parse_site(&settings, LOCAL)?;

        let mut warnings = vec![];
        if filled("CHAT_IMAGE_RELAY").is_some() {
            warnings.push("CHAT_IMAGE_RELAY 不再使用，可以删除。对话和生图都由后端处理。");
        }
        // 旧版关掉中继时不检查 RELAY_UPSTREAM，填错了也能启动，升级后同样不能因此停住。
        let legacy = address(&filled, "RELAY_UPSTREAM").unwrap_or_else(|_| {
            warnings.push("RELAY_UPSTREAM 的格式不对，已忽略。请改用 API_UPSTREAM，填写完整的 HTTP(S) 地址。");
            None
        });
        let upstream = match address(&filled, "API_UPSTREAM")?.or(legacy) {
            Some(url) => Some(url),
            _ if origin(&site.api_base) != LOCAL => Some(site.api_base.clone()),
            _ => {
                warnings.push("后端不知道 New API 的地址，聊天由浏览器直连。apiBase 是同源路径时，请用 API_UPSTREAM 填写容器能访问的地址。");
                None
            }
        };
        for name in ["imageRelay", "backend"] {
            settings.remove(name);
        }
        let dav = if site.sync { servers(&filled)? } else { vec![] };
        // 网页只知道编号和名称，地址留在后端。
        settings.insert("syncServers".into(), dav.iter().map(|server| json!({ "id": server.id, "name": server.name })).collect());
        let drives = (site.sync && site.sync_custom).then(|| "https:".to_owned());
        let policy = Policy {
            connect: sources(&[Some(origin(&site.api_base)), site.oauth_base.as_deref().map(origin), extra(&filled, "API_ORIGIN")?, drives]),
            frame: sources(&[site.oauth_base.as_deref().filter(|_| site.oauth_on_preset).map(origin)]),
            ancestors: sources(&[extra(&filled, "CONSOLE_ORIGIN")?]),
        };
        Ok(Config {
            settings,
            policy,
            upstream,
            dav,
            web: filled("WEB_DIR").unwrap_or_else(|| "web".into()).into(),
            data: filled("DATA_DIR").unwrap_or_else(|| "/data".into()).into(),
            port: port(env)?,
            warnings,
        })
    }
}

pub fn port(env: Env) -> Result<u16> {
    let text = env("PORT").unwrap_or_default();
    if text.trim().is_empty() { Ok(3000) } else { text.trim().parse().map_err(|_| "PORT 应为端口号。".into()) }
}

fn fields() -> Fields {
    serde_json::from_str(include_str!("../public-env.json")).expect("public-env.json")
}

/// 只读取列在 public-env.json 里的变量，其他变量不会进入公开配置。
pub fn read_env(env: Env) -> Result<Settings> {
    let fields = fields();
    let filled = |name: &str| env(name).map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
    let flags = |fields: &BTreeMap<String, String>, target: &mut Settings| -> Result<()> {
        for (name, field) in fields {
            let Some(text) = filled(name) else { continue };
            let flag = match text.to_lowercase().as_str() {
                "true" => true,
                "false" => false,
                _ => return Err(format!("{name} 应为 true 或 false。")),
            };
            target.insert(field.clone(), flag.into());
        }
        Ok(())
    };
    let mut out = Settings::new();
    for (name, field) in &fields.text {
        if let Some(text) = filled(name) {
            out.insert(field.clone(), text.into());
        }
    }
    // 这两项留空表示跟随 apiBase，与没有填写不同。
    for (name, field) in [("CHAT_LOGIN_URL", "loginUrl"), ("CHAT_OAUTH_BASE", "oauthBase")] {
        if env(name).is_some() {
            out.entry(field).or_insert_with(|| "".into());
        }
    }
    flags(&fields.flag, &mut out)?;
    let mut features = Settings::new();
    flags(&fields.feature, &mut features)?;
    if !features.is_empty() {
        out.insert("features".into(), features.into());
    }
    for (name, field) in &fields.number {
        if let Some(text) = filled(name) {
            out.insert(field.clone(), number(&text).ok_or_else(|| format!("{name} 应为数字。"))?);
        }
    }
    for (name, field) in &fields.list {
        if let Some(text) = filled(name) {
            out.insert(field.clone(), text.split(',').map(str::trim).filter(|id| !id.is_empty()).collect());
        }
    }
    Ok(out)
}

fn number(text: &str) -> Option<Value> {
    let value = text.parse::<f64>().ok().filter(|n| n.is_finite())?;
    Some(if value.fract() == 0.0 && value.abs() < 9e15 { json!(value as i64) } else { json!(value) })
}

pub fn merge(file: Value, overrides: Settings) -> Result<Settings> {
    let Value::Object(mut config) = file else { return Err("Invalid config.json format.".into()) };
    reject_credentials(&Value::Object(config.clone()))?;
    reject_credentials(&Value::Object(overrides.clone()))?;
    if overrides.contains_key("apiBase") {
        config.insert("loginUrl".into(), "".into());
        config.insert("oauthBase".into(), "".into());
    }
    for (key, value) in overrides {
        match (config.get_mut(&key), value) {
            (Some(Value::Object(old)), Value::Object(new)) => old.extend(new),
            (Some(_), Value::Object(_)) => return Err(format!("{key} 应为对象。")),
            (_, value) => {
                config.insert(key, value);
            }
        }
    }
    Ok(config)
}

fn reject_credentials(value: &Value) -> Result<()> {
    const PRIVATE: [&str; 9] = ["key", "apikey", "token", "accesstoken", "refreshtoken", "idtoken", "clientsecret", "password", "authorization"];
    const MESSAGE: &str = "Public configuration must not contain credentials.";
    match value {
        Value::String(text) if is_api_key(text.trim()) => Err(MESSAGE.into()),
        Value::Array(items) => items.iter().try_for_each(reject_credentials),
        Value::Object(items) => items.iter().try_for_each(|(name, item)| {
            let field = name.to_lowercase().replace(['-', '_'], "");
            let field = field.strip_prefix("chat").unwrap_or(&field);
            let field = field.strip_prefix("oauth").unwrap_or(field);
            if PRIVATE.contains(&field) { Err(MESSAGE.into()) } else { reject_credentials(item) }
        }),
        _ => Ok(()),
    }
}

fn is_api_key(text: &str) -> bool {
    text.strip_prefix("sk-").is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|b| (0x21..=0x7e).contains(&b)))
}

/// 与 site.ts 的 endpoint 相同：完整网址或同源路径，除本机外必须用 HTTPS。
fn endpoint(value: &str, base: &str) -> Result<String> {
    let lower = value.to_lowercase();
    let absolute = lower.starts_with("http://") || lower.starts_with("https://");
    if !absolute && (!value.starts_with('/') || value.starts_with("//")) || value.contains(|c: char| "\\?#".contains(c) || c.is_whitespace()) {
        return Err("地址应为完整网址或以单个斜杠开头的路径。".into());
    }
    let url = Url::parse(base).and_then(|base| base.join(value)).map_err(|_| "服务地址格式错误。")?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !url.username().is_empty() || url.password().is_some() || url.scheme() != "https" && !local {
        return Err("请使用安全的服务地址。".into());
    }
    Ok(url.into())
}

pub fn parse_site(config: &Settings, base: &str) -> Result<Site> {
    let get = |key: &str| config.get(key).filter(|v| !v.is_null());
    let text = |key: &str| match get(key) {
        None => Ok(String::new()),
        Some(Value::String(text)) => Ok(text.trim().to_owned()),
        _ => Err(format!("{key} 应为文字。")),
    };
    let positive = |key: &str, whole: bool| match get(key).map(|v| v.as_f64()) {
        None => Ok(()),
        Some(Some(n)) if n > 0.0 && (!whole || n.fract() == 0.0 && n < 9_007_199_254_740_992.0) => Ok(()),
        Some(Some(n)) if n > 0.0 => Err(format!("{key} 应为正整数。")),
        _ => Err(format!("{key} 应为正数。")),
    };
    let switch = |key: &str, fallback: bool| match config.get(key) {
        None => Ok(fallback),
        Some(Value::Bool(value)) => Ok(*value),
        _ => Err(format!("{key} 应为布尔值。")),
    };
    let flag = |key: &str| switch(key, false);
    let models = |key: &str, message: &str| match get(key) {
        None => Ok(()),
        Some(Value::Array(ids)) if ids.iter().all(|id| id.as_str().is_some_and(|id| !id.trim().is_empty())) => Ok(()),
        _ => Err(message.to_owned()),
    };
    let or_root = |value: String| if value.is_empty() { "/".to_owned() } else { value };

    let api_base = endpoint(&or_root(text("apiBase")?), base)?.trim_end_matches('/').to_owned();
    if api_base.to_lowercase().ends_with("/v1") {
        return Err("接口根地址请去掉末尾的 /v1。".into());
    }
    flag("allowApiBaseEdit")?;
    flag("keyLogin")?;
    let login = text("loginUrl")?;
    let login_url = if login.is_empty() { api_base.clone() } else { endpoint(&login, base)? };
    let enabled = flag("oauthEnabled")?;
    if enabled && text("oauthClientId")?.is_empty() {
        return Err("开启 OAuth 登录需要填写 oauthClientId。".into());
    }
    let oauth = text("oauthBase")?;
    let oauth_base = match (enabled, oauth.is_empty()) {
        (false, _) => None,
        (true, true) => Some(api_base.clone()),
        (true, false) => Some(endpoint(&oauth, base)?.trim_end_matches('/').to_owned()),
    };
    models("visionModels", "支持图片的模型应为模型 ID 数组。")?;
    models("pdfModels", "pdfModels 应为模型 ID 数组。")?;
    let currency = text("quotaDisplayType")?;
    if get("quotaDisplayType").is_some() && currency != "USD" && currency != "CNY" {
        return Err("余额币种应为 USD 或 CNY。".into());
    }
    for key in ["siteName", "loginLabel", "defaultModel", "svgModel", "imageModel"] {
        text(key)?;
    }
    for key in ["consoleUrl", "appUrl", "termsUrl"] {
        let page = text(key)?;
        if !page.is_empty() {
            endpoint(&page, base)?;
        }
    }
    for key in ["maxFileMB", "maxQuestionMB", "maxStorageMB", "quotaPerUnit", "usdExchangeRate", "maxPdfMB"] {
        positive(key, false)?;
    }
    for key in ["maxPdfPages", "maxScanPages", "maxDocumentChars"] {
        positive(key, true)?;
    }
    match config.get("features") {
        None => {}
        Some(Value::Object(features)) => {
            for key in fields().feature.values() {
                if features.get(key).is_some_and(|value| !value.is_boolean()) {
                    return Err(format!("features.{key} 应为布尔值。"));
                }
            }
        }
        _ => return Err("features 应为对象。".into()),
    }
    let oauth_on_preset = flag("oauthOnPreset")? && enabled;
    let (sync, sync_custom) = (switch("sync", true)?, switch("syncCustom", true)?);
    Ok(Site { api_base, login_url, oauth_base, oauth_on_preset, sync, sync_custom })
}

type Filled<'a> = &'a dyn Fn(&str) -> Option<String>;

fn plain(value: &str) -> Option<Url> {
    let url = Url::parse(value).ok()?;
    let safe = matches!(url.scheme(), "http" | "https") && url.username().is_empty() && url.password().is_none();
    safe.then_some(url)
}

/// New API 可能部署在子路径下，保留路径。
fn address(filled: Filled, name: &str) -> Result<Option<String>> {
    let Some(value) = filled(name) else { return Ok(None) };
    let url = plain(&value).filter(|url| url.query().is_none() && url.fragment().is_none());
    let url = url.ok_or_else(|| format!("{name} must be an HTTP(S) address."))?;
    Ok(Some(url.as_str().trim_end_matches('/').to_owned()))
}

/// 坚果云不允许网页直接连接，固定由后端转发。其他网盘由部署方写成「名称=地址」，用逗号分开。
fn servers(filled: Filled) -> Result<Vec<Server>> {
    let mut out = vec![Server { id: "jianguoyun".into(), name: "坚果云".into(), base: "https://dav.jianguoyun.com/dav".into() }];
    for item in filled("CHAT_SYNC_SERVERS").unwrap_or_default().split(',').map(str::trim).filter(|item| !item.is_empty()) {
        let server = item.split_once('=').and_then(|(name, url)| {
            let url = plain(url.trim()).filter(|url| url.query().is_none() && url.fragment().is_none())?;
            (!name.trim().is_empty()).then(|| Server::new(name.trim(), url.as_str().trim_end_matches('/').to_owned()))
        });
        out.push(server.ok_or("CHAT_SYNC_SERVERS 应为「名称=地址」，多个用逗号分开。")?);
    }
    Ok(out)
}

fn extra(filled: Filled, name: &str) -> Result<Option<String>> {
    let Some(value) = filled(name) else { return Ok(None) };
    let url = plain(&value).ok_or_else(|| format!("{name} must be an HTTP(S) origin."))?;
    Ok(Some(url.origin().ascii_serialization()))
}

fn origin(url: &str) -> String {
    Url::parse(url).map(|url| url.origin().ascii_serialization()).unwrap_or_default()
}

fn sources(origins: &[Option<String>]) -> String {
    let mut out = vec!["'self'".to_owned()];
    for origin in origins.iter().flatten() {
        if origin != LOCAL && !out.contains(origin) {
            out.push(origin.clone());
        }
    }
    out.join(" ")
}
