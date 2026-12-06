// Quizy od prowadzących: artefakty (Claude, załączniki HTML), Formularze Google, Quizlet, Kahoot…
// przysłane mailem. Rozpoznajemy je automatycznie, a użytkowniczka może to poprawić.
import { db, fold } from './db.js';

// Bez słów typu „powtórka” czy „ćwiczenia” — to zwykle materiały i zajęcia, nie quizy.
const QUIZ_WORDS = /quiz|kwiz|\btest|sprawdzian|pytani|kartkowk|wejsciowk|fiszk/;
const LINK_KINDS = ['artifact', 'ai-share', 'quiz', 'gform'];

function isHtmlAttachment(a) {
  return !a.inline && (/\.html?$/i.test(a.filename || '') || (a.content_type || '').startsWith('text/html'));
}

/** Lista quizów od prowadzących, od najnowszych. */
export function externalQuizzes({ includeHidden = false } = {}) {
  const rows = db
    .prepare(
      `SELECT m.id, m.subject, m.title, m.summary, m.from_name, m.from_addr, m.date, m.kind, m.quiz_flag, m.verdict,
              c.id AS course_id, c.name AS course_name, c.color AS course_color, c.emoji AS course_emoji
       FROM messages m LEFT JOIN courses c ON c.id = m.course_id
       WHERE (m.quiz_flag = 1 OR (m.quiz_flag IS NULL AND m.verdict NOT IN ('spam', 'newsletter')))
         AND (EXISTS (SELECT 1 FROM links l WHERE l.message_id = m.id AND l.kind IN (${LINK_KINDS.map(() => '?').join(',')}))
           OR EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id AND a.inline = 0
                      AND (lower(a.filename) LIKE '%.html' OR lower(a.filename) LIKE '%.htm' OR a.content_type LIKE 'text/html%')))
       ORDER BY m.date DESC LIMIT 400`,
    )
    .all(...LINK_KINDS);
  if (!rows.length) return [];

  // Nadawcy, od których przyszedł już jakiś quiz — ich kolejne artefakty też traktujemy jak quizy.
  const quizSenders = new Set(
    db
      .prepare("SELECT DISTINCT from_addr FROM messages WHERE (quiz_flag = 1 OR (quiz_flag IS NULL AND kind = 'quiz')) AND from_addr != ''")
      .all()
      .map((r) => r.from_addr),
  );
  const status = new Map(db.prepare('SELECT * FROM artifact_status').all().map((r) => [r.key, r]));
  const attStmt = db.prepare('SELECT id, filename, content_type, size, inline FROM attachments WHERE message_id = ?');
  const linkStmt = db.prepare(`SELECT id, url, kind, label FROM links WHERE message_id = ? AND kind IN (${LINK_KINDS.map(() => '?').join(',')})`);

  const out = [];
  for (const m of rows) {
    const atts = attStmt.all(m.id).filter(isHtmlAttachment);
    const links = linkStmt.all(m.id, ...LINK_KINDS);
    const hay = fold([m.subject, m.title, ...atts.map((a) => a.filename), ...links.map((l) => l.label)].join(' '));
    const auto =
      m.kind === 'quiz' ||
      QUIZ_WORDS.test(hay) ||
      links.some((l) => l.kind === 'quiz') ||
      quizSenders.has(m.from_addr);
    const isQuiz = m.quiz_flag === 1 || (m.quiz_flag == null && auto);
    if (!isQuiz && !includeHidden) continue;

    const items = [
      ...atts.map((a) => ({
        key: `a:${a.id}`,
        type: 'html',
        id: a.id,
        label: a.filename.replace(/\.html?$/i, ''),
        size: a.size,
      })),
      ...links.map((l) => ({ key: `l:${l.id}`, type: 'link', id: l.id, label: l.label, url: l.url, kind: l.kind })),
    ].map((it) => ({ ...it, done_at: status.get(it.key)?.done_at || null, opened_at: status.get(it.key)?.opened_at || null }));

    out.push({
      message_id: m.id,
      title: m.title || m.subject,
      subject: m.subject,
      summary: m.summary,
      from_name: m.from_name,
      from_addr: m.from_addr,
      date: m.date,
      flagged: m.quiz_flag === 1,
      is_quiz: isQuiz,
      course: m.course_id ? { id: m.course_id, name: m.course_name, color: m.course_color, emoji: m.course_emoji } : null,
      items,
    });
  }
  return out;
}

export function newExternalQuizCount() {
  return externalQuizzes().reduce((n, q) => n + q.items.filter((i) => !i.done_at).length, 0);
}

export function setArtifactStatus(key, { done, opened }) {
  if (!/^[al]:\d+$/.test(key)) return false;
  db.prepare('INSERT INTO artifact_status(key) VALUES (?) ON CONFLICT(key) DO NOTHING').run(key);
  if (opened) db.prepare("UPDATE artifact_status SET opened_at = COALESCE(opened_at, datetime('now')) WHERE key = ?").run(key);
  if (done === true) db.prepare("UPDATE artifact_status SET done_at = datetime('now') WHERE key = ?").run(key);
  if (done === false) db.prepare('UPDATE artifact_status SET done_at = NULL WHERE key = ?').run(key);
  return true;
}
