import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Baza testowa w katalogu tymczasowym; ustawienia muszą być przed importem modułów.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'studia-test-'));
process.env.UNIVERSITY_DOMAINS = 'uczelnia.edu.pl';

const { db, fold, ftsQuery, setSender, senderTrust, setSetting } = await import('../src/db.js');
const { scoreMessage, looksStudyRelated, teacherMatch } = await import('../src/mail/spam.js');
const { simpleParser } = await import('mailparser');
const { execFileSync } = await import('node:child_process');
const { externalQuizzes, setArtifactStatus, newExternalQuizCount } = await import('../src/external-quizzes.js');
const { classifyUrl, extractLinks } = await import('../src/mail/links.js');
const { fileType, extractAttachmentText } = await import('../src/extract.js');

test('fold usuwa polskie znaki, także ł', () => {
  assert.equal(fold('Przywiązania ŁÓDŹ żółć'), 'przywiazania lodz zolc');
});

test('ftsQuery buduje zapytanie prefiksowe', () => {
  assert.equal(ftsQuery('Teorie przywiązania'), '"teorie"* "przywiazania"*');
});

test('poczta z domeny uczelni to materiał', () => {
  const r = scoreMessage({ headers: new Map(), fromAddr: 'jan@wydzial.uczelnia.edu.pl', fromName: 'Jan', subject: 'Wykład 5', text: 'W załączniku slajdy.' });
  assert.equal(r.verdict, 'study');
  assert.equal(r.trusted, true);
});

test('typowy phishing trafia do spamu', () => {
  const r = scoreMessage({
    headers: new Map([['x-spam-flag', 'YES']]),
    fromAddr: 'admin@obca-domena.xyz',
    fromName: 'Administrator',
    subject: 'Twoja skrzynka jest pełna',
    text: 'Zweryfikuj swoje konto, inaczej twoje konto zostanie zablokowane.',
  });
  assert.equal(r.verdict, 'spam');
});

test('newsletter rozpoznany po List-Unsubscribe', () => {
  const r = scoreMessage({ headers: new Map([['list-unsubscribe', '<https://x.pl/u>']]), fromAddr: 'news@sklep.pl', fromName: 'Sklep', subject: 'Nowości', text: 'Zobacz ofertę' });
  assert.equal(r.verdict, 'newsletter');
});

test('rozpoznawanie linków', () => {
  assert.equal(classifyUrl('https://claude.ai/public/artifacts/abc')?.kind, 'artifact');
  assert.equal(classifyUrl('https://docs.google.com/document/d/1/edit')?.kind, 'gdoc');
  assert.equal(classifyUrl('https://youtu.be/xyz')?.kind, 'youtube');
  assert.equal(classifyUrl('https://usosweb.uczelnia.edu.pl/kontroler.php')?.kind, 'usos');
  assert.equal(classifyUrl('https://www.uczelnia.edu.pl/aktualnosci')?.kind, 'link');
});

test('extractLinks rozpakowuje Safe Links i pomija wypisy', () => {
  const html = `
    <a href="https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fdocs.google.com%2Fpresentation%2Fd%2F1&amp;data=x">Slajdy</a>
    <a href="https://sklep.pl/unsubscribe?id=1">Wypisz się</a>`;
  const links = extractLinks({ html, text: '' });
  assert.equal(links.length, 1);
  assert.equal(links[0].url, 'https://docs.google.com/presentation/d/1');
  assert.equal(links[0].kind, 'gslides');
  assert.equal(links[0].label, 'Slajdy');
});

test('typy plików', () => {
  assert.equal(fileType('wyklad.PDF'), 'pdf');
  assert.equal(fileType('esej.docx'), 'docx');
  assert.equal(fileType('slajdy.pptx'), 'pptx');
  assert.equal(fileType('mapa.html'), 'html');
  assert.equal(fileType('zdjecie', 'image/jpeg'), 'image');
});

test('tekst z plików demo (PDF, DOCX, PPTX)', async (t) => {
  const dir = new URL('../demo/assets/', import.meta.url);
  if (!fs.existsSync(dir)) return t.skip('brak plików demo');
  const pdf = await extractAttachmentText(fs.readFileSync(new URL('wyklad-5-teorie-przywiazania.pdf', dir)), 'w.pdf', 'application/pdf');
  assert.equal(pdf.status, 'ok');
  assert.ok(pdf.pages >= 1);
  const docx = await extractAttachmentText(fs.readFileSync(new URL('esej-wytyczne.docx', dir)), 'e.docx', '');
  assert.match(docx.text, /Esej/);
  const pptx = await extractAttachmentText(fs.readFileSync(new URL('struktura-spoleczna.pptx', dir)), 's.pptx', '');
  assert.match(pptx.text, /Slajd 1/);
});

test('prywatna skrzynka: nadawca oznaczony jako materiały i pomijany', () => {
  setSender('wykladowca@gmail.com', { name: 'Dr X', trust: 'study' });
  const r1 = scoreMessage({ headers: new Map(), fromAddr: 'wykladowca@gmail.com', fromName: 'Dr X', subject: 'Notatki', text: 'Proszę przeczytać.' });
  assert.equal(r1.verdict, 'study');
  setSender('sklep@example.com', { trust: 'ignore' });
  const r2 = scoreMessage({ headers: new Map(), fromAddr: 'sklep@example.com', fromName: 'Sklep', subject: 'Zamówienie', text: 'Dziękujemy.' });
  assert.equal(r2.ignored, true);
  // automatyczne rozpoznanie nie nadpisuje decyzji użytkowniczki
  setSender('sklep@example.com', { trust: 'study', source: 'auto' });
  assert.equal(senderTrust('sklep@example.com'), 'ignore');
});

