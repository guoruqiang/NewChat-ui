use newchat_server::{App, config, jobs, serve};
use std::process::ExitCode;
use tokio::{
    net::TcpListener,
    signal::unix::{SignalKind, signal},
};
use tracing_subscriber::{filter::Targets, prelude::*};

#[tokio::main]
async fn main() -> ExitCode {
    let env = |name: &str| std::env::var(name).ok();
    let run = async {
        if std::env::args().nth(1).as_deref() == Some("health") {
            let url = format!("http://127.0.0.1:{}/backend/health", config::port(&env)?);
            let client = reqwest::Client::builder().no_proxy().timeout(std::time::Duration::from_secs(4)).build()?;
            client.get(url).send().await?.error_for_status()?;
            return Ok(());
        }
        start(&env).await
    };
    match run.await {
        Ok(()) => ExitCode::SUCCESS,
        Err::<_, Box<dyn std::error::Error + Send + Sync>>(error) => {
            eprintln!("Error: {error}");
            ExitCode::FAILURE
        }
    }
}

async fn start(env: config::Env<'_>) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    // 只输出本程序的日志。依赖库的调试日志可能带有请求头。
    let level = env("LOG").and_then(|level| level.trim().parse().ok()).unwrap_or(tracing::Level::INFO);
    tracing_subscriber::registry()
        .with(tracing_subscriber::fmt::layer().with_ansi(false).with_target(false))
        .with(Targets::new().with_target("newchat_server", level))
        .init();

    let config = config::Config::load(env)?;
    for warning in &config.warnings {
        tracing::warn!("{warning}");
    }
    let port = config.port;
    let app = App::new(config, jobs::Limits::default()).await?;
    // 同时接受 IPv4 和 IPv6。关闭了 IPv6 的主机只监听 IPv4。
    let listener = match TcpListener::bind(("::", port)).await {
        Ok(listener) => listener,
        Err(_) => TcpListener::bind(("0.0.0.0", port)).await?,
    };
    let (mut term, mut int) = (signal(SignalKind::terminate())?, signal(SignalKind::interrupt())?);
    tracing::info!(port, version = env!("CARGO_PKG_VERSION"), "后端已启动");
    serve(app, listener, async move {
        tokio::select! { _ = term.recv() => {}, _ = int.recv() => {} }
    })
    .await?;
    Ok(())
}
