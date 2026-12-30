//! 任务：把一次模型请求收完并暂存，浏览器随时可以从任意位置接着取。
//! 只收和存，不理解内容。任何情况都不会重新请求上游。
use crate::{
    error::{Code, Failure},
    store::{Cipher, Log, Store, now},
    upstream::Upstream,
};
use axum::{
    body::{Body, Bytes},
    http::{HeaderMap, Method, StatusCode, header},
    response::Response,
};
use futures_util::{StreamExt, stream};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering::Relaxed},
    },
    time::Duration,
};
use tokio::{
    sync::watch,
    time::{Instant, sleep_until, timeout, timeout_at},
};
use tokio_util::{sync::CancellationToken, task::TaskTracker};
use uuid::Uuid;

const MB: u64 = 1024 * 1024;

#[derive(Clone)]
pub struct Limits {
    /// 单次查询最多多久。短于常见代理的 60 秒超时。
    pub wait: Duration,
    pub connect: Duration,
    /// 上传停住多久后放弃。手机换网络时，服务器收不到断开的通知。
    pub stall: Duration,
    /// 上游一直没有数据时，多久后停止等待。
    pub idle: Duration,
    /// 一次生成的总时限。
    pub total: Duration,
    /// 结束后没人来取时的保留时间。
    pub keep: Duration,
    /// 收到停止信号后，等在途任务多久。
    pub drain: Duration,
    /// 清理过期任务和重试上游的间隔。
    pub sweep: Duration,
    /// 单个请求或单个结果的大小上限。
    pub body: u64,
    /// 正在上传的请求体一共占多少内存。
    pub memory: u64,
    /// 全部暂存内容占多少磁盘。
    pub disk: u64,
    pub jobs: usize,
    pub per_owner: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Limits {
            wait: Duration::from_secs(25),
            connect: Duration::from_secs(10),
            stall: Duration::from_secs(30),
            idle: Duration::from_secs(10 * 60),
            total: Duration::from_secs(30 * 60),
            keep: Duration::from_secs(60 * 60),
            drain: Duration::from_secs(8),
            sweep: Duration::from_secs(60),
            body: 100 * MB,
            memory: (container_memory() / 4).clamp(128 * MB, 512 * MB),
            disk: 2048 * MB,
            jobs: 400,
            per_owner: 32,
        }
    }
}

/// 容器的内存上限和整机内存里较小的。都读不到时当作足够大。
fn container_memory() -> u64 {
    let limit = ["/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"]
        .iter()
        .find_map(|path| std::fs::read_to_string(path).ok()?.trim().parse().ok())
        .unwrap_or(u64::MAX);
    limit.min(std::fs::read_to_string("/proc/meminfo").ok().and_then(|text| total_memory(&text)).unwrap_or(u64::MAX))
}

fn total_memory(meminfo: &str) -> Option<u64> {
    let line = meminfo.lines().find_map(|line| line.strip_prefix("MemTotal:"))?;
    Some(line.trim().strip_suffix("kB")?.trim().parse::<u64>().ok()? * 1024)
}

type Owner = [u8; 32];

pub fn owner(key: &str) -> Owner {
    Sha256::digest(key).into()
}

struct Job {
    id: Uuid,
    owner: Owner,
    salt: Uuid,
    state: Mutex<State>,
    /// 有变化就唤醒正在等待的读取者。
    beat: watch::Sender<()>,
    stop: CancellationToken,
}

#[derive(Default)]
struct State {
    log: Option<Arc<Log>>,
    /// 已收到的字节数，和其中可以交给浏览器的部分。
    written: u64,
    ready: u64,
    status: u16,
    kind: String,
    /// 末尾补给浏览器的错误说明。
    note: Option<Bytes>,
    ended: Option<i64>,
    removed: bool,
}

impl Job {
    fn new(id: Uuid, owner: Owner, salt: Uuid, state: State) -> Arc<Self> {
        Arc::new(Job { id, owner, salt, state: Mutex::new(state), beat: watch::channel(()).0, stop: CancellationToken::new() })
    }
    fn look<T>(&self, f: impl FnOnce(&State) -> T) -> T {
        f(&self.state.lock().unwrap())
    }
    fn change<T>(&self, f: impl FnOnce(&mut State) -> T) -> T {
        let out = f(&mut self.state.lock().unwrap());
        self.beat.send_replace(());
        out
    }
    fn log(&self) -> Option<Arc<Log>> {
        self.look(|state| state.log.clone())
    }
}

