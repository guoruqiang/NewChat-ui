-- 回答的短期暂存。只存密文和收发位置，不存提问、密钥和会话信息。
CREATE TABLE jobs(
  id INTEGER PRIMARY KEY AUTOINCREMENT, -- 不重复使用，晚到的删除不会误删别的任务
  uuid BLOB NOT NULL UNIQUE,
  owner BLOB NOT NULL,       -- API 密钥的 SHA-256，只用来核对
  salt BLOB NOT NULL,
  status INTEGER,            -- 上游的状态码和类型
  type TEXT,
  size INTEGER,              -- 可以交给浏览器的字节数，结束时写入
  note TEXT,                 -- 末尾的错误说明
  created INTEGER NOT NULL,
  ended INTEGER
) STRICT;

CREATE TABLE chunks(
  job INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  start INTEGER NOT NULL,
  whole INTEGER NOT NULL,    -- 到这一块为止都是完整的事件
  data BLOB NOT NULL,
  PRIMARY KEY(job, start)
) STRICT;
