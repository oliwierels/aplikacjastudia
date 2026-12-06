import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Baza testowa w katalogu tymczasowym; ustawienia muszą być przed importem modułów.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'studia-test-'));
process.env.UNIVERSITY_DOMAINS = 'uczelnia.edu.pl';

const { fold, ftsQuery } = await import('../src/db.js');
const { scoreMessage } = await import('../src/mail/spam.js');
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