/// 占用的内存额度，离开作用域时自动归还。
pub struct Held(Arc<AtomicU64>, u64);
impl Held {
    fn grow(&mut self, size: u64, limit: u64) -> bool {
        self.1 += size;
        self.0.fetch_add(size, Relaxed) + size <= limit
    }
}
impl Drop for Held {
    fn drop(&mut self) {
        self.0.fetch_sub(self.1, Relaxed);
    }
}

pub struct Jobs {
    pub limits: Limits,
    store: Store,
    upstream: Arc<Upstream>,
    all: Mutex<HashMap<Uuid, Arc<Job>>>,
    uploading: Arc<AtomicU64>,
    stored: AtomicU64,
    /// 磁盘写满时没能删掉的内容，定时重试。
    leftover: Mutex<Vec<Arc<Log>>>,
    running: TaskTracker,
    /// 不再接收新任务。
    draining: CancellationToken,
    /// 立即结束所有连接。
    pub closing: CancellationToken,
}

/// 一次提交里来自浏览器的部分。
pub struct Submit {
    pub id: Uuid,
    pub path: &'static str,
    pub key: String,
    pub headers: HeaderMap,
    pub body: Body,
}

impl Jobs {
    pub async fn load(store: Store, upstream: Arc<Upstream>, limits: Limits) -> sqlx::Result<Arc<Self>> {
        let mut all = HashMap::new();
        let mut stored = 0;
        for saved in store.saved().await? {
            // 收完的照常可取。没收完的保留完整的部分，补一条说明，不重新请求。
            let mut state = State {
                log: Some(saved.log.clone()),
                written: saved.written,
                ready: saved.size,
                status: saved.status.unwrap_or(502),
                kind: saved.kind.unwrap_or_else(|| "application/json".into()),
                note: saved.note.map(Bytes::from),
                ended: saved.ended,
                removed: false,
            };
            if state.ended.is_none() {
                let note = state.cut(&Failure::of(Code::Restarted));
                store.head(&saved.log, state.status, state.kind.clone()).await;
                store.end(&saved.log, state.ready, Some(note)).await;
            }
            stored += state.written;
            all.insert(saved.id, Job::new(saved.id, saved.owner, saved.salt, state));
        }
        Ok(Arc::new(Jobs {
            limits,
            store,
            upstream,
            all: Mutex::new(all),
            uploading: Arc::default(),
            stored: AtomicU64::new(stored),
            leftover: Mutex::default(),
            running: TaskTracker::new(),
            draining: CancellationToken::new(),
            closing: CancellationToken::new(),
        }))
    }

    fn find(&self, id: Uuid, key: &str) -> Option<Arc<Job>> {
        self.all.lock().unwrap().get(&id).filter(|job| job.owner == owner(key)).cloned()
    }

    /// 占住编号。已经存在时返回空，编号属于别人时与不存在的回答一样。
    fn reserve(&self, id: Uuid, key: &str) -> Result<Option<Arc<Job>>, Failure> {
        if self.draining.is_cancelled() {
            return Err(Failure::new(Code::Busy, "后端正在重启，请稍后重试。"));
        }
        let owner = owner(key);
        let mut all = self.all.lock().unwrap();
        if let Some(job) = all.get(&id) {
            return if job.owner == owner { Ok(None) } else { Err(Failure::of(Code::NotFound)) };
        }
        // 至少要放得下一个最大的结果才受理，否则请求已经计费，回答却存不下。
        let full = self.stored.load(Relaxed) + self.limits.body > self.limits.disk;
        if full || self.store.broken(self.limits.sweep) {
            return Err(Failure::of(Code::StorageFull));
        }
        if all.len() >= self.limits.jobs || all.values().filter(|job| job.owner == owner).count() >= self.limits.per_owner {
            return Err(Failure::new(Code::Busy, "正在处理的请求太多，请稍后重试。"));
        }
        let job = Job::new(id, owner, Uuid::new_v4(), State::default());
        all.insert(id, job.clone());
        Ok(Some(job))
    }

