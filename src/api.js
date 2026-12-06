import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { config, aiConfigured, mailConfigured, mailMissing } from './config.js';
import { db, findOrCreateCourse, ftsQuery, getSetting, parseJson, reindexMessage, removeSender, senderTrust, setSender, setSetting } from './db.js';
import { loginHandler, logoutHandler, passwordRequired, requireAuth } from './auth.js';
import { syncNow, syncStatus } from './mail/sync.js';
import { teacherMatch, teacherNames } from './mail/spam.js';
import { ingestManual, ingestRawEmail } from './mail/ingest.js';
import { docxToHtml, extractAttachmentText, fileType } from './extract.js';
import { askAboutMaterial, generateQuiz, AiError } from './ai.js';
import { kickProcessor, queueStatus } from './processor.js';
import { externalQuizzes, newExternalQuizCount, setArtifactStatus } from './external-quizzes.js';
import { MODES, runTutorTurn } from './tutor.js';

export const api = express.Router();

const VERDICTS = ['study', 'other', 'newsletter', 'spam'];
const LEITNER_DAYS = [0, 1, 3, 7, 16, 35];

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const idParam = (req) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) throw Object.assign(new Error('Nieprawidłowy identyfikator.'), { status: 400 });
  return id;
};
const todayStr = () => new Date().toISOString().slice(0, 10);

// Ochrona przed CSRF: zmiany tylko z nagłówkiem JSON (formularz z obcej strony go nie wyśle).
api.use((req, res, next) => {
  if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) && !req.is('application/json')) {
    return res.status(415).json({ error: 'Oczekiwano JSON.' });
  }
  next();
});

api.get('/health', (req, res) => res.json({ ok: true }));
api.post('/login', express.json({ limit: '10kb' }), loginHandler);
api.post('/logout', logoutHandler);

api.use(requireAuth);
api.use(express.json({ limit: '60mb' }));

// ---------- Pomocnicze ----------

const LIST_SELECT = `
  SELECT m.id, m.title, m.subject, m.from_name, m.from_addr, m.date, m.summary, m.kind, m.verdict,
         m.verdict_reason, m.verdict_source, m.read_at, m.starred, m.progress, m.ai_status, m.tags,
         c.id AS course_id, c.name AS course_name, c.color AS course_color, c.emoji AS course_emoji,
         (SELECT COUNT(*) FROM attachments a WHERE a.message_id = m.id AND a.inline = 0) AS attachment_count,
         (SELECT COUNT(*) FROM links l WHERE l.message_id = m.id) AS link_count,
         (SELECT COUNT(*) FROM quizzes q WHERE q.message_id = m.id) AS quiz_count
  FROM messages m LEFT JOIN courses c ON c.id = m.course_id`;

function listRow(r) {
  return {
    ...r,
    starred: Boolean(r.starred),
    tags: parseJson(r.tags, []),
    course: r.course_id ? { id: r.course_id, name: r.course_name, color: r.course_color, emoji: r.course_emoji } : null,
  };
}

function loadMaterial(id) {
  const message = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  if (!message) return null;
  const attachments = db.prepare('SELECT * FROM attachments WHERE message_id = ? ORDER BY id').all(id);
  return { message, attachments };
}

function quizSummary(q) {
  const stats = db
    .prepare('SELECT COUNT(*) AS n, MAX(CAST(score AS REAL) / total) AS best, MAX(created_at) AS last FROM quiz_attempts WHERE quiz_id = ? AND total > 0')
    .get(q.id);
  return {
    id: q.id,
    title: q.title,
    created_at: q.created_at,
    message_id: q.message_id,
    course_id: q.course_id,
    question_count: parseJson(q.questions, []).length,
    flashcard_count: parseJson(q.flashcards, []).length,
    attempts: stats.n,
    best: stats.best,
    last_attempt: stats.last,
  };
}

function storeQuiz({ messageId = null, courseId = null, quiz }) {
  const r = db
    .prepare('INSERT INTO quizzes (message_id, course_id, title, questions, flashcards, note) VALUES (?, ?, ?, ?, ?, ?)')
    .run(messageId, courseId, quiz.title, JSON.stringify(quiz.questions), JSON.stringify(quiz.flashcards), quiz.note || null);
  return Number(r.lastInsertRowid);
}

function requireAi(res) {
  if (!aiConfigured()) {
    res.status(503).json({ error: 'Funkcje AI są wyłączone — dodaj ANTHROPIC_API_KEY w ustawieniach Railway.' });
    return false;
  }
  return true;
}

// ---------- Ogólne ----------

api.get('/me', (req, res) => {
  res.json({
    name: config.studentName,
    aiEnabled: aiConfigured(),
    mailConfigured: mailConfigured(),
    mailMissing: mailMissing(),
    passwordRequired: passwordRequired(),
    storageEphemeral: config.storageEphemeral,
  });
});

api.get('/status', (req, res) => res.json({ sync: syncStatus(), queue: queueStatus() }));

api.post('/sync', (req, res) => {
  if (!mailConfigured()) return res.status(400).json({ error: 'Skrzynka nie jest skonfigurowana (IMAP_HOST, IMAP_USER, IMAP_PASSWORD).' });
  syncNow().then(() => kickProcessor());
  res.json({ started: true });
});

