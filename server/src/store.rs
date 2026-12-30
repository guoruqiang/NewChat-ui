//! 回答的短期存储。全部写入由一个后台任务执行，50 毫秒内的合并为一次提交。
//! 内容逐块加密，密钥由用户的 API 密钥推导，不写入数据库。
use aes_gcm::{Aes256Gcm, KeyInit, aead::Aead};
use axum::body::Bytes;
use sha2::Sha256;
use sqlx::{ConnectOptions, Connection, Row, SqliteConnection, SqlitePool, sqlite::*};
use std::{
    collections::VecDeque,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    sync::{mpsc, oneshot, watch},
    time::{Instant, timeout_at},
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const PIECE: usize = 256 * 1024;
const WINDOW: Duration = Duration::from_millis(50);
const TAG: i64 = 16;

pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as i64
}

/// 一个任务的加密钥匙。只在有请求时由 API 密钥算出。
#[derive(Clone)]
pub struct Cipher(Aes256Gcm);

impl Cipher {
    pub fn new(key: &str, salt: Uuid, id: Uuid) -> Self {
        let mut out = [0u8; 32];
        let kdf = hkdf::Hkdf::<Sha256>::new(Some(salt.as_bytes()), key.as_bytes());
        kdf.expand(id.as_bytes(), &mut out).expect("32 字节是合法长度");
        Cipher(Aes256Gcm::new(&out.into()))
    }
    // 起始位置在任务内不重复，每个任务的钥匙又不同，可以直接用作随机数。
    fn nonce(start: u64) -> [u8; 12] {
        let mut out = [0u8; 12];
        out[4..].copy_from_slice(&start.to_be_bytes());
        out
    }
    fn seal(&self, start: u64, data: &[u8]) -> Vec<u8> {
        self.0.encrypt(&Self::nonce(start).into(), data).expect("单块长度远小于上限")
    }
    fn open(&self, start: u64, data: &[u8]) -> Option<Bytes> {
        self.0.decrypt(&Self::nonce(start).into(), data).ok().map(Bytes::from)
    }
}

/// 一个任务的内容。已提交的在 SQLite，还没提交的在 `tail`，两者首尾相接。
pub struct Log {
    row: i64,
    inner: Mutex<Inner>,
    /// 这个任务有内容没能写入，不能再继续接收。
    pub lost: CancellationToken,
}
#[derive(Default)]
struct Inner {
    stored: u64,
    written: u64,
    tail: VecDeque<(u64, Bytes)>,
    gone: bool,
}

enum Op {
    Open { id: Uuid, owner: [u8; 32], salt: Uuid, reply: oneshot::Sender<i64> },
    Head { log: Arc<Log>, status: u16, kind: String },
    Append { log: Arc<Log>, start: u64, size: usize, whole: bool, data: Vec<u8> },
    End { log: Arc<Log>, size: u64, note: Option<String> },
    Remove { log: Arc<Log>, reply: oneshot::Sender<()> },
    Close(oneshot::Sender<()>),
}

/// 启动时从数据库读回的任务。
pub struct Saved {
    pub id: Uuid,
    pub owner: [u8; 32],
    pub salt: Uuid,
    pub status: Option<u16>,
    pub kind: Option<String>,
    pub note: Option<String>,
    pub size: u64,
    pub written: u64,
    pub ended: Option<i64>,
    pub log: Arc<Log>,
}

pub struct Store {
    ops: mpsc::Sender<Op>,
    reads: SqlitePool,
    /// 最近一次写入失败的时间。
    failed: watch::Receiver<Option<Instant>>,
}

impl Store {
    pub async fn open(folder: &Path) -> sqlx::Result<Self> {
        let options = SqliteConnectOptions::new()
            .filename(folder.join("newchat.db"))
            .create_if_missing(true)
            .auto_vacuum(SqliteAutoVacuum::Incremental)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .foreign_keys(true)
            .disable_statement_logging();
        let mut db = options.connect().await?;
        sqlx::migrate!().run(&mut db).await?;
        let reads = SqlitePoolOptions::new().max_connections(4).connect_with(options.clone()).await?;
        // 队列有上限，写盘跟不上时让接收上游的一方等待，内存不会无限增长。
        let (ops, queue) = mpsc::channel(256);
        let (failed, watching) = watch::channel(None);
        tokio::spawn(Writer { options, db, queue, failed }.run());
        Ok(Store { ops, reads, failed: watching })
    }

    /// 数据目录不可写时改用系统临时目录。重建容器后不能取回，其他功能不变。
    pub async fn open_or_temporary(folder: &Path) -> sqlx::Result<(Self, PathBuf)> {
        let _ = std::fs::create_dir_all(folder);
        match Self::open(folder).await {
            Ok(store) => Ok((store, folder.to_owned())),
            Err(_) => {
                let folder = std::env::temp_dir().join("newchat");
                let _ = std::fs::create_dir_all(&folder);
                Ok((Self::open(&folder).await?, folder))
            }
        }
    }

    pub fn broken(&self, within: Duration) -> bool {
        self.failed.borrow().is_some_and(|at| at.elapsed() < within)
    }