    /// 名额满时先清掉密钥无效的任务。它们没有回答可丢，否则随便编几个密钥就能占满全站。
    async fn make_room(&self) {
        let rejected: Vec<_> = {
            let all = self.all.lock().unwrap();
            if all.len() < self.limits.jobs {
                return;
            }
            all.values().filter(|job| job.look(|s| s.ended.is_some() && matches!(s.status, 401 | 403))).cloned().collect()
        };
        for job in rejected {
            self.discard(&job).await;
        }
    }

    pub async fn submit(self: &Arc<Self>, submit: Submit) -> Result<(), Failure> {
        let Submit { id, path, key, headers, body } = submit;
        self.make_room().await;
        let job = match self.reserve(id, &key) {
            Ok(Some(job)) => job,
            Ok(None) => return Ok(()),
            Err(failure) => {
                // 先收完再回答。上传到一半就断开，浏览器只会看到网络错误，看不到原因。
                drain(body, self.limits.body * 2).await;
                return Err(failure);
            }
        };
        // 上传中途断开时，这个函数会被直接丢弃，占位随之删除。
        let place = Place { jobs: self, job: &job, kept: false };
        let (body, held) = self.receive(body).await?;
        if job.stop.is_cancelled() {
            return Err(Failure::of(Code::NotFound));
        }
        // 请求体已经收齐。从这里开始与浏览器的连接无关，页面关闭也要继续。
        place.keep();
        let (started, accepted) = tokio::sync::oneshot::channel();
        let jobs = self.clone();
        self.running.spawn(async move {
            let Some(log) = jobs.store.create(id, job.owner, job.salt).await else {
                jobs.forget(&job);
                let _ = started.send(Err(Failure::of(Code::StorageFull)));
                return;
            };
            job.change(|state| state.log = Some(log.clone()));
            if job.stop.is_cancelled() {
                jobs.store.remove(&log).await;
                return;
            }
            let _ = started.send(Ok(()));
            jobs.run(&job, &log, path, &key, headers, body, held).await;
        });
        accepted.await.unwrap_or_else(|_| Err(Failure::of(Code::NotFound)))
    }

