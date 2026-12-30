//! 原型：一个进程同时提供静态站点和任务接口，回答加密写入 SQLite。只用于验证设计。
use aes_gcm::{Aes256Gcm, KeyInit, aead::Aead};
use axum::{
    Router,
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, put},
};
use futures_util::stream;
use sha2::{Digest, Sha256};
use sqlx::{Connection, Row, SqliteConnection, SqlitePool, sqlite::*};
use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    sync::{mpsc, oneshot, watch},
    time::{Instant, timeout, timeout_at},
};
use tokio_util::sync::CancellationToken;
use tower_http::services::{ServeDir, ServeFile};
use uuid::Uuid;

const PIECE: usize = 256 * 1024;

#[derive(Default)]
struct Live {
    row: i64,
    stored: u64,
    ready: u64,
    tail: VecDeque<(u64, Bytes)>,
    status: u16,
    kind: String,
    note: Option<Bytes>,
    ended: bool,
    removed: bool,
}
struct Job {
    uuid: Uuid,
    owner: Vec<u8>,
    salt: Uuid,
    live: Mutex<Live>,
    beat: watch::Sender<()>,
    stop: CancellationToken,
}
enum Op {
    Open(Arc<Job>, oneshot::Sender<bool>),
    Head(Arc<Job>),
    Append(Arc<Job>, u64, usize, Vec<u8>),
    End(Arc<Job>, Option<String>),
    Remove(Arc<Job>, oneshot::Sender<bool>),
}
struct App {
    jobs: Mutex<HashMap<Uuid, Arc<Job>>>,
    ops: mpsc::Sender<Op>,
    db: SqlitePool,
    http: reqwest::Client,
    upstream: String,
    wait: Duration,
    closing: CancellationToken,
}

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as i64
}
fn cipher(key: &str, salt: Uuid, id: Uuid) -> Aes256Gcm {
    let mut out = [0u8; 32];
    hkdf::Hkdf::<Sha256>::new(Some(salt.as_bytes()), key.as_bytes()).expand(id.as_bytes(), &mut out).unwrap();
    Aes256Gcm::new(&out.into())
}
// 每个任务的密钥都带随机盐，起始位置在任务内不重复，可以直接作随机数。
fn nonce(start: u64) -> [u8; 12] {
    let mut out = [0u8; 12];
    out[4..].copy_from_slice(&start.to_be_bytes());
    out
}

impl Job {
    fn new(uuid: Uuid, owner: Vec<u8>, salt: Uuid, live: Live) -> Arc<Self> {
        Arc::new(Job { uuid, owner, salt, live: Mutex::new(live), beat: watch::channel(()).0, stop: CancellationToken::new() })
    }
    fn change<T>(&self, f: impl FnOnce(&mut Live) -> T) -> T {
        let out = f(&mut self.live.lock().unwrap());
        self.beat.send_replace(());
        out
    }
}

/// 唯一的写入者。50 毫秒内的写入合并为一次提交，提交后才把内存里的尾部放掉。
async fn writer(mut db: SqliteConnection, mut ops: mpsc::Receiver<Op>) {
    while let Some(first) = ops.recv().await {
        let mut tx = db.begin().await.unwrap();
        let until = Instant::now() + Duration::from_millis(50);
        let (mut acks, mut stored, mut next) = (vec![], vec![], Some(first));
        while let Some(op) = next {
            let mut urgent = false;
            match op {
                Op::Open(job, ack) => {
                    let row = sqlx::query("INSERT INTO jobs(uuid, owner, salt, created) VALUES(?, ?, ?, ?)")
                        .bind(job.uuid.as_bytes().as_slice()).bind(&job.owner).bind(job.salt.as_bytes().as_slice()).bind(now())
                        .execute(&mut *tx).await.unwrap().last_insert_rowid();
                    job.live.lock().unwrap().row = row;
                    acks.push(ack);
                    urgent = true;
                }
                Op::Head(job) => {
                    let (row, status, kind) = { let l = job.live.lock().unwrap(); (l.row, l.status, l.kind.clone()) };
                    sqlx::query("UPDATE jobs SET status = ?, type = ? WHERE id = ?").bind(status).bind(kind).bind(row).execute(&mut *tx).await.unwrap();
                }
                Op::Append(job, start, size, data) => {
                    let row = job.live.lock().unwrap().row;
                    let _ = sqlx::query("INSERT INTO chunks VALUES(?, ?, ?)").bind(row).bind(start as i64).bind(data).execute(&mut *tx).await;
                    stored.push((job, start + size as u64));
                }
                Op::End(job, note) => {
                    let row = job.live.lock().unwrap().row;
                    sqlx::query("UPDATE jobs SET ended = ?, note = ? WHERE id = ?").bind(now()).bind(note).bind(row).execute(&mut *tx).await.unwrap();
                }
                Op::Remove(job, ack) => {
                    let row = job.live.lock().unwrap().row;
                    sqlx::query("DELETE FROM jobs WHERE id = ?").bind(row).execute(&mut *tx).await.unwrap();
                    acks.push(ack);
                    urgent = true;
                }
            }
            next = if urgent { ops.try_recv().ok() } else { timeout_at(until, ops.recv()).await.ok().flatten() };
        }
        tx.commit().await.unwrap();
        for (job, end) in stored {
            let mut live = job.live.lock().unwrap();
            live.stored = end;
            while live.tail.front().is_some_and(|(start, part)| start + part.len() as u64 <= end) {
                live.tail.pop_front();
            }
        }
        for ack in acks { let _ = ack.send(true); }
    }
}

