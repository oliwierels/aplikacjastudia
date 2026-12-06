// Zapis jednego maila (surowe źródło RFC 822) do bazy: treść, załączniki, linki, wstępny filtr spamu.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { simpleParser } from 'mailparser';
import sanitizeHtml from 'sanitize-html';
import { config, aiConfigured } from '../config.js';
import { db, reindexMessage } from '../db.js';
import { extractAttachmentText, fileType } from '../extract.js';
import { looksStudyRelated, scoreMessage } from './spam.js';
import { extractLinks } from './links.js';

const MAX_ATTACHMENT_BYTES = 40 * 1024 * 1024;

function safeName(name, i) {
  const base = String(name || `zalacznik-${i + 1}`)
    .normalize('NFC')
    .replace(/[/\\?%*:|"<>\u0000-\u001f]/g, '_')
    .slice(0, 150);
  return base || `zalacznik-${i + 1}`;
}

// Czysty HTML do czytnika: bez stylów, skryptów i pikseli śledzących.
export function cleanEmailHtml(html) {
  return sanitizeHtml(html, {
    allowedTags: [
      'p', 'br', 'div', 'span', 'a', 'b', 'strong', 'i', 'em', 'u', 's', 'sub', 'sup', 'small',
      'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'hr',
      'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'img', 'figure', 'figcaption',
    ],
    allowedAttributes: {
      a: ['href', 'title'],
      img: ['src', 'alt', 'width', 'height'],
      td: ['colspan', 'rowspan'],
      th: ['colspan', 'rowspan'],
    },
    allowedSchemes: ['http', 'https', 'mailto', 'cid', 'data'],
    allowedSchemesByTag: { img: ['https', 'cid', 'data'] },
    nonTextTags: ['style', 'script', 'textarea', 'option', 'noscript', 'title', 'head'],
    exclusiveFilter: (frame) =>
      frame.tag === 'img' &&
      (frame.attribs.width === '1' || frame.attribs.height === '1' || /track|pixel|beacon|open\./i.test(frame.attribs.src || '')),
    transformTags: {
      a: (tagName, attribs) => ({
        tagName: 'a',
        attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer' },
      }),
    },
  }).trim();
}

/**
 * @param {Buffer} raw   źródło maila
 * @param {object} meta  { folder, uid, uidValidity, source }
 * @returns {Promise<number|null>} id nowej wiadomości lub null, gdy już istniała
 */
export async function ingestRawEmail(raw, meta = {}) {
  const parsed = await simpleParser(raw, { skipImageLinks: true });

  const messageId =
    (parsed.messageId || '').trim() ||
    `<generated-${crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32)}@studia>`;
  const exists = db.prepare('SELECT id FROM messages WHERE message_id = ?').get(messageId);
  if (exists) {
    if (meta.uid) {
      db.prepare('UPDATE messages SET folder = ?, uid = ?, uidvalidity = ? WHERE id = ?').run(
        meta.folder || null, meta.uid, meta.uidValidity || null, exists.id,
      );
    }
    return null;
  }

  const from = parsed.from?.value?.[0] || {};
  const fromAddr = (from.address || '').toLowerCase();
  const fromName = from.name || '';
  const subject = (parsed.subject || '(bez tematu)').trim();
  const date = (parsed.date && !Number.isNaN(parsed.date.getTime()) ? parsed.date : new Date()).toISOString();
  const text = (parsed.text || '').trim();
  const html = parsed.html ? cleanEmailHtml(parsed.html) : '';

  const spam = scoreMessage({ headers: parsed.headers, fromAddr, fromName, subject, text });
  const studyWords = looksStudyRelated(subject, text);
  if (meta.junk && !spam.trusted && !spam.teacher && spam.verdict !== 'spam') {
    // Folder Spam w skrzynce: zostawiamy tylko to, co wygląda na studia (resztę odkładamy bez AI).
    if (studyWords) {
      spam.reasons.push('Serwer pocztowy odłożył do Spamu, ale treść dotyczy studiów');
    } else {
      spam.verdict = 'spam';
      spam.certain = true;
      spam.reasons.unshift('Serwer pocztowy odłożył do folderu Spam');
    }
  }
  if (!aiConfigured() && spam.verdict === 'other' && studyWords) {
    // Bez AI: zwykły mail ze słowami o zajęciach, kolokwiach itp. pokazujemy w materiałach.
    spam.verdict = 'study';
    spam.reasons.unshift('Treść dotyczy studiów');
  }
  // Bez AI: pewny spam i newslettery od razu odkładamy; resztę pokazujemy.
  // Z AI: analizujemy wszystko poza pewnym spamem, nadawcami oznaczonymi jako "nie studia"
  // i newsletterami bez śladu studiów (skrzynka prywatna — szkoda pieniędzy na reklamy sklepów).
  let aiStatus = 'pending';
  if (!aiConfigured()) aiStatus = 'disabled';
  else if (spam.verdict === 'spam' && spam.certain) aiStatus = 'skipped';
  else if (spam.ignored) aiStatus = 'skipped';
  else if (spam.bulk && !spam.studyHint) aiStatus = 'skipped';

  const info = db
    .prepare(
      `INSERT INTO messages (folder, uid, uidvalidity, message_id, from_name, from_addr, to_addr, subject, date,
         text, html, spam_score, spam_reasons, verdict, verdict_source, verdict_reason, title, ai_status)
       VALUES (@folder, @uid, @uidvalidity, @message_id, @from_name, @from_addr, @to_addr, @subject, @date,
         @text, @html, @spam_score, @spam_reasons, @verdict, 'rules', @verdict_reason, @title, @ai_status)`,
    )
    .run({
      folder: meta.folder || meta.source || null,
      uid: meta.uid || null,
      uidvalidity: meta.uidValidity || null,
      message_id: messageId,
      from_name: fromName,
      from_addr: fromAddr,
      to_addr: parsed.to?.text || '',
      subject,
      date,
      text,
      html,
      spam_score: spam.score,
      spam_reasons: JSON.stringify(spam.reasons),
      verdict: spam.verdict,
      verdict_reason: spam.reasons[0] || null,
      title: subject,
      ai_status: aiStatus,
    });
  const id = Number(info.lastInsertRowid);

  // Załączniki -> dysk (wolumen) + tekst do wyszukiwania i quizów.
  const dir = path.join(config.attachmentsDir, String(id));
  const attachments = (parsed.attachments || []).filter((a) => a.content && a.size !== 0);
  if (attachments.length) fs.mkdirSync(dir, { recursive: true });
  const cidMap = new Map();
  const insertAtt = db.prepare(
    `INSERT INTO attachments (message_id, filename, content_type, size, path, content_id, inline, text, text_status, pages)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const [i, a] of attachments.entries()) {
    const filename = safeName(a.filename, i);
    const size = a.size || a.content.length;
    if (size > MAX_ATTACHMENT_BYTES) {
      insertAtt.run(id, filename, a.contentType, size, null, null, 0, null, 'too-large', null);
      continue;
    }
    const diskName = `${i}-${filename}`;
    fs.writeFileSync(path.join(dir, diskName), a.content);
    const isInline = Boolean(a.related || (a.contentDisposition === 'inline' && a.contentType?.startsWith('image/')));
    const ex = isInline
      ? { text: null, status: 'inline', pages: null }
      : await extractAttachmentText(a.content, filename, a.contentType);
    const r = insertAtt.run(
      id, filename, a.contentType || 'application/octet-stream', size, path.join(String(id), diskName),
      a.contentId ? a.contentId.replace(/^<|>$/g, '') : null, isInline ? 1 : 0, ex.text, ex.status, ex.pages,
    );
    if (a.contentId) cidMap.set(a.contentId.replace(/^<|>$/g, ''), Number(r.lastInsertRowid));
    if (a.cid) cidMap.set(a.cid, Number(r.lastInsertRowid));
  }

  // Obrazki osadzone w treści (cid:) -> adresy naszego API.
  if (html && cidMap.size) {
    const fixed = html.replace(/src="cid:([^"]+)"/g, (m, cid) =>
      cidMap.has(cid) ? `src="/api/attachments/${cidMap.get(cid)}/raw"` : m,
    );
    db.prepare('UPDATE messages SET html = ? WHERE id = ?').run(fixed, id);
  }

  // Linki (artefakty, dokumenty, filmy...).
  const insertLink = db.prepare('INSERT OR IGNORE INTO links (message_id, url, kind, label) VALUES (?, ?, ?, ?)');
  for (const l of extractLinks({ html: parsed.html || '', text })) insertLink.run(id, l.url, l.kind, l.label);

  // Bez AI krótki "skrót" to początek treści.
  if (!aiConfigured()) {
    db.prepare('UPDATE messages SET summary = ? WHERE id = ?').run(
      text.replace(/\s+/g, ' ').slice(0, 280) || null,
      id,
    );
  }

  reindexMessage(id);
  return id;
}

/** Materiał dodany ręcznie (pliki + notatka), bez maila. */
export async function ingestManual({ title, text, files }) {
  const messageId = `<manual-${crypto.randomUUID()}@studia>`;
  const info = db
    .prepare(
      `INSERT INTO messages (folder, message_id, from_name, from_addr, subject, date, text, html, verdict,
         verdict_source, verdict_reason, title, ai_status)
       VALUES ('manual', ?, 'Dodane ręcznie', '', ?, ?, ?, '', 'study', 'user', 'Dodane ręcznie', ?, ?)`,
    )
    .run(messageId, title, new Date().toISOString(), text || '', title, aiConfigured() ? 'pending' : 'disabled');
  const id = Number(info.lastInsertRowid);
  const dir = path.join(config.attachmentsDir, String(id));
  fs.mkdirSync(dir, { recursive: true });
  for (const [i, f] of files.entries()) {
    const filename = safeName(f.name, i);
    const diskName = `${i}-${filename}`;
    fs.writeFileSync(path.join(dir, diskName), f.buffer);
    const ex = await extractAttachmentText(f.buffer, filename, f.type);
    db.prepare(
      `INSERT INTO attachments (message_id, filename, content_type, size, path, inline, text, text_status, pages)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    ).run(id, filename, f.type || 'application/octet-stream', f.buffer.length, path.join(String(id), diskName), ex.text, ex.status, ex.pages);
  }
  const insertLink = db.prepare('INSERT OR IGNORE INTO links (message_id, url, kind, label) VALUES (?, ?, ?, ?)');
  for (const l of extractLinks({ text: text || '' })) insertLink.run(id, l.url, l.kind, l.label);
  if (!aiConfigured()) {
    db.prepare('UPDATE messages SET summary = ? WHERE id = ?').run((text || '').slice(0, 280) || null, id);
  }
  reindexMessage(id);
  return id;
}

export { fileType };