    /// 收齐请求体。超出限制时继续读完但不保留。
    pub async fn receive(&self, body: Body) -> Result<(Bytes, Held), Failure> {
        let mut held = Held(self.uploading.clone(), 0);
        let mut out = Vec::new();
        let mut body = body.into_data_stream();
        loop {
            let part = timeout(self.limits.stall, body.next()).await;
            let part = part.map_err(|_| Failure::new(Code::BadRequest, "上传中断，请求没有发出。请检查网络后重试。"))?;
            let Some(part) = part else { return Ok((out.into(), held)) };
            let part = part.map_err(|_| Failure::of(Code::BadRequest))?;
            let fits = held.grow(part.len() as u64, self.limits.memory);
            if fits && held.1 <= self.limits.body {
                out.extend_from_slice(&part);
                continue;
            }
            let code = if fits { Code::TooLarge } else { Code::Busy };
            drop((out, held));
            drain(Body::from_stream(body), self.limits.body * 2).await;
            return Err(Failure::of(code));
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn run(&self, job: &Arc<Job>, log: &Arc<Log>, path: &'static str, key: &str, headers: HeaderMap, body: Bytes, held: Held) {
        let started = Instant::now();
        let outcome = tokio::select! {
            biased;
            outcome = self.collect(job, log, path, key, headers, body, held) => outcome,
            _ = job.stop.cancelled() => Err(None),
            _ = self.closing.cancelled() => Err(Some(Code::Restarted)),
            _ = log.lost.cancelled() => Err(Some(Code::StorageLost)),
            _ = sleep_until(started + self.limits.total) => Err(Some(Code::Timeout)),
        };
        let result = match outcome {
            Ok(()) => {
                let size = job.change(|state| {
                    state.ready = state.written;
                    state.ended = Some(now());
                    state.ready
                });
                self.store.end(log, size, None).await;
                "done"
            }
            Err(None) => "stopped",
            Err(Some(code)) => {
                let failure = Failure::of(code);
                let (note, size, status, kind) = job.change(|state| (state.cut(&failure), state.ready, state.status, state.kind.clone()));
                self.store.head(log, status, kind).await;
                self.store.end(log, size, Some(note)).await;
                code.name()
            }
        };
        let (status, bytes) = job.look(|state| (state.status, state.written));
        let id = &job.id.simple().to_string()[..8];
        tracing::info!(id, path, status, bytes, ms = started.elapsed().as_millis() as u64, result, "任务结束");
    }

    #[allow(clippy::too_many_arguments)]
    async fn collect(
        &self,
        job: &Arc<Job>,
        log: &Arc<Log>,
        path: &'static str,
        key: &str,
        headers: HeaderMap,
        body: Bytes,
        held: Held,
    ) -> Result<(), Option<Code>> {
        let response = timeout(self.limits.idle, self.upstream.send(Method::POST, path, headers, body)).await;
        let mut response = response.map_err(|_| Some(Code::Timeout))?.map_err(|error| {
            // 没连上就没有发出请求，可以确定不会计费。
            Some(if error.is_connect() { Code::Unreachable } else { Code::Interrupted })
        })?;
        drop(held);
        let kind = response.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("application/json").to_owned();
        let status = response.status().as_u16();
        let events = kind.to_lowercase().starts_with("text/event-stream");
        job.change(|state| (state.status, state.kind) = (status, kind.clone()));
        self.store.head(log, status, kind).await;

        let cipher = Cipher::new(key, job.salt, job.id);
        // 事件之间的空行可能跨包，留住上一包的最后 3 个字节。
        let mut seam = Vec::new();
        loop {
            let part = timeout(self.limits.idle, response.chunk()).await.map_err(|_| Some(Code::Timeout))?;
            let Some(mut part) = part.map_err(|_| Some(Code::Interrupted))? else { return Ok(()) };
            let total = job.look(|state| state.written) + part.len() as u64;
            if total > self.limits.body {
                return Err(Some(Code::ResultTooLarge));
            }
            if self.stored.load(Relaxed) + part.len() as u64 > self.limits.disk {
                return Err(Some(Code::StorageLost));
            }
            if events {
                let known = seam.len();
                seam.extend_from_slice(&part);
                let end = boundary(&seam).map_or(0, |end| end.saturating_sub(known));
                seam.drain(..seam.len().saturating_sub(3));
                if end > 0 {
                    self.keep(job, log, &cipher, part.split_to(end), true).await;
                }
            }
            self.keep(job, log, &cipher, part, false).await;
        }
    }

    async fn keep(&self, job: &Job, log: &Arc<Log>, cipher: &Cipher, data: Bytes, whole: bool) {
        let size = data.len() as u64;
        if size == 0 {
            return;
        }
        // 先进内存再通知读取者，不必等写盘。
        self.store.append(log, cipher, data, whole).await;
        job.change(|state| {
            // 已删除的任务不再计入占用。计数和标记在同一把锁里改，不会多减或漏减。
            if state.removed {
                return;
            }
            self.stored.fetch_add(size, Relaxed);
            state.written += size;
            if whole {
                state.ready = state.written;
            }
        });
    }

    /// 从第 `from` 字节起，一边收一边交给浏览器，最多 `wait` 这么久。
    pub async fn read(self: &Arc<Self>, id: Uuid, key: &str, from: u64) -> Result<Response, Failure> {
        let job = self.find(id, key).ok_or(Failure::of(Code::NotFound))?;
        let until = Instant::now() + self.limits.wait;
        let mut beat = job.beat.subscribe();
        let pending = || {
            let response = Response::builder().status(StatusCode::ACCEPTED).header("x-job-state", "pending");
            Ok(response.body(Body::empty()).expect("固定的响应头"))
        };
        let (total, status, kind) = loop {
            beat.borrow_and_update();
            let (removed, ready, ended, rest, status, kind) = job.look(|state| {
                let rest = state.after(from.max(state.ready)).map(|rest| rest.len() as u64);
                (state.removed, state.ready, state.ended.is_some(), rest, state.status, state.kind.clone())
            });
            if removed || ended && rest.is_none() {
                return Err(Failure::of(Code::NotFound));
            }
            if ended || ready > from {
                break (rest.filter(|_| ended).map(|rest| ready.saturating_sub(from) + rest), status, kind);
            }
            tokio::select! {
                _ = self.closing.cancelled() => return pending(),
                changed = timeout_at(until, beat.changed()) => if !matches!(changed, Ok(Ok(()))) { return pending() },
            }
        };
        let ended = total.is_some();
        let reader = Reader { jobs: self.clone(), cipher: Cipher::new(key, job.salt, job.id), job, beat, until, ended, at: from };
        let mut response = Response::builder().header("x-job-state", if ended { "done" } else { "partial" });
        // 写明长度，代理中途截断时浏览器会报错并接着取，不会把半份当成完整结果。
        if let Some(total) = total {
            response = response.header(header::CONTENT_LENGTH, total);
        }
        let response = response
            .header("x-job-status", status)
            .header("x-job-type", kind)
            .header(header::CONTENT_TYPE, "application/octet-stream")
            // Nginx 看到它就不会攒成一批再发。
            .header("x-accel-buffering", "no");
        Ok(response.body(Body::from_stream(stream::unfold(reader, Reader::next))).expect("上游的类型已经是合法文字"))
    }

    pub async fn remove(&self, id: Uuid, key: &str) -> Result<(), Failure> {
        let job = self.find(id, key).ok_or(Failure::of(Code::NotFound))?;
        if self.discard(&job).await { Ok(()) } else { Err(Failure::of(Code::StorageFull)) }
    }

    async fn discard(&self, job: &Arc<Job>) -> bool {
        job.stop.cancel();
        self.forget(job);
        let Some(log) = job.log() else { return true };
        let removed = self.store.remove(&log).await;
        if !removed {
            self.leftover.lock().unwrap().push(log);
        }
        removed
    }

    fn forget(&self, job: &Arc<Job>) {
        let mut all = self.all.lock().unwrap();
        if all.get(&job.id).is_some_and(|known| Arc::ptr_eq(known, job)) {
            all.remove(&job.id);
            job.change(|state| {
                state.removed = true;
                self.stored.fetch_sub(state.written, Relaxed);
            });
        }
    }

    /// 定时删除过期任务，并重试上次没删掉的。
    pub async fn sweep(&self) {
        loop {
            let limit = now() - self.limits.keep.as_millis() as i64;
            let old: Vec<_> = self.all.lock().unwrap().values().filter(|job| job.look(|s| s.ended.is_some_and(|at| at <= limit))).cloned().collect();
            for job in old {
                self.discard(&job).await;
            }
            let left = std::mem::take(&mut *self.leftover.lock().unwrap());
            for log in left {
                if !self.store.remove(&log).await {
                    self.leftover.lock().unwrap().push(log);
                }
            }
            tokio::time::sleep(self.limits.sweep).await;
        }
    }

    /// 停止接收新任务，等在途的收完，到时限后保留已收到的部分。
    pub async fn stop(&self) {
        self.draining.cancel();
        self.running.close();
        let _ = timeout(self.limits.drain, self.running.wait()).await;
        self.closing.cancel();
        self.running.wait().await;
    }

    pub async fn healthy(&self) -> bool {
        self.store.healthy().await
    }

    pub async fn close(&self) {
        self.store.close().await;
    }

    /// 任务数、上传占用的内存和暂存的字节数。
    pub fn usage(&self) -> (usize, u64, u64) {
        (self.all.lock().unwrap().len(), self.uploading.load(Relaxed), self.stored.load(Relaxed))
    }
}

impl State {
    /// 正文之后还要交给浏览器的说明。返回空表示这个位置不存在。
    fn after(&self, at: u64) -> Option<Bytes> {
        let past = at.saturating_sub(self.ready) as usize;
        match &self.note {
            Some(note) if past <= note.len() && (past == 0 || past == note.len() || !note.starts_with(b"data:")) => Some(note.slice(past..)),
            // 后端崩溃时最后几十毫秒没有写盘，浏览器收到的比这里多。先结束它手里的半个事件，再给出完整的说明。
            Some(note) if note.starts_with(b"data:") => Some([b"\n\n", note.as_ref()].concat().into()),
            None if past == 0 => Some(Bytes::new()),
            _ => None,
        }
    }

    /// 按失败结束，返回要保存的说明。已经交出一部分时状态码不能再改，在末尾补一条错误事件。
    fn cut(&mut self, failure: &Failure) -> String {
        let error = failure.json().to_string();
        let note = if self.ready > 0 {
            format!("data: {error}\n\n")
        } else {
            self.status = failure.code.status().as_u16();
            self.kind = "application/json".into();
            error
        };
        self.note = Some(note.clone().into());
        self.ended = Some(now());
        note
    }
}

/// 提交过程中的占位。没有走到 `keep` 就离开时，把编号让出来。
struct Place<'a> {
    jobs: &'a Jobs,
    job: &'a Arc<Job>,
    kept: bool,
}
impl Place<'_> {
    fn keep(mut self) {
        self.kept = true;
    }
}
impl Drop for Place<'_> {
    fn drop(&mut self) {
        if !self.kept {
            self.jobs.forget(self.job);
        }
    }
}

