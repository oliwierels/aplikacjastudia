// Wyciąganie tekstu z załączników: PDF, DOCX, PPTX, ODT/ODP, TXT/MD/CSV, HTML.
import mammoth from 'mammoth';
import JSZip from 'jszip';
import sanitizeHtml from 'sanitize-html';
import { extractText, getDocumentProxy } from 'unpdf';

const MAX_TEXT = 1_500_000;

export function extOf(filename = '') {
  const m = String(filename).toLowerCase().match(/\.([a-z0-9]{1,5})$/);
  return m ? m[1] : '';
}

export function fileType(filename, contentType = '') {
  const ext = extOf(filename);
  const ct = (contentType || '').toLowerCase();
  if (ext === 'pdf' || ct === 'application/pdf') return 'pdf';
  if (ext === 'docx' || ct.includes('wordprocessingml')) return 'docx';
  if (ext === 'pptx' || ct.includes('presentationml')) return 'pptx';
  if (ext === 'xlsx' || ct.includes('spreadsheetml')) return 'xlsx';
  if (ext === 'odt' || ext === 'odp' || ct.includes('opendocument')) return 'odf';
  if (['html', 'htm'].includes(ext) || ct === 'text/html') return 'html';
  if (['txt', 'md', 'csv', 'tex', 'json'].includes(ext) || ct.startsWith('text/')) return 'text';
  if (ct.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic'].includes(ext)) return 'image';
  if (ct.startsWith('video/')) return 'video';
  if (ct.startsWith('audio/')) return 'audio';
  if (ext === 'eml' || ct === 'message/rfc822') return 'eml';
  if (['doc', 'ppt', 'xls'].includes(ext)) return 'legacy-office';
  if (['zip', 'rar', '7z'].includes(ext)) return 'archive';
  return 'other';
}

const xmlText = (xml) =>
  xml
    .replace(/<\/(a:p|text:p|text:h|w:p)>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

async function pptxText(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const slideNum = (n) => Number(n.match(/(\d+)\.xml$/)?.[1] || 0);
  const slides = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => slideNum(a) - slideNum(b));
  const parts = [];
  for (const name of slides) {
    const n = slideNum(name);
    const body = xmlText(await zip.file(name).async('string'));
    const notesFile = zip.file(`ppt/notesSlides/notesSlide${n}.xml`);
    const notes = notesFile ? xmlText(await notesFile.async('string')) : '';
    parts.push(`--- Slajd ${n} ---\n${body}${notes ? `\n[Notatki prowadzącego] ${notes}` : ''}`);
  }
  return { text: parts.join('\n\n'), pages: slides.length };
}

async function odfText(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const f = zip.file('content.xml');
  return { text: f ? xmlText(await f.async('string')) : '' };
}

// Teksty z <script>: napisy w cudzysłowach, które wyglądają na zdania (pytania, odpowiedzi, wyjaśnienia).
function scriptStrings(src) {
  const scripts = [...src.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join('\n');
  if (!scripts) return '';
  const out = [];
  const seen = new Set();
  const re = /(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g;
  let m;
  while ((m = re.exec(scripts)) && out.length < 3000) {
    const str = m[2].replace(/\\n/g, ' ').replace(/\\(["'`\\])/g, '$1').trim();
    // Pomijamy selektory, nazwy klas, adresy i krótkie identyfikatory.
    if (str.length < 4 || !/\p{L}{2,}/u.test(str) || /^[\w.#\-\[\]=:>~ ]+$/.test(str) && !/\s\p{L}/u.test(str)) continue;
    if (/^(https?:|\/|\.\/|data:)/.test(str) || /[{};]\s*$/.test(str) || /<\/?[a-z]/i.test(str)) continue;
    if (seen.has(str)) continue;
    seen.add(str);
    out.push(str);
  }
  return out.join('\n');
}

/** Zwraca { text, status, pages } — status: ok | empty | unsupported | error */
export async function extractAttachmentText(buffer, filename, contentType) {
  const type = fileType(filename, contentType);
  try {
    let out = { text: '' };
    switch (type) {
      case 'pdf': {
        const pdf = await getDocumentProxy(new Uint8Array(buffer));
        const r = await extractText(pdf, { mergePages: true });
        out = { text: String(r.text || ''), pages: r.totalPages };
        break;
      }
      case 'docx': {
        const r = await mammoth.extractRawText({ buffer });
        out = { text: r.value };
        break;
      }
      case 'pptx':
        out = await pptxText(buffer);
        break;
      case 'odf':
        out = await odfText(buffer);
        break;
      case 'text':
        out = { text: buffer.toString('utf8') };
        break;
      case 'html': {
        const src = buffer.toString('utf8');
        let text = sanitizeHtml(src, {
          allowedTags: [],
          allowedAttributes: {},
          nonTextTags: ['style', 'script', 'textarea', 'option', 'noscript', 'title', 'head'],
        })
          .replace(/[ \t]+/g, ' ')
          .replace(/\n\s*\n\s*\n+/g, '\n\n')
          .trim();
        // Artefakty z quizami trzymają pytania w kodzie JavaScript — wyciągamy z niego teksty.
        const fromScript = scriptStrings(src);
        if (fromScript) text += `\n\n[Treść z kodu artefaktu]\n${fromScript}`;
        out = { text };
        break;
      }
      default:
        return { text: null, status: 'unsupported', pages: null };
    }
    const text = (out.text || '').replace(/\u0000/g, '').trim().slice(0, MAX_TEXT);
    // PDF bez warstwy tekstowej (skan) -> "empty"; AI dostanie wtedy cały plik PDF.
    const status = text.replace(/\s/g, '').length < 40 ? 'empty' : 'ok';
    return { text: status === 'ok' ? text : null, status, pages: out.pages ?? null };
  } catch (err) {
    return { text: null, status: 'error', pages: null, error: String(err?.message || err) };
  }
}

/** Podgląd DOCX jako HTML (do czytnika). */
export async function docxToHtml(buffer) {
  const r = await mammoth.convertToHtml({ buffer });
  return sanitizeHtml(r.value, {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat(['img', 'h1', 'h2', 'sup', 'sub']),
    allowedAttributes: { a: ['href'], img: ['src', 'alt'], td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan'] },
    allowedSchemes: ['http', 'https', 'mailto', 'data'],
    transformTags: { a: sanitizeHtml.simpleTransform('a', { target: '_blank', rel: 'noopener noreferrer' }) },
  });
}
