import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import { config } from './config.js';

export const db = new Database(config.dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS courses (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  emoji TEXT,
  color TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  folder TEXT,
  uid INTEGER,
  uidvalidity TEXT,
  message_id TEXT UNIQUE,
  from_name TEXT,
  from_addr TEXT,
  to_addr TEXT,
  subject TEXT,
  date TEXT,
  text TEXT,
  html TEXT,
  spam_score REAL DEFAULT 0,
  spam_reasons TEXT,
  verdict TEXT DEFAULT 'other',
  verdict_source TEXT DEFAULT 'rules',
  verdict_reason TEXT,
  kind TEXT,
  course_id INTEGER REFERENCES courses(id) ON DELETE SET NULL,
  title TEXT,
  summary TEXT,
  key_points TEXT,
  tags TEXT,
  ai_status TEXT DEFAULT 'pending',
  ai_error TEXT,
  read_at TEXT,
  starred INTEGER DEFAULT 0,
  progress REAL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_messages_date ON messages(date DESC);
CREATE INDEX IF NOT EXISTS idx_messages_verdict ON messages(verdict);
CREATE INDEX IF NOT EXISTS idx_messages_course ON messages(course_id);
CREATE INDEX IF NOT EXISTS idx_messages_ai ON messages(ai_status);

CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  filename TEXT,
  content_type TEXT,
  size INTEGER,
  path TEXT,
  content_id TEXT,
  inline INTEGER DEFAULT 0,
  text TEXT,
  text_status TEXT,
  pages INTEGER
);
CREATE INDEX IF NOT EXISTS idx_attachments_msg ON attachments(message_id);

CREATE TABLE IF NOT EXISTS links (
  id INTEGER PRIMARY KEY,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  kind TEXT,
  label TEXT,
  UNIQUE(message_id, url)
);

CREATE TABLE IF NOT EXISTS deadlines (
  id INTEGER PRIMARY KEY,
  message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
  course_id INTEGER REFERENCES courses(id) ON DELETE SET NULL,
  due_date TEXT NOT NULL,
  due_time TEXT,
  title TEXT NOT NULL,
  done INTEGER DEFAULT 0,
  source TEXT DEFAULT 'ai'
);
CREATE INDEX IF NOT EXISTS idx_deadlines_date ON deadlines(due_date);

CREATE TABLE IF NOT EXISTS quizzes (
  id INTEGER PRIMARY KEY,
  message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
  course_id INTEGER REFERENCES courses(id) ON DELETE CASCADE,
  title TEXT,
  questions TEXT,
  flashcards TEXT,
  note TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS quiz_attempts (
  id INTEGER PRIMARY KEY,
  quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  score INTEGER,
  total INTEGER,
  answers TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS flashcard_reviews (
  quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  card_index INTEGER NOT NULL,
  box INTEGER DEFAULT 0,
  due_at TEXT,
  reviewed_at TEXT,
  PRIMARY KEY (quiz_id, card_index)
);

CREATE TABLE IF NOT EXISTS sync_log (
  id INTEGER PRIMARY KEY,
  started_at TEXT DEFAULT (datetime('now')),
  finished_at TEXT,
  new_count INTEGER DEFAULT 0,
  error TEXT
);

CREATE TABLE IF NOT EXISTS ai_log (
  id INTEGER PRIMARY KEY,
  kind TEXT,
  model TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5(
  subject, body, tokenize = 'unicode61 remove_diacritics 2'
);
`);

// Nowsze tabele i kolumny (dopisywane także do istniejących baz).
db.exec(`
CREATE TABLE IF NOT EXISTS senders (
  addr TEXT PRIMARY KEY,
  name TEXT,
  trust TEXT NOT NULL DEFAULT 'study',
  source TEXT DEFAULT 'auto',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS artifact_status (
  key TEXT PRIMARY KEY,
  done_at TEXT,
  opened_at TEXT
);
CREATE TABLE IF NOT EXISTS chats (
  id INTEGER PRIMARY KEY,
  title TEXT,
  mode TEXT DEFAULT 'ask',
  course_id INTEGER REFERENCES courses(id) ON DELETE SET NULL,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY,
  chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  sources TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_chat_messages ON chat_messages(chat_id, id);
`);

function addColumn(table, column, type) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}
// quiz_flag: NULL = rozpoznaj automatycznie, 1 = to quiz, 0 = to nie quiz (decyzja użytkowniczki)
addColumn('messages', 'quiz_flag', 'INTEGER');

// ---------- Nadawcy ----------
// "study": wykładowca / uczelnia (rozpoznany przez AI albo wskazany ręcznie),
// "ignore": nadawca niezwiązany ze studiami — bez analizy AI.
export function senderTrust(addr) {
  if (!addr) return null;
  return db.prepare('SELECT trust FROM senders WHERE addr = ?').get(String(addr).toLowerCase())?.trust ?? null;
}

export function setSender(addr, { name = null, trust = 'study', source = 'user' } = {}) {
  const a = String(addr || '').trim().toLowerCase();
  if (!a.includes('@')) return;
  if (source === 'auto') {
    // Automat nigdy nie nadpisuje decyzji użytkowniczki.
    db.prepare('INSERT INTO senders(addr, name, trust, source) VALUES (?, ?, ?, ?) ON CONFLICT(addr) DO NOTHING').run(a, name, trust, source);
  } else {
    db.prepare(
      `INSERT INTO senders(addr, name, trust, source) VALUES (?, ?, ?, 'user')
       ON CONFLICT(addr) DO UPDATE SET trust = excluded.trust, source = 'user', name = COALESCE(excluded.name, senders.name)`,
    ).run(a, name, trust);
  }
}

export function removeSender(addr) {
  db.prepare('DELETE FROM senders WHERE addr = ?').run(String(addr || '').toLowerCase());
}

export function getSetting(key, def = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : def;
}

export function setSetting(key, value) {
  db.prepare(
    'INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, value == null ? null : String(value));
}

// Sekret do podpisywania ciasteczek: z env albo wygenerowany raz i zapisany w bazie.
export function sessionSecret() {
  if (config.sessionSecret) return config.sessionSecret;
  let s = getSetting('session_secret');
  if (!s) {
    s = crypto.randomBytes(32).toString('hex');
    setSetting('session_secret', s);
  }
  return s;
}

// Normalizacja do wyszukiwania: małe litery, bez polskich znaków (także "ł").
export function fold(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
}

export function reindexMessage(id) {
  const m = db.prepare('SELECT id, subject, title, summary, text FROM messages WHERE id = ?').get(id);
  if (!m) return;
  const att = db
    .prepare('SELECT filename, text FROM attachments WHERE message_id = ?')
    .all(id)
    .map((a) => `${a.filename || ''}\n${(a.text || '').slice(0, 200000)}`)
    .join('\n');
  db.prepare('DELETE FROM search_index WHERE rowid = ?').run(id);
  db.prepare('INSERT INTO search_index(rowid, subject, body) VALUES (?, ?, ?)').run(
    id,
    fold(`${m.subject || ''} ${m.title || ''}`),
    fold(`${m.summary || ''}\n${m.text || ''}\n${att}`),
  );
}

// Zamienia zapytanie użytkownika na bezpieczne zapytanie FTS5 (prefiksowe, AND).
export function ftsQuery(q) {
  const terms = fold(q)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2)
    .slice(0, 8);
  if (!terms.length) return null;
  return terms.map((t) => `"${t}"*`).join(' ');
}

const COURSE_COLORS = [
  '#2f6f5e', '#3b5bdb', '#c2410c', '#9c36b5', '#0b7285',
  '#b8860b', '#c92a2a', '#5f3dc4', '#2b8a3e', '#a61e4d',
];
const COURSE_EMOJI = ['📘', '📗', '📙', '📕', '📓', '🧪', '🧮', '🧠', '🗺️', '⚖️', '💡', '🎓'];

export function findOrCreateCourse(name) {
  const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!clean) return null;
  const existing = db.prepare('SELECT id, name FROM courses').all();
  const key = fold(clean).replace(/[^a-z0-9]/g, '');
  const hit = existing.find((c) => fold(c.name).replace(/[^a-z0-9]/g, '') === key);
  if (hit) return hit.id;
  const n = existing.length;
  const info = db
    .prepare('INSERT INTO courses(name, color, emoji) VALUES (?, ?, ?)')
    .run(clean, COURSE_COLORS[n % COURSE_COLORS.length], COURSE_EMOJI[n % COURSE_EMOJI.length]);
  return Number(info.lastInsertRowid);
}

export function logAiUsage(kind, model, usage) {
  if (!usage) return;
  db.prepare('INSERT INTO ai_log(kind, model, input_tokens, output_tokens) VALUES (?, ?, ?, ?)').run(
    kind,
    model,
    (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0),
    usage.output_tokens || 0,
  );
}

export const parseJson = (s, def) => {
  if (!s) return def;
  try {
    return JSON.parse(s);
  } catch {
    return def;
  }
};