struct Reader {
    jobs: Arc<Jobs>,
    job: Arc<Job>,
    cipher: Cipher,
    beat: watch::Receiver<()>,
    until: Instant,
    /// 开始读取时已经结束，响应头写的是 done，所以要把末尾的说明一起交出去。
    ended: bool,
    at: u64,
}

impl Reader {
    async fn next(mut self) -> Option<(std::io::Result<Bytes>, Self)> {
        loop {
            self.beat.borrow_and_update();
            let at = self.at;
            let (log, ready, over, removed, rest) =
                self.job.look(|state| (state.log.clone(), state.ready, state.ended.is_some(), state.removed, state.after(at)));
            if removed {
                return Some((Err(std::io::ErrorKind::NotFound.into()), self));
            }
            if self.at < ready {
                let log = log?;
                let parts = self.jobs.store.read(&log, &self.cipher, self.at, ready).await;
                let Some(parts) = parts.filter(|parts| !parts.is_empty()) else {
                    return Some((Err(std::io::ErrorKind::InvalidData.into()), self));
                };
                let data = if parts.len() == 1 { parts[0].clone() } else { parts.concat().into() };
                self.at += data.len() as u64;
                return Some((Ok(data), self));
            }
            if self.ended {
                self.ended = false;
                return rest.filter(|rest| !rest.is_empty()).map(|rest| (Ok(rest), self));
            }
            if over || Instant::now() >= self.until {
                return None;
            }
            tokio::select! {
                _ = self.jobs.closing.cancelled() => return None,
                changed = timeout_at(self.until, self.beat.changed()) => if !matches!(changed, Ok(Ok(()))) { return None },
            }
        }
    }
}