async fn push(app: &App, job: &Arc<Job>, cipher: &Aes256Gcm, mut data: Bytes) {
    while !data.is_empty() {
        let part = data.split_to(data.len().min(PIECE));
        let start = job.live.lock().unwrap().ready;
        let sealed = cipher.encrypt(&nonce(start).into(), part.as_ref()).unwrap();
        let size = part.len();
        job.change(|l| { l.ready += size as u64; l.tail.push_back((start, part)); });
        let _ = app.ops.send(Op::Append(job.clone(), start, size, sealed)).await;
    }
}
async fn finish(app: &App, job: &Arc<Job>, note: Option<String>) {
    job.change(|l| { l.ended = true; l.note = note.clone().map(Bytes::from); });
    let _ = app.ops.send(Op::End(job.clone(), note)).await;
}
async fn fail(app: &App, job: &Arc<Job>, status: u16, message: &str) {
    let error = serde_json::json!({ "error": { "message": message } }).to_string();
    if job.live.lock().unwrap().ready > 0 { return finish(app, job, Some(format!("data: {error}\n\n"))).await; }
    { let mut l = job.live.lock().unwrap(); l.status = status; l.kind = "application/json".into(); }
    let _ = app.ops.send(Op::Head(job.clone())).await;
    finish(app, job, Some(error)).await;
}
fn boundary(data: &[u8]) -> Option<usize> {
    let find = |mark: &[u8]| data.windows(mark.len()).rposition(|w| w == mark).map(|at| at + mark.len());
    find(b"\n\n").max(find(b"\r\n\r\n"))
}

async fn run(app: Arc<App>, job: Arc<Job>, path: &'static str, key: String, kind: String, body: Bytes) {
    let secret = cipher(&key, job.salt, job.uuid);
    let send = app.http.post(format!("{}{path}", app.upstream)).header("authorization", format!("Bearer {key}")).header("content-type", kind).body(body).send();
    const CUT: &str = "后端已重启，回答没有收完。渠道可能仍会计费。";
    let mut res = tokio::select! {
        _ = job.stop.cancelled() => return,
        _ = app.closing.cancelled() => return fail(&app, &job, 502, CUT).await,
        res = send => match res {
            Ok(res) => res,
            Err(error) if error.is_connect() => return fail(&app, &job, 502, "后端没有连上 New API，请求没有发出。").await,
            Err(_) => return fail(&app, &job, 502, "与 New API 的连接已中断。渠道可能仍会计费。").await,
        }
    };
    let kind = res.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("application/json").to_owned();
    let events = kind.starts_with("text/event-stream");
    { let mut l = job.live.lock().unwrap(); l.status = res.status().as_u16(); l.kind = kind; }
    let _ = app.ops.send(Op::Head(job.clone())).await;
    let mut rest = Vec::new();
    loop {
        let part = tokio::select! {
            _ = job.stop.cancelled() => return,
            _ = app.closing.cancelled() => return fail(&app, &job, 502, CUT).await,
            part = timeout(Duration::from_secs(600), res.chunk()) => part,
        };
        match part {
            Ok(Ok(Some(part))) => {
                rest.extend_from_slice(&part);
                if events && let Some(end) = boundary(&rest) {
                    let tail = rest.split_off(end);
                    push(&app, &job, &secret, std::mem::replace(&mut rest, tail).into()).await;
                }
            }
            Ok(Ok(None)) => break,
            _ => return fail(&app, &job, 502, "New API 的响应中断。渠道可能仍会计费。").await,
        }
    }
    push(&app, &job, &secret, rest.into()).await;
    finish(&app, &job, None).await;
}