    pub async fn healthy(&self) -> bool {
        sqlx::query("SELECT 1 FROM jobs LIMIT 1").fetch_optional(&self.reads).await.is_ok()
    }

    pub async fn saved(&self) -> sqlx::Result<Vec<Saved>> {
        let rows = sqlx::query(
            "SELECT jobs.*, coalesce((SELECT max(start + length(data) - ?1) FROM chunks WHERE job = jobs.id), 0) AS written,
               coalesce((SELECT max(start + length(data) - ?1) FROM chunks WHERE job = jobs.id AND whole = 1), 0) AS complete FROM jobs",
        );
        let rows = rows.bind(TAG).fetch_all(&self.reads).await?;
        let decode = |name: &str| sqlx::Error::ColumnNotFound(name.into());
        rows.iter()
            .map(|row| {
                let written = row.try_get::<i64, _>("written")? as u64;
                // 磁盘写满时，结尾可能没有写进来。
                let size = (row.try_get::<Option<i64>, _>("size")?.unwrap_or(row.try_get("complete")?) as u64).min(written);
                Ok(Saved {
                    id: Uuid::from_slice(row.try_get("uuid")?).map_err(|_| decode("uuid"))?,
                    owner: row.try_get::<&[u8], _>("owner")?.try_into().map_err(|_| decode("owner"))?,
                    salt: Uuid::from_slice(row.try_get("salt")?).map_err(|_| decode("salt"))?,
                    status: row.try_get("status")?,
                    kind: row.try_get("type")?,
                    note: row.try_get("note")?,
                    ended: row.try_get("ended")?,
                    size,
                    written,
                    log: Arc::new(Log {
                        row: row.try_get("id")?,
                        inner: Mutex::new(Inner { stored: written, written, ..Default::default() }),
                        lost: CancellationToken::new(),
                    }),
                })
            })
            .collect()
    }

    /// 登记一个任务，写入磁盘后才返回。
    pub async fn create(&self, id: Uuid, owner: [u8; 32], salt: Uuid) -> Option<Arc<Log>> {
        let (reply, row) = oneshot::channel();
        self.ops.send(Op::Open { id, owner, salt, reply }).await.ok()?;
        let row = row.await.ok()?;
        Some(Arc::new(Log { row, inner: Mutex::default(), lost: CancellationToken::new() }))
    }

    pub async fn head(&self, log: &Arc<Log>, status: u16, kind: String) {
        let _ = self.ops.send(Op::Head { log: log.clone(), status, kind }).await;
    }

    /// `whole` 表示到这段末尾为止都是完整的事件。
    pub async fn append(&self, log: &Arc<Log>, cipher: &Cipher, mut data: Bytes, whole: bool) {
        while !data.is_empty() {
            let part = data.split_to(data.len().min(PIECE));
            let whole = whole && data.is_empty();
            let size = part.len();
            let start = {
                let mut inner = log.inner.lock().unwrap();
                let start = inner.written;
                inner.written += size as u64;
                inner.tail.push_back((start, part.clone()));
                start
            };
            let data = cipher.seal(start, &part);
            let _ = self.ops.send(Op::Append { log: log.clone(), start, size, whole, data }).await;
        }
    }

    pub async fn end(&self, log: &Arc<Log>, size: u64, note: Option<String>) {
        let _ = self.ops.send(Op::End { log: log.clone(), size, note }).await;
    }

    pub async fn remove(&self, log: &Arc<Log>) -> bool {
        {
            let mut inner = log.inner.lock().unwrap();
            inner.gone = true;
            inner.tail.clear();
        }
        let (reply, done) = oneshot::channel();
        self.ops.send(Op::Remove { log: log.clone(), reply }).await.is_ok() && done.await.is_ok()
    }

    /// 读出 `from` 到 `to` 之间的一段，不一定读完。读不出来说明密钥不符或文件损坏。
    pub async fn read(&self, log: &Log, cipher: &Cipher, from: u64, to: u64) -> Option<Vec<Bytes>> {
        let clip = |start: u64, part: Bytes| {
            let left = from.saturating_sub(start).min(part.len() as u64) as usize;
            let right = to.saturating_sub(start).min(part.len() as u64) as usize;
            part.slice(left..right.max(left))
        };
        let stored = {
            let inner = log.inner.lock().unwrap();
            if from >= inner.stored {
                return Some(inner.tail.iter().map(|(start, part)| clip(*start, part.clone())).filter(|part| !part.is_empty()).collect());
            }
            inner.stored
        };
        let rows = sqlx::query(
            "SELECT start, data FROM chunks WHERE job = ?1 AND start < ?3
               AND start >= (SELECT max(start) FROM chunks WHERE job = ?1 AND start <= ?2) ORDER BY start LIMIT 16",
        );
        let rows = rows.bind(log.row).bind(from as i64).bind(to.min(stored) as i64).fetch_all(&self.reads).await.ok()?;
        rows.iter()
            .map(|row| {
                let start = row.try_get::<i64, _>(0).ok()? as u64;
                Some(clip(start, cipher.open(start, row.try_get(1).ok()?)?))
            })
            .collect()
    }