api.get('/dashboard', (req, res) => {
  const today = todayStr();
  const counts = db
    .prepare(
      `SELECT
         SUM(verdict = 'study') AS study,
         SUM(verdict = 'study' AND read_at IS NULL) AS unread,
         SUM(verdict IN ('spam','newsletter')) AS filtered,
         SUM(verdict = 'other') AS other
       FROM messages`,
    )
    .get();
  const recent = db.prepare(`${LIST_SELECT} WHERE m.verdict = 'study' ORDER BY m.date DESC LIMIT 6`).all().map(listRow);
  const continueReading = db
    .prepare(`${LIST_SELECT} WHERE m.verdict = 'study' AND m.read_at IS NOT NULL AND m.progress > 0.05 AND m.progress < 0.92 ORDER BY m.read_at DESC LIMIT 3`)
    .all()
    .map(listRow);
  const deadlines = db
    .prepare(
      `SELECT d.*, c.name AS course_name, c.color AS course_color, c.emoji AS course_emoji
       FROM deadlines d LEFT JOIN courses c ON c.id = d.course_id
       WHERE d.done = 0 AND d.due_date >= date(?, '-14 days') AND d.due_date <= date(?, '+21 days')
       ORDER BY d.due_date, d.due_time LIMIT 8`,
    )
    .all(today, today);
  const courses = db
    .prepare(
      `SELECT c.*, COUNT(m.id) AS materials, SUM(m.read_at IS NULL) AS unread
       FROM courses c LEFT JOIN messages m ON m.course_id = c.id AND m.verdict = 'study'
       GROUP BY c.id ORDER BY MAX(m.date) DESC LIMIT 8`,
    )
    .all();
  const quiz = db
    .prepare("SELECT COUNT(*) AS attempts, AVG(CAST(score AS REAL) / total) AS avg FROM quiz_attempts WHERE total > 0 AND created_at >= datetime('now', '-30 days')")
    .get();
  res.json({
    name: config.studentName,
    counts,
    recent,
    continueReading,
    deadlines,
    courses,
    quiz,
    flashcardsDue: dueFlashcards().length,
    externalQuizzesNew: newExternalQuizCount(),
    externalQuizzes: externalQuizzes().slice(0, 3),
    chats: db.prepare('SELECT id, title, mode, updated_at FROM chats WHERE title IS NOT NULL ORDER BY updated_at DESC LIMIT 3').all(),
    sync: syncStatus(),
    queue: queueStatus(),
    aiEnabled: aiConfigured(),
    mailConfigured: mailConfigured(),
    mailMissing: mailMissing(),
    passwordRequired: passwordRequired(),
    storageEphemeral: config.storageEphemeral,
  });
});

// ---------- Wiadomości / materiały ----------

api.get('/messages', (req, res) => {
  const { view = 'study', course, kind, q, unread } = req.query;
  const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 30));
  const offset = Math.max(0, Number.parseInt(req.query.offset, 10) || 0);
  const where = [];
  const params = [];
  if (view === 'study') where.push("m.verdict = 'study'");
  else if (view === 'other') where.push("m.verdict = 'other'");
  else if (view === 'filtered') where.push("m.verdict IN ('spam','newsletter')");
  else if (view === 'starred') where.push('m.starred = 1');
  else if (view !== 'all') where.push("m.verdict = 'study'");
  if (course) {
    where.push('m.course_id = ?');
    params.push(Number(course));
  }
  if (kind) {
    where.push('m.kind = ?');
    params.push(String(kind));
  }
  if (unread === '1') where.push('m.read_at IS NULL');

  let sql;
  const fts = q ? ftsQuery(String(q)) : null;
  if (q && !fts) return res.json({ items: [], total: 0 });
  if (fts) {
    sql = `${LIST_SELECT} JOIN (SELECT rowid, rank FROM search_index WHERE search_index MATCH ?) s ON s.rowid = m.id
           ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY s.rank, m.date DESC`;
    params.unshift(fts);
  } else {
    sql = `${LIST_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY m.date DESC`;
  }
  const total = db.prepare(`SELECT COUNT(*) AS n FROM (${sql})`).get(...params).n;
  const items = db.prepare(`${sql} LIMIT ? OFFSET ?`).all(...params, limit, offset).map(listRow);
  res.json({ items, total });
});

api.get('/messages/:id', (req, res) => {
  const id = idParam(req);
  const m = db.prepare(`${LIST_SELECT} WHERE m.id = ?`).get(id);
  if (!m) return res.status(404).json({ error: 'Nie znaleziono.' });
  const full = db.prepare('SELECT text, html, key_points, spam_reasons, spam_score, ai_error, to_addr, quiz_flag FROM messages WHERE id = ?').get(id);
  const attachments = db
    .prepare('SELECT id, filename, content_type, size, text_status, pages, inline, path IS NOT NULL AS stored, length(text) AS text_length FROM attachments WHERE message_id = ? ORDER BY id')
    .all(id)
    .map((a) => ({ ...a, type: fileType(a.filename, a.content_type), inline: Boolean(a.inline), stored: Boolean(a.stored) }));
  const links = db.prepare('SELECT id, url, kind, label FROM links WHERE message_id = ? ORDER BY id').all(id);
  const deadlines = db.prepare('SELECT * FROM deadlines WHERE message_id = ? ORDER BY due_date').all(id);
  const quizzes = db.prepare('SELECT * FROM quizzes WHERE message_id = ? ORDER BY id DESC').all(id).map(quizSummary);
  res.json({
    ...listRow(m),
    text: full.text,
    html: full.html,
    to_addr: full.to_addr,
    key_points: parseJson(full.key_points, []),
    spam_reasons: parseJson(full.spam_reasons, []),
    spam_score: full.spam_score,
    ai_error: full.ai_error,
    quiz_flag: full.quiz_flag,
    is_teacher_quiz: externalQuizzes().some((q) => q.message_id === id),
    sender_trust: m.from_addr ? senderTrust(m.from_addr) : null,
    attachments,
    links,
    deadlines,
    quizzes,
  });
});