/// 最后一个完整事件的结束位置。
fn boundary(data: &[u8]) -> Option<usize> {
    let last = |mark: &[u8]| data.windows(mark.len()).rposition(|part| part == mark).map(|at| at + mark.len());
    last(b"\n\n").max(last(b"\r\n\r\n"))
}

/// 读完并丢弃，最多 `limit` 字节。
async fn drain(body: Body, limit: u64) {
    let mut body = body.into_data_stream();
    let mut size = 0;
    while let Ok(Some(Ok(part))) = timeout(Duration::from_secs(30), body.next()).await {
        size += part.len() as u64;
        if size > limit {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{boundary, total_memory};

    #[test]
    fn 从系统信息读出整机内存() {
        assert_eq!(total_memory("MemTotal:        1015064 kB\nMemFree:  1 kB\n"), Some(1_015_064 * 1024));
        assert_eq!(total_memory("MemFree:  1 kB"), None);
    }

    #[test]
    fn 事件以空行结束_两种换行都认() {
        for (text, end) in [("data: 1\n\ndata: 2", Some(9)), ("a\r\n\r\nb", Some(5)), ("a\n\nb\r\n\r\nc", Some(8)), ("a\n", None), ("", None)] {
            assert_eq!(boundary(text.as_bytes()), end, "{text:?}");
        }
    }
}
