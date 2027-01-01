-- 个人试卷复盘库：初始表结构
-- 题目与复盘正文使用 Markdown 存储，前端渲染时做 XSS 清洗。

CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  subject TEXT NOT NULL,
  paper_type TEXT NOT NULL,
  date TEXT NOT NULL,
  score REAL,
  full_score REAL,
  duration_min INTEGER,
  summary TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  content_md TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_reviews_date ON reviews (date DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_reviews_subject ON reviews (subject);
CREATE INDEX IF NOT EXISTS idx_reviews_type ON reviews (paper_type);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at);