api.patch('/messages/:id', (req, res) => {
  const id = idParam(req);
  const m = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  if (!m) return res.status(404).json({ error: 'Nie znaleziono.' });
  const b = req.body || {};
  if ('starred' in b) db.prepare('UPDATE messages SET starred = ? WHERE id = ?').run(b.starred ? 1 : 0, id);
  if ('read' in b) {
    db.prepare("UPDATE messages SET read_at = CASE WHEN ? THEN COALESCE(read_at, datetime('now')) ELSE NULL END WHERE id = ?").run(b.read ? 1 : 0, id);
  }
  if ('progress' in b) {
    const p = Math.max(0, Math.min(1, Number(b.progress) || 0));
    db.prepare("UPDATE messages SET progress = MAX(progress, ?), read_at = COALESCE(read_at, datetime('now')) WHERE id = ?").run(p, id);
  }
  if ('course_name' in b || 'course_id' in b) {
    let courseId = null;
    if (b.course_name) courseId = findOrCreateCourse(b.course_name);
    else if (b.course_id) courseId = db.prepare('SELECT id FROM courses WHERE id = ?').get(Number(b.course_id))?.id ?? null;
    db.prepare("UPDATE messages SET course_id = ?, verdict_source = 'user' WHERE id = ?").run(courseId, id);
    db.prepare("UPDATE deadlines SET course_id = ? WHERE message_id = ?").run(courseId, id);
  }
  if ('quiz_flag' in b) {
    db.prepare('UPDATE messages SET quiz_flag = ? WHERE id = ?').run(b.quiz_flag === true ? 1 : b.quiz_flag === false ? 0 : null, id);
  }
  if ('verdict' in b && VERDICTS.includes(b.verdict)) {
    db.prepare("UPDATE messages SET verdict = ?, verdict_source = 'user', verdict_reason = 'Zmienione ręcznie' WHERE id = ?").run(b.verdict, id);
    // Uczymy się nadawców: materiał -> nadawca od studiów; poprawka "to nie studia" cofa automatyczne rozpoznanie.
    if (m.from_addr) {
      if (b.verdict === 'study') setSender(m.from_addr, { name: m.from_name || null, trust: 'study' });
      else if (senderTrust(m.from_addr) === 'study' && db.prepare("SELECT source FROM senders WHERE addr = ?").get(m.from_addr)?.source === 'auto') removeSender(m.from_addr);
    }
    // Mail, który reguły uznały za spam, a teraz jest materiałem: niech AI go uporządkuje.
    if (b.verdict === 'study' && aiConfigured() && ['skipped', 'disabled'].includes(m.ai_status)) {
      db.prepare("UPDATE messages SET ai_status = 'pending' WHERE id = ?").run(id);
      kickProcessor();
    }
  }
  if (typeof b.title === 'string' && b.title.trim()) {
    db.prepare('UPDATE messages SET title = ? WHERE id = ?').run(b.title.trim().slice(0, 140), id);
    reindexMessage(id);
  }
  res.json({ ok: true });
});

api.post('/messages/read-all', (req, res) => {
  const course = req.body?.course_id;
  if (course) {
    db.prepare("UPDATE messages SET read_at = datetime('now') WHERE read_at IS NULL AND verdict = 'study' AND course_id = ?").run(Number(course));
  } else {
    db.prepare("UPDATE messages SET read_at = datetime('now') WHERE read_at IS NULL AND verdict = 'study'").run();
  }
  res.json({ ok: true });
});

api.post('/messages/:id/reprocess', (req, res) => {
  if (!requireAi(res)) return;
  const id = idParam(req);
  db.prepare("UPDATE messages SET ai_status = 'pending', ai_error = NULL WHERE id = ?").run(id);
  kickProcessor();
  res.json({ ok: true });
});

api.post('/messages/reprocess-errors', (req, res) => {
  if (!requireAi(res)) return;
  const r = db.prepare("UPDATE messages SET ai_status = 'pending', ai_error = NULL WHERE ai_status = 'error'").run();
  kickProcessor();
  res.json({ ok: true, count: r.changes });
});

api.delete('/messages/:id', (req, res) => {
  const id = idParam(req);
  db.prepare('DELETE FROM search_index WHERE rowid = ?').run(id);
  db.prepare('DELETE FROM messages WHERE id = ?').run(id);
  fs.rmSync(path.join(config.attachmentsDir, String(id)), { recursive: true, force: true });
  res.json({ ok: true });
});

api.post(
  '/messages/:id/quiz',
  wrap(async (req, res) => {
    if (!requireAi(res)) return;
    const id = idParam(req);
    const mat = loadMaterial(id);
    if (!mat) return res.status(404).json({ error: 'Nie znaleziono.' });
    const questions = Math.min(20, Math.max(3, Number(req.body?.questions) || 10));
    const quiz = await generateQuiz([mat], { questions, flashcards: Math.round(questions * 1.2), focus: String(req.body?.focus || '').slice(0, 300) });
    const quizId = storeQuiz({ messageId: id, courseId: mat.message.course_id, quiz });
    res.json({ id: quizId });
  }),
);