fn reply(status: u16, state: &str) -> Response {
    (StatusCode::from_u16(status).unwrap(), [("x-job-state", state), ("cache-control", "no-store")]).into_response()
}
fn bearer(headers: &HeaderMap) -> Option<String> {
    headers.get(header::AUTHORIZATION)?.to_str().ok()?.strip_prefix("Bearer ").map(str::to_owned)
}
fn mine(app: &App, id: Uuid, key: &str) -> Option<Arc<Job>> {
    app.jobs.lock().unwrap().get(&id).filter(|job| job.owner == Sha256::digest(key).to_vec()).cloned()
}

#[derive(serde::Deserialize)]
struct Submit { kind: String }
async fn submit(State(app): State<Arc<App>>, Path(id): Path<Uuid>, Query(q): Query<Submit>, headers: HeaderMap, body: Bytes) -> Response {
    let Some(key) = bearer(&headers) else { return reply(401, "none") };
    let path = match q.kind.as_str() { "responses" => "/v1/responses", "chat" => "/v1/chat/completions", "image" => "/v1/images/generations", "edit" => "/v1/images/edits", _ => return reply(400, "none") };
    let owner = Sha256::digest(&key).to_vec();
    let job = {
        let mut jobs = app.jobs.lock().unwrap();
        if let Some(job) = jobs.get(&id) { return if job.owner == owner { reply(202, "pending") } else { reply(404, "none") } }
        let job = Job::new(id, owner, Uuid::new_v4(), Live::default());
        jobs.insert(id, job.clone());
        job
    };
    let (ack, opened) = oneshot::channel();
    let _ = app.ops.send(Op::Open(job.clone(), ack)).await;
    if opened.await.is_err() { app.jobs.lock().unwrap().remove(&id); return reply(503, "none") }
    let kind = headers.get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("application/json").to_owned();
    tokio::spawn(run(app, job, path, key, kind, body));
    reply(202, "pending")
}

/// 已提交的部分从 SQLite 读，还没提交的从内存尾部读。
async fn read(app: &App, job: &Job, secret: &Aes256Gcm, from: u64) -> Vec<Bytes> {
    let (row, stored, tail) = {
        let l = job.live.lock().unwrap();
        let tail = l.tail.iter().filter(|(start, part)| start + part.len() as u64 > from)
            .map(|(start, part)| part.slice(from.saturating_sub(*start) as usize..)).collect::<Vec<_>>();
        (l.row, l.stored, tail)
    };
    if from >= stored { return tail }
    let rows = sqlx::query("SELECT start, data FROM chunks WHERE job = ?1 AND start >= (SELECT max(start) FROM chunks WHERE job = ?1 AND start <= ?2) ORDER BY start LIMIT 16")
        .bind(row).bind(from as i64).fetch_all(&app.db).await.unwrap_or_default();
    rows.iter().map(|r| {
        let start = r.get::<i64, _>(0) as u64;
        let part = Bytes::from(secret.decrypt(&nonce(start).into(), r.get::<&[u8], _>(1)).unwrap());
        part.slice(from.saturating_sub(start) as usize..)
    }).collect()
}

