//! NewChat 的轻后端：一个程序同时提供网页、替浏览器守住与 New API 的连接、短期暂存回答。
pub mod api;
pub mod config;
pub mod dav;
pub mod error;
pub mod jobs;
pub mod site;
pub mod store;
pub mod upstream;

use axum::serve::ListenerExt;
use std::{net::SocketAddr, sync::Arc};
use tokio::net::TcpListener;

pub struct App {
    pub jobs: Arc<jobs::Jobs>,
    pub upstream: Arc<upstream::Upstream>,
    pub site: site::Site,
    pub dav: dav::Dav,
}

type Error = Box<dyn std::error::Error + Send + Sync>;

impl App {
    pub async fn new(config: config::Config, limits: jobs::Limits) -> Result<Arc<Self>, Error> {
        let (store, folder) = store::Store::open_or_temporary(&config.data).await?;
        if folder != config.data {
            tracing::warn!("数据目录不可写，回答暂存在系统临时目录，重建容器后不能取回。请检查 DATA_DIR 的权限");
        }
        let upstream = Arc::new(upstream::Upstream::new(config.upstream, limits.connect)?);
        let dav = dav::Dav::new(config.dav, limits.connect)?;
        let jobs = jobs::Jobs::load(store, upstream.clone(), limits).await?;
        Ok(Arc::new(App { jobs, upstream, site: site::Site::new(&config.web, config.settings, &config.policy), dav }))
    }
}

/// 一直运行到 `stop` 完成。返回前等在途任务收尾并写完数据库。
pub async fn serve(app: Arc<App>, listener: TcpListener, stop: impl Future<Output = ()> + Send + 'static) -> std::io::Result<()> {
    let limits = app.jobs.limits.clone();
    let background = tokio::spawn({
        let app = app.clone();
        async move { tokio::join!(app.upstream.watch(limits.connect.min(std::time::Duration::from_secs(5)), limits.sweep), app.jobs.sweep()) }
    });
    let router = api::router(app.clone()).fallback(axum::routing::any(site::page).with_state(app.clone()));
    let listener = listener.tap_io(|connection| {
        let _ = connection.set_nodelay(true);
    });
    let jobs = app.jobs.clone();
    let server = axum::serve(listener, router.into_make_service_with_connect_info::<SocketAddr>()).with_graceful_shutdown(async move {
        stop.await;
        jobs.stop().await;
    });
    // 还在慢慢上传的连接不会自己结束，不能让它们拖住退出。
    let result = tokio::select! {
        result = server.into_future() => result,
        _ = async { app.jobs.closing.cancelled().await; tokio::time::sleep(std::time::Duration::from_secs(1)).await } => Ok(()),
    };
    background.abort();
    app.jobs.close().await;
    result
}