api.post(
  '/messages/:id/ask',
  wrap(async (req, res) => {
    if (!requireAi(res)) return;
    const id = idParam(req);
    const mat = loadMaterial(id);
    if (!mat) return res.status(404).json({ error: 'Nie znaleziono.' });
    const question = String(req.body?.question || '').trim();
    if (!question) return res.status(400).json({ error: 'Wpisz pytanie.' });
    const history = Array.isArray(req.body?.history) ? req.body.history : [];
    const answer = await askAboutMaterial([mat], question, history);
    res.json({ answer });
  }),
);

// ---------- Ręczne dodawanie (pliki .eml, PDF, notatki) ----------

api.post(
  '/manual',
  wrap(async (req, res) => {
    const { title = '', text = '', files = [] } = req.body || {};
    if (!Array.isArray(files) || files.length > 20) return res.status(400).json({ error: 'Maksymalnie 20 plików naraz.' });
    const decoded = files.map((f) => ({
      name: String(f?.name || 'plik'),
      type: String(f?.type || ''),
      buffer: Buffer.from(String(f?.data || ''), 'base64'),
    }));
    const ids = [];
    const emails = decoded.filter((f) => fileType(f.name, f.type) === 'eml');
    const others = decoded.filter((f) => fileType(f.name, f.type) !== 'eml');
    for (const f of emails) {
      const id = await ingestRawEmail(f.buffer, { source: 'upload' });
      if (id) ids.push(id);
    }
    if (others.length || String(text).trim()) {
      const t = String(title).trim() || others[0]?.name.replace(/\.[^.]+$/, '') || 'Notatka';
      ids.push(await ingestManual({ title: t.slice(0, 140), text: String(text).slice(0, 500000), files: others }));
    }
    if (!ids.length && emails.length) return res.json({ ids, note: 'Te maile były już w aplikacji.' });
    if (!ids.length) return res.status(400).json({ error: 'Dodaj plik albo wpisz treść.' });
    if (req.body?.course_name) {
      const cid = findOrCreateCourse(req.body.course_name);
      for (const id of ids) db.prepare("UPDATE messages SET course_id = ?, verdict_source = 'user' WHERE id = ?").run(cid, id);
    }
    kickProcessor();
    res.json({ ids });
  }),
);

// ---------- Załączniki ----------

const INLINE_TYPES = ['pdf', 'image', 'text', 'html', 'video', 'audio'];

