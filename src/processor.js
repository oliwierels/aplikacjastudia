// Kolejka w tle: każdy nowy mail przechodzi przez analizę AI (werdykt, przedmiot, streszczenie, terminy).
import { aiConfigured, config } from './config.js';
import { db, findOrCreateCourse, reindexMessage, senderTrust, setSender } from './db.js';
import { analyzeMessage } from './ai.js';
import { teacherMatch } from './mail/spam.js';

let active = 0;
let wakeTimer = null;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;

export function applyAnalysis(id, a) {
  const msg = db.prepare('SELECT verdict_source, course_id, from_addr, from_name FROM messages WHERE id = ?').get(id);
  if (!msg) return;
  const userLocked = msg.verdict_source === 'user';
  // Skrzynka prywatna (np. o2): zapamiętujemy nadawców materiałów, żeby kolejne maile
  // od nich (np. quizy od prowadzącego) od razu trafiały we właściwe miejsce.
  if (!userLocked && a.verdict === 'study' && msg.from_addr) {
    setSender(msg.from_addr, { name: msg.from_name || null, trust: 'study', source: 'auto' });
  }
  const courseId = a.course && a.verdict === 'study' ? findOrCreateCourse(a.course) : null;

  db.transaction(() => {
    db.prepare(
      `UPDATE messages SET
         verdict = CASE WHEN @locked THEN verdict ELSE @verdict END,
         verdict_source = CASE WHEN @locked THEN verdict_source ELSE 'ai' END,
         verdict_reason = CASE WHEN @locked THEN verdict_reason ELSE @reason END,
         kind = @kind,
         course_id = CASE WHEN @locked AND course_id IS NOT NULL THEN course_id ELSE @course_id END,
         title = @title, summary = @summary, key_points = @key_points, tags = @tags,
         ai_status = 'done', ai_error = NULL
       WHERE id = @id`,
    ).run({
      id,
      locked: userLocked ? 1 : 0,
      verdict: a.verdict,
      reason: a.verdict_reason,
      kind: a.kind,
      course_id: courseId ?? msg.course_id ?? null,
      title: (a.title || '').slice(0, 140),
      summary: a.summary,
      key_points: JSON.stringify((a.key_points || []).slice(0, 8)),
      tags: JSON.stringify((a.tags || []).map((t) => String(t).toLowerCase()).slice(0, 6)),
    });

    db.prepare("DELETE FROM deadlines WHERE message_id = ? AND source = 'ai'").run(id);
    if (a.verdict === 'study') {
      const ins = db.prepare(
        "INSERT INTO deadlines (message_id, course_id, due_date, due_time, title, source) VALUES (?, ?, ?, ?, ?, 'ai')",
      );
      for (const d of a.deadlines || []) {
        if (!DATE_RE.test(d.date) || Number.isNaN(Date.parse(d.date))) continue;
        ins.run(id, courseId ?? msg.course_id ?? null, d.date, TIME_RE.test(d.time || '') ? d.time : null, String(d.title).slice(0, 200));
      }
    }
  })();
  reindexMessage(id);
}

async function processOne(id) {
  const message = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  if (!message) return;
  const attachments = db.prepare('SELECT * FROM attachments WHERE message_id = ?').all(id);
  const courses = db.prepare('SELECT name FROM courses ORDER BY name').all().map((c) => c.name);
  try {
    const analysis = await analyzeMessage(message, attachments, courses, {
      knownSender: senderTrust(message.from_addr) === 'study',
      teacher: teacherMatch(message.from_name, message.from_addr),
    });
    applyAnalysis(id, analysis);
  } catch (err) {
    console.error(`[ai] Analiza maila ${id} nie powiodła się:`, err?.message || err);
    db.prepare("UPDATE messages SET ai_status = 'error', ai_error = ? WHERE id = ?").run(
      String(err?.message || err).slice(0, 500),
      id,
    );
  }
}

function pump() {
  if (!aiConfigured()) return;
  while (active < config.ai.concurrency) {
    // Atomowo "rezerwujemy" najnowszy oczekujący mail (świeże maile mają pierwszeństwo).
    const next = db
      .prepare(
        `UPDATE messages SET ai_status = 'working'
         WHERE id = (SELECT id FROM messages WHERE ai_status = 'pending' ORDER BY date DESC LIMIT 1)
         RETURNING id`,
      )
      .get();
    if (!next) return;
    active++;
    processOne(next.id).finally(() => {
      active--;
      pump();
    });
  }
}

/** Budzi kolejkę (np. po synchronizacji). */
export function kickProcessor() {
  clearTimeout(wakeTimer);
  wakeTimer = setTimeout(pump, 50);
}

export function startProcessor() {
  // Po restarcie: przerwane analizy wracają do kolejki.
  db.prepare("UPDATE messages SET ai_status = 'pending' WHERE ai_status = 'working'").run();
  if (aiConfigured()) {
    // Maile zapisane wcześniej bez klucza AI też trafiają do analizy.
    db.prepare("UPDATE messages SET ai_status = 'pending' WHERE ai_status = 'disabled' AND verdict NOT IN ('spam', 'newsletter')").run();
    db.prepare("UPDATE messages SET ai_status = 'skipped' WHERE ai_status = 'disabled'").run();
  }
  kickProcessor();
  // Co 10 minut ponawiamy błędy chwilowe (limity, brak sieci).
  setInterval(() => {
    db.prepare(
      "UPDATE messages SET ai_status = 'pending' WHERE ai_status = 'error' AND (ai_error LIKE '%limit%' OR ai_error LIKE '%połączenia%' OR ai_error LIKE '%(5%')",
    ).run();
    kickProcessor();
  }, 10 * 60 * 1000).unref();
}

export function queueStatus() {
  const r = db
    .prepare(
      `SELECT
         SUM(ai_status IN ('pending','working')) AS pending,
         SUM(ai_status = 'error') AS errors,
         SUM(ai_status = 'done') AS done
       FROM messages`,
    )
    .get();
  return { pending: r.pending || 0, errors: r.errors || 0, done: r.done || 0, active };
}
