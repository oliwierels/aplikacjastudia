// Pomocnicze: bezpieczne szablony HTML, API, daty po polsku, ikony, okna i powiadomienia.

export class Raw {
  constructor(s) {
    this.s = s;
  }
  toString() {
    return this.s;
  }
}
export const raw = (s) => new Raw(String(s ?? ''));
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
const renderVal = (v) => {
  if (v == null || v === false) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(renderVal).join('');
  return esc(v);
};
export function html(strings, ...vals) {
  let out = '';
  strings.forEach((s, i) => {
    out += s;
    if (i < vals.length) out += renderVal(vals[i]);
  });
  return new Raw(out);
}

// ---------- API ----------
export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}
export async function api(path, { method = 'GET', body, signal } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    signal,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* brak treści */
  }
  if (res.status === 401 && path !== '/login') {
    window.dispatchEvent(new CustomEvent('auth:required'));
  }
  if (!res.ok) throw new ApiError(data?.error || `Błąd ${res.status}`, res.status);
  return data;
}

// ---------- Daty ----------
const MONTHS_SHORT = ['sty', 'lut', 'mar', 'kwi', 'maj', 'cze', 'lip', 'sie', 'wrz', 'paź', 'lis', 'gru'];
export function plural(n, one, few, many) {
  const n10 = n % 10;
  const n100 = n % 100;
  if (n === 1) return one;
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return few;
  return many;
}
export const pl = (n, one, few, many) => `${n} ${plural(n, one, few, many)}`;

function startOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}
export function parseDay(s) {
  // "RRRR-MM-DD" jako data lokalna (bez przesunięcia strefy)
  const [y, m, d] = String(s).slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d);
}
export function dayDiff(dateStr) {
  return Math.round((startOfDay(parseDay(dateStr)) - startOfDay(new Date())) / 86400000);
}
export function relDay(dateStr) {
  const d = dayDiff(dateStr);
  if (d === 0) return 'dziś';
  if (d === 1) return 'jutro';
  if (d === 2) return 'pojutrze';
  if (d === -1) return 'wczoraj';
  if (d > 0) return d < 14 ? `za ${d} dni` : `za ${Math.round(d / 7)} tyg.`;
  return `${-d} ${plural(-d, 'dzień', 'dni', 'dni')} temu`;
}
export function fmtDate(iso, { withYear = false } = {}) {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
  if (diffDays === 0) return `dziś, ${d.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}`;
  if (diffDays === 1) return 'wczoraj';
  const sameYear = d.getFullYear() === now.getFullYear();
  return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}${!sameYear || withYear ? ` ${d.getFullYear()}` : ''}`;
}
export function fmtLong(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString('pl-PL', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}
export function ago(sqlOrIso) {
  if (!sqlOrIso) return 'nigdy';
  const iso = sqlOrIso.includes('T') ? sqlOrIso : `${sqlOrIso.replace(' ', 'T')}Z`;
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'przed chwilą';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min temu`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} godz. temu`;
  return fmtDate(iso);
}
export const monthShort = (dateStr) => MONTHS_SHORT[parseDay(dateStr).getMonth()];
export const dayNum = (dateStr) => parseDay(dateStr).getDate();

export function fmtSize(b) {
  if (!b && b !== 0) return '';
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${Math.round(b / 1024)} KB`;
  return `${(b / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}

export const KIND_LABEL = {
  material: 'Materiały',
  quiz: 'Quiz',
  assignment: 'Zadanie',
  exam: 'Zaliczenie / egzamin',
  schedule: 'Plan zajęć',
  announcement: 'Ogłoszenie',
  admin: 'Dziekanat',
  other: 'Inne',
};

// ---------- Ikony (proste kontury 24×24) ----------
const P = {
  chat: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4h0A1.5 1.5 0 0 1 4 14.5z"/><path d="M8.5 8.5h7M8.5 11.5h4.5"/>',
  copy: '<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2"/><path d="M15.5 8.5V6A2 2 0 0 0 13.5 4H6A2 2 0 0 0 4 6v7.5a2 2 0 0 0 2 2h2.5"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor"/>',
  target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1" fill="currentColor"/>',
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20h5v-6h4v6h5V9.5"/>',
  book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5"/><path d="M8 7h8M8 11h6"/>',
  folder: '<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2.2h8.4A1.5 1.5 0 0 1 21 8.7v9.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  quiz: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 1 1 3.4 2.3c-.7.3-1 .8-1 1.5v.4"/><path d="M12 16.8v.2"/>',
  cards: '<rect x="6.5" y="3.5" width="13" height="16" rx="2.2" transform="rotate(8 13 11.5)"/><rect x="3.5" y="5" width="12.5" height="15.5" rx="2.2"/>',
  filter: '<path d="M4 5h16l-6.2 7.6V19l-3.6 1.5v-7.9z"/>',
  inbox: '<path d="M3.5 13.5 6 5h12l2.5 8.5V19a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19z"/><path d="M3.5 13.5H8l1.5 2.5h5l1.5-2.5h4.5"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.6-4.5L4 8"/><path d="M4 3.5V8h4.5"/><path d="M4 13a8 8 0 0 0 14.6 4.5L20 16"/><path d="M20 20.5V16h-4.5"/>',
  star: '<path d="m12 3.2 2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 17l-5.4 2.9 1.1-6.1-4.5-4.2 6.1-.8z"/>',
  clip: '<path d="m20.5 11.5-8.2 8.2a5 5 0 0 1-7.1-7.1l8.6-8.6a3.4 3.4 0 0 1 4.8 4.8l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9"/>',
  link: '<path d="M10 14a4.5 4.5 0 0 0 6.4 0l3.2-3.2a4.5 4.5 0 0 0-6.4-6.4l-1 1"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3.2 3.2a4.5 4.5 0 0 0 6.4 6.4l1-1"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  sparkles: '<path d="M12 3.5 13.6 8a3 3 0 0 0 1.9 1.9l4.5 1.6-4.5 1.6a3 3 0 0 0-1.9 1.9L12 19.5 10.4 15a3 3 0 0 0-1.9-1.9L4 11.5 8.5 9.9A3 3 0 0 0 10.4 8z"/><path d="M19 3v3M17.5 4.5h3"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  next: '<path d="m9 5 7 7-7 7"/>',
  more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
  text: '<path d="M4 7V5h11v2M9.5 5v14M7.5 19h4"/><path d="M14 12v-1.5h7V12M17.5 10.5V19M16 19h3"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  upload: '<path d="M12 15V4M7.5 8.5 12 4l4.5 4.5"/><path d="M4 15v3.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V15"/>',
  download: '<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5"/><path d="M4 15v3.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V15"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12.5A1.5 1.5 0 0 0 8.5 21h7a1.5 1.5 0 0 0 1.5-1.5L18 7M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7"/>',
  shield: '<path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.4 7.5 9.5 4.3-1.1 7.5-4.9 7.5-9.5V6z"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2.2"/><path d="m3.5 6.5 8.5 6.5 8.5-6.5"/>',
  logout: '<path d="M15 4h3.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H15"/><path d="M10 16.5 14.5 12 10 7.5M14.5 12H4"/>',
  play: '<path d="M7 4.5v15l12-7.5z"/>',
  grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  flame: '<path d="M12 21c-3.9 0-6.5-2.6-6.5-6.2 0-3.4 2.4-5.4 3.6-8.3.4 1.6 1.4 2.8 2.6 3.4.3-2.6 1.8-5 3.8-6.4-.3 3 1.2 4.9 2.3 6.6 1 1.6 1.7 3 1.7 4.7 0 3.6-2.6 6.2-7.5 6.2z"/>',
  send: '<path d="M4 12 20 4l-6 16-2.5-6.5z"/><path d="m11.5 13.5 4-4"/>',
};
export function icon(name, cls = '') {
  return raw(`<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${P[name] || ''}</svg>`);
}

// Ikony i kolory typów plików
export const FILE_STYLE = {
  pdf: { c: '#c92a2a', t: 'PDF' },
  docx: { c: '#2b5fb4', t: 'DOC' },
  'legacy-office': { c: '#2b5fb4', t: 'DOC' },
  pptx: { c: '#c2410c', t: 'PPT' },
  xlsx: { c: '#2b8a3e', t: 'XLS' },
  odf: { c: '#0b7285', t: 'ODF' },
  image: { c: '#9c36b5', t: 'IMG' },
  text: { c: '#495057', t: 'TXT' },
  html: { c: '#2f6f5e', t: 'WWW' },
  video: { c: '#5f3dc4', t: 'VID' },
  audio: { c: '#a61e4d', t: 'MP3' },
  archive: { c: '#6b5b2e', t: 'ZIP' },
  eml: { c: '#3b5bdb', t: 'EML' },
  other: { c: '#6b7280', t: 'PLIK' },
};
export const LINK_ICON = {
  artifact: '✨', 'ai-share': '💬', gdoc: '📄', gslides: '📊', gsheet: '📈', gform: '📝', gdrive: '🗂️',
  onedrive: '☁️', teams: '👥', youtube: '▶️', zoom: '🎥', meet: '🎥', canva: '🎨', presentation: '📽️',
  quiz: '🧩', board: '📌', elearning: '🎓', usos: '🏛️', file: '📎', wiki: '📚', link: '🔗',
};
export const FEATURED_LINKS = new Set(['artifact', 'ai-share', 'gdoc', 'gslides', 'gdrive', 'onedrive', 'youtube', 'elearning', 'usos', 'presentation', 'canva', 'file', 'quiz', 'board', 'gsheet']);

// ---------- Powiadomienia i okna ----------
export function toast(msg, type = '') {
  let box = document.querySelector('.toasts');
  if (!box) {
    box = document.createElement('div');
    box.className = 'toasts';
    box.setAttribute('role', 'status');
    document.body.append(box);
  }
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  box.append(el);
  setTimeout(() => el.remove(), type === 'error' ? 6000 : 3200);
}
export const toastError = (err) => toast(err?.message || String(err), 'error');

export function modal(content, { onMount, onClose, wide = false } = {}) {
  const ov = document.createElement('div');
  ov.className = 'overlay';
  ov.innerHTML = `<div class="modal" role="dialog" aria-modal="true" ${wide ? 'style="width:min(680px,100%)"' : ''}>${content}</div>`;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    ov.remove();
    document.removeEventListener('keydown', onKey);
    onClose?.();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  ov.addEventListener('click', (e) => {
    if (e.target === ov || e.target.closest('[data-close]')) close();
  });
  document.addEventListener('keydown', onKey);
  document.body.append(ov);
  ov.querySelector('input, select, textarea, button.primary')?.focus();
  onMount?.(ov.querySelector('.modal'), close);
  return close;
}

export function confirmBox(title, text, { ok = 'Tak', danger = false } = {}) {
  return new Promise((resolve) => {
    let answer = false;
    modal(
      String(html`<h2>${title}</h2><p class="muted">${text}</p>
        <div class="actions"><button class="btn" data-close>Anuluj</button>
        <button class="btn primary ${danger ? 'danger-bg' : ''}" data-ok>${ok}</button></div>`),
      {
        onMount: (m, close) => {
          m.querySelector('[data-ok]').addEventListener('click', () => {
            answer = true;
            close();
          });
        },
        onClose: () => resolve(answer),
      },
    );
  });
}

export function popupMenu(anchor, items) {
  document.querySelectorAll('.menu').forEach((m) => m.remove());
  const menu = document.createElement('div');
  menu.className = 'menu';
  menu.innerHTML = items
    .map((it, i) =>
      it === '-'
        ? '<hr>'
        : String(html`<button data-i="${i}" class="${it.danger ? 'danger' : ''}">${it.icon ? icon(it.icon, 'sm') : ''}${it.label}</button>`),
    )
    .join('');
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  const w = menu.offsetWidth;
  menu.style.top = `${window.scrollY + r.bottom + 6}px`;
  menu.style.left = `${Math.max(8, Math.min(window.scrollX + r.right - w, window.innerWidth - w - 8))}px`;
  const off = (e) => {
    if (!menu.contains(e.target)) {
      menu.remove();
      document.removeEventListener('click', off, true);
    }
  };
  setTimeout(() => document.addEventListener('click', off, true));
  menu.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-i]');
    if (!b) return;
    menu.remove();
    document.removeEventListener('click', off, true);
    items[Number(b.dataset.i)].action();
  });
}

// Prosty Markdown dla odpowiedzi AI: akapity, listy "- ", **pogrubienia**.
export function miniMarkdown(text) {
  const blocks = String(text).trim().split(/\n{2,}/);
  return blocks
    .map((b) => {
      const lines = b.split('\n');
      if (lines.every((l) => /^\s*([-*•]|\d+[.)])\s+/.test(l))) {
        return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*([-*•]|\d+[.)])\s+/, ''))}</li>`).join('')}</ul>`;
      }
      return `<p>${lines.map(inline).join('<br>')}</p>`;
    })
    .join('');
  function inline(s) {
    return esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  }
}

// Tekst maila -> akapity z klikalnymi linkami, cytaty przygaszone.
export function textToHtml(text) {
  const linkify = (s) =>
    esc(s).replace(/https?:\/\/[^\s<>"')\]]+/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u.length > 70 ? `${u.slice(0, 67)}…` : u}</a>`);
  return String(text || '')
    .replace(/\r/g, '')
    .split(/\n{2,}/)
    .map((p) => {
      const quoted = p.split('\n').every((l) => l.startsWith('>'));
      return `<p${quoted ? ' class="quoted"' : ''}>${p.split('\n').map(linkify).join('<br>')}</p>`;
    })
    .join('');
}

export function debounce(fn, ms) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

export function coursePill(c, { link = true } = {}) {
  if (!c) return html`<span class="pill plain">Bez przedmiotu</span>`;
  const inner = html`<span>${c.emoji || '📘'}</span>${c.name}`;
  return link
    ? html`<a class="pill" style="--c:${c.color || ''}" href="#/p/${c.id}">${inner}</a>`
    : html`<span class="pill" style="--c:${c.color || ''}">${inner}</span>`;
}