api.get('/attachments/:id/raw', (req, res) => {
  const a = db.prepare('SELECT * FROM attachments WHERE id = ?').get(idParam(req));
  if (!a?.path) return res.status(404).json({ error: 'Plik niedostępny.' });
  const full = path.join(config.attachmentsDir, a.path);
  if (!full.startsWith(config.attachmentsDir) || !fs.existsSync(full)) return res.status(404).json({ error: 'Brak pliku.' });
  const type = fileType(a.filename, a.content_type);
  const inline = INLINE_TYPES.includes(type) && req.query.download !== '1';
  let ct = a.content_type || 'application/octet-stream';
  if (type === 'text') ct = 'text/plain; charset=utf-8';
  if (type === 'pdf') ct = 'application/pdf';
  if (type === 'html') {
    ct = 'text/html; charset=utf-8';
    // Artefakty HTML działają w piaskownicy: bez dostępu do ciasteczek i API aplikacji.
    res.setHeader('Content-Security-Policy', "sandbox allow-scripts allow-popups allow-forms allow-modals; default-src * data: blob: 'unsafe-inline' 'unsafe-eval'");
  }
  res.setHeader('Content-Type', ct);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.filename)}`);
  fs.createReadStream(full).pipe(res);
});

api.get(
  '/attachments/:id/preview',
  wrap(async (req, res) => {
    const a = db.prepare('SELECT * FROM attachments WHERE id = ?').get(idParam(req));
    if (!a?.path) return res.status(404).json({ error: 'Plik niedostępny.' });
    const type = fileType(a.filename, a.content_type);
    const full = path.join(config.attachmentsDir, a.path);
    if (type === 'docx') {
      return res.json({ kind: 'html', html: await docxToHtml(fs.readFileSync(full)) });
    }
    if (a.text) return res.json({ kind: 'text', text: a.text, type });
    if (['pptx', 'odf', 'text'].includes(type)) {
      const ex = await extractAttachmentText(fs.readFileSync(full), a.filename, a.content_type);
      return res.json({ kind: 'text', text: ex.text || '', type });
    }
    res.status(404).json({ error: 'Brak podglądu dla tego typu pliku.' });
  }),
);

// ---------- Przedmioty ----------

api.get('/courses', (req, res) => {
  const today = todayStr();
  const rows = db
    .prepare(
      `SELECT c.*,
         (SELECT COUNT(*) FROM messages m WHERE m.course_id = c.id AND m.verdict = 'study') AS materials,
         (SELECT COUNT(*) FROM messages m WHERE m.course_id = c.id AND m.verdict = 'study' AND m.read_at IS NULL) AS unread,
         (SELECT MAX(m.date) FROM messages m WHERE m.course_id = c.id AND m.verdict = 'study') AS last_date,
         (SELECT COUNT(*) FROM deadlines d WHERE d.course_id = c.id AND d.done = 0 AND d.due_date >= ?) AS upcoming,
         (SELECT COUNT(*) FROM quizzes q WHERE q.course_id = c.id) AS quizzes
       FROM courses c ORDER BY last_date DESC NULLS LAST, c.name`,
    )
    .all(today);
  res.json(rows);
});

api.get('/courses/:id', (req, res) => {
  const id = idParam(req);
  const c = db.prepare('SELECT * FROM courses WHERE id = ?').get(id);
  if (!c) return res.status(404).json({ error: 'Nie znaleziono.' });
  const deadlines = db.prepare('SELECT * FROM deadlines WHERE course_id = ? ORDER BY done, due_date').all(id);
  const quizzes = db.prepare('SELECT * FROM quizzes WHERE course_id = ? ORDER BY id DESC').all(id).map(quizSummary);
  res.json({ ...c, deadlines, quizzes });
});

api.patch('/courses/:id', (req, res) => {
  const id = idParam(req);
  const b = req.body || {};
  try {
    if (typeof b.name === 'string' && b.name.trim()) db.prepare('UPDATE courses SET name = ? WHERE id = ?').run(b.name.trim().slice(0, 80), id);
  } catch {
    return res.status(409).json({ error: 'Przedmiot o tej nazwie już istnieje — użyj „Połącz”.' });
  }
  if (typeof b.emoji === 'string') db.prepare('UPDATE courses SET emoji = ? WHERE id = ?').run(b.emoji.slice(0, 8), id);
  if (typeof b.color === 'string' && /^#[0-9a-f]{6}$/i.test(b.color)) db.prepare('UPDATE courses SET color = ? WHERE id = ?').run(b.color, id);
  res.json({ ok: true });
});

api.post('/courses/:id/merge', (req, res) => {
  const id = idParam(req);
  const into = Number(req.body?.into);
  if (!into || into === id) return res.status(400).json({ error: 'Wybierz inny przedmiot.' });
  db.transaction(() => {
    db.prepare('UPDATE messages SET course_id = ? WHERE course_id = ?').run(into, id);
    db.prepare('UPDATE deadlines SET course_id = ? WHERE course_id = ?').run(into, id);
    db.prepare('UPDATE quizzes SET course_id = ? WHERE course_id = ?').run(into, id);
    db.prepare('DELETE FROM courses WHERE id = ?').run(id);
  })();
  res.json({ ok: true });
});

api.delete('/courses/:id', (req, res) => {
  const id = idParam(req);
  db.prepare('UPDATE quizzes SET course_id = NULL WHERE course_id = ? AND message_id IS NOT NULL').run(id);
  db.prepare('DELETE FROM courses WHERE id = ?').run(id);
  res.json({ ok: true });
});

api.post(
  '/courses/:id/quiz',
  wrap(async (req, res) => {
    if (!requireAi(res)) return;
    const id = idParam(req);
    const c = db.prepare('SELECT * FROM courses WHERE id = ?').get(id);
    if (!c) return res.status(404).json({ error: 'Nie znaleziono.' });
    const ids = db
      .prepare("SELECT id FROM messages WHERE course_id = ? AND verdict = 'study' ORDER BY date DESC LIMIT 15")
      .all(id)
      .map((r) => r.id);
    if (!ids.length) return res.status(400).json({ error: 'Ten przedmiot nie ma jeszcze materiałów.' });
    const items = ids.map(loadMaterial).filter(Boolean);
    const questions = Math.min(25, Math.max(5, Number(req.body?.questions) || 15));
    const quiz = await generateQuiz(items, { questions, flashcards: 20, focus: String(req.body?.focus || '').slice(0, 300) });
    if (!quiz.title.toLowerCase().includes(c.name.toLowerCase().slice(0, 6))) quiz.title = `${c.name}: ${quiz.title}`;
    res.json({ id: storeQuiz({ courseId: id, quiz }) });
  }),
);

// ---------- Terminy ----------

api.get('/deadlines', (req, res) => {
  const rows = db
    .prepare(
      `SELECT d.*, c.name AS course_name, c.color AS course_color, c.emoji AS course_emoji,
              m.title AS message_title
       FROM deadlines d
       LEFT JOIN courses c ON c.id = d.course_id
       LEFT JOIN messages m ON m.id = d.message_id
       WHERE m.id IS NULL OR m.verdict = 'study'
       ORDER BY d.done, d.due_date, d.due_time`,
    )
    .all();
  res.json(rows);
});

api.post('/deadlines', (req, res) => {
  const { title, due_date, due_time, course_id } = req.body || {};
  if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(due_date || '')) return res.status(400).json({ error: 'Podaj nazwę i datę.' });
  const r = db
    .prepare("INSERT INTO deadlines (title, due_date, due_time, course_id, source) VALUES (?, ?, ?, ?, 'user')")
    .run(String(title).slice(0, 200), due_date, /^\d{2}:\d{2}$/.test(due_time || '') ? due_time : null, course_id ? Number(course_id) : null);
  res.json({ id: Number(r.lastInsertRowid) });
});

api.patch('/deadlines/:id', (req, res) => {
  const id = idParam(req);
  const b = req.body || {};
  if ('done' in b) db.prepare('UPDATE deadlines SET done = ? WHERE id = ?').run(b.done ? 1 : 0, id);
  if (typeof b.title === 'string' && b.title.trim()) db.prepare("UPDATE deadlines SET title = ?, source = 'user' WHERE id = ?").run(b.title.trim().slice(0, 200), id);
  if (/^\d{4}-\d{2}-\d{2}$/.test(b.due_date || '')) db.prepare("UPDATE deadlines SET due_date = ?, source = 'user' WHERE id = ?").run(b.due_date, id);
  res.json({ ok: true });
});

api.delete('/deadlines/:id', (req, res) => {
  db.prepare('DELETE FROM deadlines WHERE id = ?').run(idParam(req));
  res.json({ ok: true });
});

// ---------- Quizy ----------

api.get('/quizzes', (req, res) => {
  const rows = db
    .prepare(
      `SELECT q.*, c.name AS course_name, c.color AS course_color, c.emoji AS course_emoji, m.title AS message_title
       FROM quizzes q LEFT JOIN courses c ON c.id = q.course_id LEFT JOIN messages m ON m.id = q.message_id
       ORDER BY q.id DESC`,
    )
    .all();
  res.json(
    rows.map((q) => ({
      ...quizSummary(q),
      course: q.course_id ? { id: q.course_id, name: q.course_name, color: q.course_color, emoji: q.course_emoji } : null,
      message_title: q.message_title,
    })),
  );
});

api.get('/quizzes/:id', (req, res) => {
  const q = db
    .prepare(
      `SELECT q.*, c.name AS course_name, c.color AS course_color, c.emoji AS course_emoji, m.title AS message_title
       FROM quizzes q LEFT JOIN courses c ON c.id = q.course_id LEFT JOIN messages m ON m.id = q.message_id WHERE q.id = ?`,
    )
    .get(idParam(req));
  if (!q) return res.status(404).json({ error: 'Nie znaleziono.' });
  const attempts = db.prepare('SELECT id, score, total, created_at FROM quiz_attempts WHERE quiz_id = ? ORDER BY id DESC LIMIT 10').all(q.id);
  res.json({
    ...quizSummary(q),
    note: q.note,
    questions: parseJson(q.questions, []),
    flashcards: parseJson(q.flashcards, []),
    course: q.course_id ? { id: q.course_id, name: q.course_name, color: q.course_color, emoji: q.course_emoji } : null,
    message_title: q.message_title,
    attempts,
  });
});

api.post('/quizzes/:id/attempts', (req, res) => {
  const id = idParam(req);
  const q = db.prepare('SELECT questions FROM quizzes WHERE id = ?').get(id);
  if (!q) return res.status(404).json({ error: 'Nie znaleziono.' });
  const questions = parseJson(q.questions, []);
  const answers = Array.isArray(req.body?.answers) ? req.body.answers.slice(0, questions.length) : [];
  const score = questions.reduce((s, qq, i) => s + (answers[i] === qq.correct_index ? 1 : 0), 0);
  db.prepare('INSERT INTO quiz_attempts (quiz_id, score, total, answers) VALUES (?, ?, ?, ?)').run(id, score, questions.length, JSON.stringify(answers));
  res.json({ score, total: questions.length });
});

api.delete('/quizzes/:id', (req, res) => {
  db.prepare('DELETE FROM quizzes WHERE id = ?').run(idParam(req));
  res.json({ ok: true });
});

// ---------- Fiszki (powtórki metodą pudełek Leitnera) ----------

function dueFlashcards(quizId = null) {
  const now = new Date().toISOString();
  const quizzes = quizId
    ? db.prepare('SELECT q.id, q.title, q.flashcards, c.name AS course_name, c.color AS course_color FROM quizzes q LEFT JOIN courses c ON c.id = q.course_id WHERE q.id = ?').all(quizId)
    : db.prepare('SELECT q.id, q.title, q.flashcards, c.name AS course_name, c.color AS course_color FROM quizzes q LEFT JOIN courses c ON c.id = q.course_id ORDER BY q.id DESC').all();
  const reviews = new Map(
    db.prepare('SELECT * FROM flashcard_reviews').all().map((r) => [`${r.quiz_id}:${r.card_index}`, r]),
  );
  const cards = [];
  for (const q of quizzes) {
    parseJson(q.flashcards, []).forEach((card, index) => {
      const r = reviews.get(`${q.id}:${index}`);
      if (!quizId && r && r.due_at > now) return;
      cards.push({
        quiz_id: q.id,
        index,
        front: card.front,
        back: card.back,
        box: r?.box ?? 0,
        quiz_title: q.title,
        course_name: q.course_name,
        course_color: q.course_color,
        new: !r,
      });
    });
  }
  return cards;
}

api.get('/flashcards', (req, res) => {
  const quizId = req.query.quiz ? Number(req.query.quiz) : null;
  const cards = dueFlashcards(quizId);
  // Najpierw zaległe powtórki, potem nowe karty.
  cards.sort((a, b) => Number(a.new) - Number(b.new) || a.box - b.box);
  res.json(cards.slice(0, quizId ? 200 : 40));
});

api.post('/flashcards/review', (req, res) => {
  const { quiz_id, index, known } = req.body || {};
  const prev = db.prepare('SELECT box FROM flashcard_reviews WHERE quiz_id = ? AND card_index = ?').get(Number(quiz_id), Number(index));
  const box = known ? Math.min((prev?.box ?? 0) + 1, LEITNER_DAYS.length - 1) : 0;
  const due = new Date(Date.now() + LEITNER_DAYS[box] * 86400000 - 60000).toISOString();
  db.prepare(
    `INSERT INTO flashcard_reviews (quiz_id, card_index, box, due_at, reviewed_at) VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(quiz_id, card_index) DO UPDATE SET box = excluded.box, due_at = excluded.due_at, reviewed_at = excluded.reviewed_at`,
  ).run(Number(quiz_id), Number(index), box, due);
  res.json({ box, due_at: due });
});

// ---------- Ustawienia ----------

api.get('/settings', (req, res) => {
  const mask = (s) => (s ? `${s.slice(0, 2)}•••${s.includes('@') ? s.slice(s.indexOf('@')) : ''}` : '');
  const usage = db
    .prepare(
      `SELECT kind, COUNT(*) AS calls, SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens
       FROM ai_log WHERE created_at >= datetime('now', '-30 days') GROUP BY kind`,
    )
    .all();
  res.json({
    mail: {
      configured: mailConfigured(),
      host: config.imap.host,
      hostFromPreset: config.imap.hostFromPreset,
      missing: mailMissing(),
      user: mask(config.imap.user),
      folders: config.imap.folders || parseJson(getSetting('imap:folders'), null)?.folders || ['wszystkie poza Wysłanymi i Koszem'],
      folderProblems: parseJson(getSetting('imap:folders'), null)?.problems || [],
      teacherNames: teacherNames(),
      sinceDays: config.syncSinceDays,
      intervalMinutes: config.syncIntervalMinutes,
      trusted: [...config.trustedDomains, ...config.trustedSenders],
    },
    ai: { enabled: aiConfigured(), model: config.ai.model, usage },
    syncLog: db.prepare('SELECT * FROM sync_log ORDER BY id DESC LIMIT 8').all(),
    queue: queueStatus(),
    dataDir: config.dataDir,
    storageEphemeral: config.storageEphemeral,
  });
});

// ---------- Quizy od prowadzących (artefakty) ----------

api.get('/external-quizzes', (req, res) => {
  res.json(externalQuizzes({ includeHidden: req.query.all === '1' }));
});

api.post('/external-quizzes/status', (req, res) => {
  const { key, done, opened } = req.body || {};
  if (!setArtifactStatus(String(key || ''), { done, opened: Boolean(opened) })) return res.status(400).json({ error: 'Nieprawidłowy klucz.' });
  res.json({ ok: true });
});

// ---------- Nadawcy ----------

api.get('/senders', (req, res) => {
  res.json(
    db
      .prepare(
        `SELECT s.*, (SELECT COUNT(*) FROM messages m WHERE m.from_addr = s.addr) AS messages
         FROM senders s ORDER BY s.trust, s.name COLLATE NOCASE, s.addr`,
      )
      .all(),
  );
});

api.post('/senders', (req, res) => {
  const { addr, trust, name } = req.body || {};
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(addr || '').trim())) return res.status(400).json({ error: 'Podaj poprawny adres e-mail.' });
  if (!['study', 'ignore'].includes(trust)) return res.status(400).json({ error: 'Nieprawidłowy rodzaj.' });
  setSender(addr, { trust, name: name || null });
  let moved = 0;
  if (trust === 'study') {
    const rows = db
      .prepare("SELECT id FROM messages WHERE lower(from_addr) = ? AND verdict IN ('other', 'newsletter')")
      .all(String(addr).trim().toLowerCase());
    moved = promoteMessages(rows.map((r) => ({ id: r.id, reason: 'Nadawca materiałów (wskazany ręcznie)' })));
  }
  res.json({ ok: true, moved });
});

/** Przenosi do materiałów dotychczasowe maile od nadawców, których użytkowniczka wskazała jako prowadzących. */
function promoteMessages(rows) {
  let moved = 0;
  const upd = db.prepare(
    `UPDATE messages SET verdict = 'study', verdict_source = 'user', verdict_reason = ?,
       ai_status = CASE WHEN ai_status IN ('skipped', 'disabled') AND ? THEN 'pending' ELSE ai_status END
     WHERE id = ?`,
  );
  for (const r of rows) {
    upd.run(r.reason, aiConfigured() ? 1 : 0, r.id);
    moved++;
  }
  if (moved) kickProcessor();
  return moved;
}

api.post('/settings/teacher-names', (req, res) => {
  const names = String(req.body?.names ?? '')
    .split(/[,;\n]+/)
    .map((x) => x.trim())
    .filter((x) => x.length >= 3)
    .slice(0, 40);
  setSetting('teacher_names', names.join(', '));
  const candidates = db
    .prepare("SELECT id, from_name, from_addr FROM messages WHERE verdict IN ('other', 'newsletter') AND verdict_source != 'user'")
    .all();
  const moved = promoteMessages(
    candidates
      .map((m) => ({ id: m.id, t: teacherMatch(m.from_name, m.from_addr) }))
      .filter((m) => m.t)
      .map((m) => ({ id: m.id, reason: `Nadawca z listy prowadzących (${m.t})` })),
  );
  res.json({ ok: true, names, moved });
});

api.delete('/senders/:addr', (req, res) => {
  removeSender(req.params.addr);
  res.json({ ok: true });
});

// ---------- Asystent nauki ----------

function chatRow(c) {
  if (!c) return null;
  const course = c.course_id ? db.prepare('SELECT id, name, emoji, color FROM courses WHERE id = ?').get(c.course_id) : null;
  return { ...c, course };
}

api.get('/chats', (req, res) => {
  res.json(
    db
      .prepare(
        `SELECT c.*, (SELECT COUNT(*) FROM chat_messages x WHERE x.chat_id = c.id) AS message_count,
                (SELECT text FROM chat_messages x WHERE x.chat_id = c.id AND x.role = 'assistant' ORDER BY x.id DESC LIMIT 1) AS last_answer
         FROM chats c
         WHERE EXISTS (SELECT 1 FROM chat_messages x WHERE x.chat_id = c.id) OR c.created_at > datetime('now', '-1 hour')
         ORDER BY c.updated_at DESC LIMIT 100`,
      )
      .all()
      .map((c) => ({ ...chatRow(c), last_answer: c.last_answer ? c.last_answer.replace(/\[\[M\d+\]\]/g, '').slice(0, 160) : null })),
  );
});

api.post('/chats', (req, res) => {
  if (!requireAi(res)) return;
  const mode = MODES[req.body?.mode] ? req.body.mode : 'ask';
  const courseId = req.body?.course_id ? db.prepare('SELECT id FROM courses WHERE id = ?').get(Number(req.body.course_id))?.id ?? null : null;
  const info = db.prepare('INSERT INTO chats(title, mode, course_id) VALUES (?, ?, ?)').run(null, mode, courseId);
  res.json(chatRow(db.prepare('SELECT * FROM chats WHERE id = ?').get(Number(info.lastInsertRowid))));
});

api.get('/chats/:id', (req, res) => {
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(idParam(req));
  if (!chat) return res.status(404).json({ error: 'Nie znaleziono rozmowy.' });
  const messages = db
    .prepare('SELECT id, role, text, sources, created_at FROM chat_messages WHERE chat_id = ? ORDER BY id')
    .all(chat.id)
    .map((m) => ({ ...m, sources: parseJson(m.sources, []) }));
  res.json({ ...chatRow(chat), messages });
});

api.patch('/chats/:id', (req, res) => {
  const id = idParam(req);
  if (typeof req.body?.title === 'string' && req.body.title.trim()) {
    db.prepare('UPDATE chats SET title = ? WHERE id = ?').run(req.body.title.trim().slice(0, 100), id);
  }
  res.json({ ok: true });
});

api.delete('/chats/:id', (req, res) => {
  db.prepare('DELETE FROM chats WHERE id = ?').run(idParam(req));
  res.json({ ok: true });
});

// Tytuły materiałów do podpisywania odnośników [[M12]] w odpowiedziach asystenta.
api.get('/material-titles', (req, res) => {
  const rows = db
    .prepare(
      `SELECT m.id, COALESCE(m.title, m.subject) AS title, c.emoji FROM messages m LEFT JOIN courses c ON c.id = m.course_id
       WHERE m.verdict = 'study'`,
    )
    .all();
  res.json(Object.fromEntries(rows.map((r) => [r.id, { t: r.title, e: r.emoji || '📄' }])));
});

const busyChats = new Set();

// Odpowiedź asystenta płynie strumieniem (Server-Sent Events w odpowiedzi na POST).
api.post('/chats/:id/messages', async (req, res) => {
  if (!requireAi(res)) return;
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(idParam(req));
  if (!chat) return res.status(404).json({ error: 'Nie znaleziono rozmowy.' });
  const text = String(req.body?.text || '').trim();
  if (!text) return res.status(400).json({ error: 'Napisz pytanie.' });
  if (busyChats.has(chat.id)) return res.status(409).json({ error: 'Asystent jeszcze odpowiada na poprzednie pytanie.' });
  busyChats.add(chat.id);

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  const send = (event, data) => {
    if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const ac = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) ac.abort();
  });
  const ping = setInterval(() => res.write(': ping\n\n'), 15000);

  const userMsg = db.prepare("INSERT INTO chat_messages(chat_id, role, text) VALUES (?, 'user', ?)").run(chat.id, text.slice(0, 8000));
  if (!chat.title) db.prepare('UPDATE chats SET title = ? WHERE id = ?').run(text.replace(/\s+/g, ' ').slice(0, 70), chat.id);
  try {
    const out = await runTutorTurn(chat, text, {
      signal: ac.signal,
      onEvent: (e) => send(e.type, e),
    });
    const info = db
      .prepare("INSERT INTO chat_messages(chat_id, role, text, sources) VALUES (?, 'assistant', ?, ?)")
      .run(chat.id, out.text, JSON.stringify(out.sources));
    db.prepare("UPDATE chats SET updated_at = datetime('now') WHERE id = ?").run(chat.id);
    send('done', { id: Number(info.lastInsertRowid), text: out.text, sources: out.sources });
  } catch (err) {
    // Nieudane pytanie znika z historii — można je zadać jeszcze raz.
    db.prepare('DELETE FROM chat_messages WHERE id = ?').run(Number(userMsg.lastInsertRowid));
    if (!ac.signal.aborted) {
      console.error('[asystent]', err?.message || err);
      send('error', { error: err instanceof AiError ? err.message : 'Nie udało się uzyskać odpowiedzi. Spróbuj ponownie.' });
    }
  } finally {
    clearInterval(ping);
    busyChats.delete(chat.id);
    res.end();
  }
});

// ---------- Błędy ----------

api.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof AiError) return res.status(502).json({ error: err.message });
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Pliki są za duże (limit ok. 40 MB naraz).' });
  console.error('[api]', err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Coś poszło nie tak. Spróbuj ponownie.' });
});