test('looksStudyRelated rozpoznaje słowa ze studiów', () => {
  assert.equal(looksStudyRelated('Kolokwium z metodologii', ''), true);
  assert.equal(looksStudyRelated('Promocja -50%', 'Tylko dziś!'), false);
});

test('quiz z artefaktu HTML: treść pytań wyciągnięta ze skryptu', async () => {
  const buf = fs.readFileSync(new URL('../demo/assets/quiz-metodologia-rafal.html', import.meta.url));
  const r = await extractAttachmentText(buf, 'quiz.html', 'text/html');
  assert.match(r.text, /Czym jest próba losowa prosta\?/);
  assert.match(r.text, /dobór kwotowy|Dobór kwotowy/);
});

test('quizy od prowadzących: wykrywanie, odhaczanie i „to nie quiz”', () => {
  const ins = db.prepare("INSERT INTO messages(message_id, from_name, from_addr, subject, date, verdict, kind) VALUES (?, ?, ?, ?, datetime('now'), ?, ?)");
  const quiz = Number(ins.run('<q1@x>', 'Rafał Nowak', 'rafal@gmail.com', 'Quiz po zajęciach 6', 'study', 'material').lastInsertRowid);
  db.prepare("INSERT INTO attachments(message_id, filename, content_type, size) VALUES (?, 'quiz.html', 'text/html', 100)").run(quiz);
  // kolejny artefakt od tego samego nadawcy, bez słowa „quiz” w temacie
  const next = Number(ins.run('<q2@x>', 'Rafał Nowak', 'rafal@gmail.com', 'Powtórka po zajęciach 7', 'study', 'material').lastInsertRowid);
  db.prepare("INSERT INTO links(message_id, url, kind, label) VALUES (?, 'https://claude.ai/public/artifacts/abc', 'artifact', 'Artefakt')").run(next);
  // zwykły materiał z linkiem do formularza zapisów — to nie quiz
  const form = Number(ins.run('<f1@x>', 'Kasia', 'kasia@gmail.com', 'Zapisy na seminaria', 'study', 'announcement').lastInsertRowid);
  db.prepare("INSERT INTO links(message_id, url, kind, label) VALUES (?, 'https://forms.gle/xyz', 'gform', 'Formularz')").run(form);
  // spam z załącznikiem HTML — pomijany
  const spam = Number(ins.run('<s1@x>', 'Bank', 'bank@phish.xyz', 'Quiz z nagrodami', 'spam', null).lastInsertRowid);
  db.prepare("INSERT INTO attachments(message_id, filename, content_type, size) VALUES (?, 'x.html', 'text/html', 100)").run(spam);

  db.prepare("UPDATE messages SET kind = 'quiz' WHERE id = ?").run(quiz);
  let list = externalQuizzes();
  assert.deepEqual(list.map((q) => q.message_id).sort(), [quiz, next].sort());
  assert.equal(newExternalQuizCount(), 2);

  const key = list.find((q) => q.message_id === quiz).items[0].key;
  assert.equal(setArtifactStatus(key, { done: true }), true);
  assert.equal(newExternalQuizCount(), 1);
  assert.equal(setArtifactStatus('zly-klucz', { done: true }), false);

  db.prepare('UPDATE messages SET quiz_flag = 0 WHERE id = ?').run(next);
  db.prepare('UPDATE messages SET quiz_flag = 1 WHERE id = ?').run(form);
  list = externalQuizzes();
  assert.deepEqual(list.map((q) => q.message_id).sort(), [quiz, form].sort());
});

test('newsletter rozpoznany w prawdziwym mailu (mailparser zbiera List-* w „list”)', async () => {
  const p = await simpleParser('From: Sklep <sklep@shop.pl>\r\nList-Unsubscribe: <mailto:u@shop.pl>\r\nSubject: Promocja\r\n\r\nTylko dziś!');
  const r = scoreMessage({ headers: p.headers, fromAddr: 'sklep@shop.pl', fromName: 'Sklep', subject: p.subject, text: p.text });
  assert.equal(r.verdict, 'newsletter');
});

test('lista prowadzących: dopasowanie po imieniu, bez polskich znaków', () => {
  setSetting('teacher_names', 'Rafał, Agnieszka Wiśniewska');
  assert.equal(teacherMatch('Rafal Nowak', 'rafal.nowak@gmail.com'), 'Rafał');
  assert.equal(teacherMatch('', 'agnieszka.wisniewska@gmail.com'), 'Agnieszka Wiśniewska');
  assert.equal(teacherMatch('Agnieszka Nowak', 'an@gmail.com'), null);
  assert.equal(teacherMatch('Rafałowski Sklep', 'sklep@x.pl'), null);
  const r = scoreMessage({ headers: new Map(), fromAddr: 'rafal.nowak@gmail.com', fromName: 'Rafał Nowak', subject: 'Na zajęcia', text: 'W załączniku.' });
  assert.equal(r.verdict, 'study');
  setSetting('teacher_names', '');
});

test('serwer IMAP dobierany po adresie o2.pl', () => {
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', "const { config, mailMissing } = await import('./src/config.js'); console.log(JSON.stringify([config.imap.host, config.imap.hostFromPreset, mailMissing()]))"], {
    env: { ...process.env, IMAP_HOST: '', IMAP_USER: 'mama@o2.pl', IMAP_PASSWORD: '' },
  }).toString();
  assert.deepEqual(JSON.parse(out), ['poczta.o2.pl', true, ['IMAP_PASSWORD']]);
});