    /// 写完队列里剩下的内容再关闭。
    pub async fn close(&self) {
        let (reply, done) = oneshot::channel();
        if self.ops.send(Op::Close(reply)).await.is_ok() {
            let _ = done.await;
        }
        self.reads.close().await;
    }
}

struct Writer {
    options: SqliteConnectOptions,
    db: SqliteConnection,
    queue: mpsc::Receiver<Op>,
    failed: watch::Sender<Option<Instant>>,
}

#[derive(Default)]
struct Batch {
    opened: Vec<(oneshot::Sender<i64>, i64)>,
    stored: Vec<(Arc<Log>, u64)>,
    done: Vec<oneshot::Sender<()>>,
    close: Option<oneshot::Sender<()>>,
}

impl Writer {
    async fn run(mut self) {
        while let Some(first) = self.queue.recv().await {
            let mut batch = Batch::default();
            if let Err(error) = self.commit(first, &mut batch).await {
                tracing::error!(error = %error, "写入数据库失败");
                self.failed.send_replace(Some(Instant::now()));
                for (log, _) in batch.stored.drain(..) {
                    log.lost.cancel();
                }
                // 失败的事务可能留在连接上，换一个新连接最稳妥。没有回答的请求随发送端一起作废。
                if let Ok(db) = self.options.connect().await {
                    let _ = std::mem::replace(&mut self.db, db).close_hard().await;
                }
                if let Some(reply) = batch.close {
                    let _ = reply.send(());
                    return;
                }
                continue;
            }
            for (log, end) in batch.stored {
                let mut inner = log.inner.lock().unwrap();
                // 前面有内容没写进去时，后面的只留在内存，避免中间缺一段。
                if log.lost.is_cancelled() {
                    continue;
                }
                inner.stored = end;
                while inner.tail.front().is_some_and(|(start, part)| start + part.len() as u64 <= end) {
                    inner.tail.pop_front();
                }
            }
            for (reply, row) in batch.opened {
                let _ = reply.send(row);
            }
            for reply in batch.done {
                let _ = reply.send(());
            }
            if let Some(reply) = batch.close {
                let _ = self.db.close().await;
                let _ = reply.send(());
                return;
            }
        }
    }

    async fn commit(&mut self, first: Op, batch: &mut Batch) -> sqlx::Result<()> {
        let mut tx = self.db.begin().await?;
        let until = Instant::now() + WINDOW;
        let mut next = Some(first);
        let mut count = 0;
        while let Some(op) = next {
            // 登记和删除要尽快回答浏览器，不等满时间窗。
            let urgent = matches!(op, Op::Open { .. } | Op::Remove { .. } | Op::Close(_));
            apply(&mut tx, op, batch).await?;
            count += 1;
            next = if batch.close.is_some() || count >= 1024 {
                None
            } else if urgent || !batch.opened.is_empty() || !batch.done.is_empty() {
                self.queue.try_recv().ok()
            } else {
                timeout_at(until, self.queue.recv()).await.ok().flatten()
            };
        }
        tx.commit().await
    }
}

async fn apply(db: &mut SqliteConnection, op: Op, batch: &mut Batch) -> sqlx::Result<()> {
    let gone = |log: &Log| log.inner.lock().unwrap().gone;
    match op {
        Op::Open { id, owner, salt, reply } => {
            let query = sqlx::query("INSERT INTO jobs(uuid, owner, salt, created) VALUES(?, ?, ?, ?)");
            let query = query.bind(id.as_bytes().as_slice()).bind(owner.as_slice()).bind(salt.as_bytes().as_slice());
            batch.opened.push((reply, query.bind(now()).execute(db).await?.last_insert_rowid()));
        }
        Op::Head { log, status, kind } if !gone(&log) => {
            sqlx::query("UPDATE jobs SET status = ?, type = ? WHERE id = ?").bind(status).bind(kind).bind(log.row).execute(db).await?;
        }
        // 前面缺了一段，后面的就不再写，免得接在一起变成错位的内容。
        Op::Append { log, start, size, whole, data } if !gone(&log) && !log.lost.is_cancelled() => {
            batch.stored.push((log.clone(), start + size as u64));
            let query = sqlx::query("INSERT INTO chunks(job, start, whole, data) VALUES(?, ?, ?, ?)");
            query.bind(log.row).bind(start as i64).bind(whole).bind(data).execute(db).await?;
        }
        Op::End { log, size, note } if !gone(&log) => {
            let query = sqlx::query("UPDATE jobs SET ended = ?, size = ?, note = ? WHERE id = ?");
            query.bind(now()).bind(size as i64).bind(note).bind(log.row).execute(db).await?;
        }
        Op::Remove { log, reply } => {
            sqlx::query("DELETE FROM jobs WHERE id = ?").bind(log.row).execute(&mut *db).await?;
            // 把空出来的页还给磁盘。每次最多 4 MB，不会占住写入。
            sqlx::query("PRAGMA incremental_vacuum(1024)").fetch_all(db).await?;
            batch.done.push(reply);
        }
        Op::Close(reply) => batch.close = Some(reply),
        _ => {}
    }
    Ok(())
}
