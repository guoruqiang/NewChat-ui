//! 用真正的可执行文件测试强制结束、停止信号和命令行。
use super::*;
use std::process::{Child, Command, Stdio};

struct Process(Child, String);
impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn command(data: &Folder, port: u16, upstream: &str) -> Command {
    std::fs::write(data.0.join("config.json"), "{}").unwrap();
    let mut command = Command::new(env!("CARGO_BIN_EXE_newchat-server"));
    command.env_clear().env("CONFIG_FILE", data.0.join("config.json")).env("DATA_DIR", data.0.join("data")).env("PORT", port.to_string());
    command.env("CHAT_SYNC_SERVERS", format!("测试网盘={upstream}/dav"));
    command.env("API_UPSTREAM", upstream).stdout(Stdio::piped()).stderr(Stdio::piped());
    command
}

async fn start(data: &Folder, upstream: &str) -> Process {
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let process = Process(command(data, port, upstream).spawn().unwrap(), format!("http://127.0.0.1:{port}"));
    for _ in 0..500 {
        if reqwest::get(format!("{}/backend/health", process.1)).await.is_ok_and(|answer| answer.status() == 200) {
            return process;
        }
        sleep(ms(10)).await;
    }
    panic!("没有启动");
}

#[tokio::test]
async fn 强制结束后保留已收到的内容_不重新请求() {
    let data = Folder::new();
    let (upstream, mock) = mock().await;
    let http = Client::builder().no_proxy().build().unwrap();
    let mut process = start(&data, &upstream).await;
    let submit = async |url: &str, plan: Value| {
        let id = Uuid::new_v4();
        let answer = http.put(format!("{url}/backend/jobs/{id}?kind=chat")).bearer_auth(KEY).body(plan.to_string()).send().await.unwrap();
        assert_eq!(answer.status(), 202);
        id
    };
    let get = async |url: &str, id: Uuid, from: usize| {
        let answer = http.get(format!("{url}/backend/jobs/{id}?from={from}")).bearer_auth(KEY).send().await.unwrap();
        (head(&answer, "x-job-state"), answer.text().await.unwrap())
    };
    let done = submit(&process.1, json!({ "steps": [[0, event("完成")]] })).await;
    let open = submit(&process.1, json!({ "steps": [[0, event("片段")], [0, "data: {\"半"]], "end": "hang" })).await;
    let plain = submit(&process.1, json!({ "type": "application/json", "steps": [[0, "{\"a\":"]], "end": "hang" })).await;
    sleep(ms(400)).await;
    process.0.kill().unwrap();
    process.0.wait().unwrap();

    let process = start(&data, &upstream).await;
    assert_eq!(get(&process.1, done, 0).await, ("done".into(), event("完成")));
    let (state, text) = get(&process.1, open, 0).await;
    assert!(state == "done" && text.starts_with(&event("片段")) && !text.contains("半") && text.contains("\"restarted\""), "{text}");
    assert!(get(&process.1, plain, 0).await.1.starts_with("{\"error\""));
    // 浏览器收到的比落盘的多时，也要能读到完整的说明。
    let (state, late) = get(&process.1, open, event("片段").len() + 30).await;
    assert!(state == "done" && late.starts_with("\n\ndata: {\"error\"") && late.ends_with("}\n\n"), "{late}");
    assert_eq!(mock.count(), 3);
}

#[cfg(unix)]
#[tokio::test]
async fn 收到停止信号就退出_日志没有密钥和内容() {
    let data = Folder::new();
    let (upstream, _mock) = mock().await;
    let mut process = start(&data, &upstream).await;
    let http = Client::builder().no_proxy().build().unwrap();
    let plan = json!({ "steps": [[0, event("回答内容")]], "question": "提问内容" }).to_string();
    let url = format!("{}/backend/jobs/{}?kind=chat", process.1, Uuid::new_v4());
    http.put(&url).bearer_auth(KEY).body(plan).send().await.unwrap();
    http.get(&url).bearer_auth(KEY).send().await.unwrap().text().await.unwrap();
    let drive = newchat_server::dav::Server::new("", upstream.clone() + "/dav").id;
    let url = format!("{}/backend/dav/{drive}/NewChat-ui/objects/0a/0a1b", process.1);
    let answer = http.put(&url).basic_auth("student", Some("app-password")).body("同步内容").send().await.unwrap();
    assert_eq!(answer.status(), 200);
    let port = process.1.rsplit(':').next().unwrap().parse().unwrap();
    assert!(command(&data, port, &upstream).arg("health").status().unwrap().success());
    let started = std::time::Instant::now();
    Command::new("kill").arg(process.0.id().to_string()).status().unwrap();
    let mut log = String::new();
    std::io::Read::read_to_string(&mut process.0.stdout.take().unwrap(), &mut log).unwrap();
    assert!(process.0.wait().unwrap().success());
    assert!(started.elapsed() < ms(1000), "{:?}", started.elapsed());
    assert!(log.contains("任务结束") && log.contains("result=\"done\""), "{log}");
    for secret in [KEY, "回答内容", "提问内容", "127.0.0.1", "同步内容", "app-password", "c3R1ZGVud", "objects"] {
        assert!(!log.contains(secret), "{log}");
    }
    assert!(!command(&data, port, &upstream).arg("health").status().unwrap().success());
}

#[test]
fn 配置有误时不启动_只说明变量名() {
    let data = Folder::new();
    let output = command(&data, 1, "http://user:secret@host").output().unwrap();
    let error = String::from_utf8(output.stderr).unwrap();
    assert!(!output.status.success() && error.contains("API_UPSTREAM") && !error.contains("secret"), "{error}");
}

#[tokio::test]
async fn 数据目录不可写时照常工作() {
    let data = Folder::new();
    std::fs::write(data.0.join("data"), "这里是一个文件").unwrap();
    let (upstream, _mock) = mock().await;
    let temp = data.0.join("temp");
    std::fs::create_dir_all(&temp).unwrap();
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let mut process = Process(command(&data, port, &upstream).env("TMPDIR", &temp).spawn().unwrap(), String::new());
    let url = format!("http://127.0.0.1:{port}/backend/health");
    let mut fine = false;
    for _ in 0..200 {
        fine = reqwest::get(&url).await.is_ok_and(|answer| answer.status() == 200);
        if fine {
            break;
        }
        sleep(ms(10)).await;
    }
    process.0.kill().unwrap();
    let mut log = String::new();
    std::io::Read::read_to_string(&mut process.0.stdout.take().unwrap(), &mut log).unwrap();
    assert!(fine && log.contains("DATA_DIR") && temp.join("newchat/newchat.db").exists(), "{log}");
}