#[derive(serde::Deserialize)]
struct From { #[serde(default)] from: u64 }
async fn fetch(State(app): State<Arc<App>>, Path(id): Path<Uuid>, Query(From { from }): Query<From>, headers: HeaderMap) -> Response {
    let Some(key) = bearer(&headers) else { return reply(401, "none") };
    let Some(job) = mine(&app, id, &key) else { return reply(404, "none") };
    let until = Instant::now() + app.wait;
    let mut beat = job.beat.subscribe();
    let (ended, status, kind) = loop {
        beat.borrow_and_update();
        {
            let l = job.live.lock().unwrap();
            if l.removed { return reply(404, "none") }
            if l.ended || l.ready > from { break (l.ended, l.status, l.kind.clone()) }
        }
        tokio::select! {
            _ = app.closing.cancelled() => return reply(202, "pending"),
            changed = timeout_at(until, beat.changed()) => if changed.is_err() { return reply(202, "pending") }
        }
    };
    let secret = cipher(&key, job.salt, job.uuid);
    let body = stream::unfold((app, job, beat, secret, from), move |(app, job, mut beat, secret, at)| async move {
        loop {
            beat.borrow_and_update();
            let parts = read(&app, &job, &secret, at).await;
            let size: usize = parts.iter().map(Bytes::len).sum();
            if size > 0 {
                let data = if parts.len() == 1 { parts[0].clone() } else { parts.concat().into() };
                return Some((Ok::<_, std::io::Error>(data), (app, job, beat, secret, at + size as u64)));
            }
            let (over, note, ready) = { let l = job.live.lock().unwrap(); (l.ended || l.removed, l.note.clone(), l.ready) };
            if ended && over && let Some(note) = note && at < ready + note.len() as u64 {
                let rest = note.slice((at - ready) as usize..);
                let next = at + rest.len() as u64;
                return Some((Ok(rest), (app, job, beat, secret, next)));
            }
            if over || Instant::now() >= until { return None }
            tokio::select! {
                _ = app.closing.cancelled() => return None,
                changed = timeout_at(until, beat.changed()) => if changed.is_err() { return None }
            }
        }
    });
    Response::builder().header("x-job-state", if ended { "done" } else { "partial" }).header("x-job-status", status).header("x-job-type", kind)
        .header("content-type", "application/octet-stream").header("cache-control", "no-store").header("x-accel-buffering", "no").body(Body::from_stream(body)).unwrap()
}
async fn remove(State(app): State<Arc<App>>, Path(id): Path<Uuid>, headers: HeaderMap) -> Response {
    let Some(job) = bearer(&headers).and_then(|key| mine(&app, id, &key)) else { return reply(404, "none") };
    app.jobs.lock().unwrap().remove(&id);
    job.stop.cancel();
    job.change(|l| l.removed = true);
    let (ack, gone) = oneshot::channel();
    let _ = app.ops.send(Op::Remove(job, ack)).await;
    let _ = gone.await;
    reply(204, "none")
}

#[tokio::main]
async fn main() {
    let env = |name: &str| std::env::var(name).unwrap_or_default();
    let options = SqliteConnectOptions::new().filename(env("DB")).create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal).synchronous(SqliteSynchronous::Normal).auto_vacuum(SqliteAutoVacuum::Incremental);
    let db = SqlitePoolOptions::new().max_connections(4).connect_with(options.clone()).await.unwrap();
    sqlx::migrate!().run(&db).await.unwrap();
    let mut jobs = HashMap::new();
    // 重启：收完的照常可取，没收完的补一条说明，不重新请求。
    for r in sqlx::query("SELECT jobs.*, (SELECT coalesce(max(start + length(data) - 16), 0) FROM chunks WHERE job = jobs.id) AS size FROM jobs").fetch_all(&db).await.unwrap() {
        let (size, ended) = (r.get::<i64, _>("size") as u64, r.get::<Option<i64>, _>("ended").is_some());
        let error = serde_json::json!({ "error": { "message": "后端已重启，回答没有收完。渠道可能仍会计费。" } }).to_string();
        let note = if ended { r.get("note") } else if size > 0 { Some(format!("data: {error}\n\n")) } else { Some(error) };
        let uuid = Uuid::from_slice(r.get("uuid")).unwrap();
        jobs.insert(uuid, Job::new(uuid, r.get("owner"), Uuid::from_slice(r.get("salt")).unwrap(), Live {
            row: r.get("id"), stored: size, ready: size, ended: true, note: note.map(Bytes::from),
            status: r.get::<Option<u16>, _>("status").unwrap_or(502), kind: r.get::<Option<String>, _>("type").unwrap_or("application/json".into()), ..Default::default()
        }));
    }
    let (ops, queue) = mpsc::channel(4096);
    use sqlx::ConnectOptions;
    let writing = tokio::spawn(writer(options.connect().await.unwrap(), queue));
    let http = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).retry(reqwest::retry::never()).no_proxy().http1_only()
        .pool_max_idle_per_host(0).referer(false).connect_timeout(Duration::from_secs(10)).build().unwrap();
    let closing = CancellationToken::new();
    let app = Arc::new(App { jobs: Mutex::new(jobs), ops, db, http, upstream: env("UPSTREAM"), wait: Duration::from_millis(env("WAIT").parse().unwrap_or(25_000)), closing: closing.clone() });
    let web = env("WEB");
    let router = Router::new()
        .route("/backend/health", get(|| async { "ok" }))
        .route("/backend/jobs/{id}", put(submit).get(fetch).delete(remove))
        .layer(DefaultBodyLimit::max(100 * 1024 * 1024)).with_state(app.clone())
        .fallback_service(ServeDir::new(&web).fallback(ServeFile::new(format!("{web}/index.html"))));
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", env("PORT").parse().unwrap())).await.unwrap();
    println!("ready");
    axum::serve(listener, router).with_graceful_shutdown(async move {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).unwrap();
        term.recv().await;
        closing.cancel();
    }).await.unwrap();
    drop(app);
    let _ = timeout(Duration::from_secs(5), writing).await;
}
