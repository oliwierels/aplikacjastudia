// Wyciąganie linków z treści maila i rozpoznawanie ich rodzaju
// (artefakty Claude, dokumenty Google, OneDrive, Teams, YouTube, platformy e-learningowe...).

const KINDS = [
  { kind: 'artifact', label: 'Artefakt Claude', test: (u) => /(^|\.)claude\.(ai|site)$/.test(u.hostname) && /artifact|\/share\//.test(u.pathname) },
  { kind: 'ai-share', label: 'Udostępniona rozmowa AI', test: (u) => /(^|\.)(chatgpt\.com|chat\.openai\.com|gemini\.google\.com|g\.co|perplexity\.ai|copilot\.microsoft\.com)$/.test(u.hostname) && /share|canvas|\/s\//.test(u.pathname) },
  { kind: 'gdoc', label: 'Dokument Google', test: (u) => u.hostname === 'docs.google.com' && u.pathname.startsWith('/document') },
  { kind: 'gslides', label: 'Prezentacja Google', test: (u) => u.hostname === 'docs.google.com' && u.pathname.startsWith('/presentation') },
  { kind: 'gsheet', label: 'Arkusz Google', test: (u) => u.hostname === 'docs.google.com' && u.pathname.startsWith('/spreadsheets') },
  { kind: 'gform', label: 'Formularz Google', test: (u) => (u.hostname === 'docs.google.com' && u.pathname.startsWith('/forms')) || u.hostname === 'forms.gle' },
  { kind: 'gdrive', label: 'Dysk Google', test: (u) => u.hostname === 'drive.google.com' },
  { kind: 'onedrive', label: 'OneDrive / SharePoint', test: (u) => /(^|\.)sharepoint\.com$|(^|\.)onedrive\.live\.com$|^1drv\.ms$/.test(u.hostname) },
  { kind: 'teams', label: 'Microsoft Teams', test: (u) => /(^|\.)teams\.(microsoft|live)\.com$/.test(u.hostname) },
  { kind: 'youtube', label: 'Film YouTube', test: (u) => /(^|\.)youtube\.com$|^youtu\.be$/.test(u.hostname) },
  { kind: 'zoom', label: 'Spotkanie Zoom', test: (u) => /(^|\.)zoom\.us$/.test(u.hostname) },
  { kind: 'meet', label: 'Google Meet', test: (u) => u.hostname === 'meet.google.com' },
  { kind: 'canva', label: 'Canva', test: (u) => /(^|\.)canva\.com$/.test(u.hostname) },
  { kind: 'presentation', label: 'Prezentacja online', test: (u) => /(^|\.)(prezi\.com|genial\.ly|view\.genial\.ly|slides\.com|pitch\.com|gamma\.app)$/.test(u.hostname) },
  { kind: 'quiz', label: 'Quiz online', test: (u) => /(^|\.)(quizlet\.com|kahoot\.it|kahoot\.com|wordwall\.net|learningapps\.org|mentimeter\.com|menti\.com)$/.test(u.hostname) },
  { kind: 'board', label: 'Tablica online', test: (u) => /(^|\.)(padlet\.com|miro\.com|jamboard\.google\.com|notion\.site|notion\.so)$/.test(u.hostname) },
  { kind: 'usos', label: 'USOSweb', test: (u) => /(^|\.)usos(web)?\./.test(u.hostname) },
  { kind: 'elearning', label: 'Platforma e-learningowa', test: (u) => /moodle|e-?learning|usos|kampus|platforma|nauczanie|pegaz|enauczanie/.test(u.hostname) },
  { kind: 'file', label: 'Plik do pobrania', test: (u) => /\.(pdf|docx?|pptx?|xlsx?|odt|odp|zip)$/i.test(u.pathname) },
  { kind: 'wiki', label: 'Wikipedia', test: (u) => /(^|\.)wikipedia\.org$/.test(u.hostname) },
];

const SKIP = [
  /unsubscribe|wypisz|optout|opt-out|manage[-_]?preferences|email-preferences/i,
  /\.(png|jpe?g|gif|webp|svg)(\?|$)/i,
  /^https?:\/\/(www\.)?(facebook|instagram|twitter|x|linkedin|tiktok)\.com\/?$/i,
  /safelinks\.protection\.outlook\.com\/?$/i,
];

// Outlook "Safe Links" opakowuje adresy: wyciągamy oryginał.
function unwrap(url) {
  try {
    const u = new URL(url);
    if (/safelinks\.protection\.outlook\.com$/.test(u.hostname) && u.searchParams.get('url')) {
      return u.searchParams.get('url');
    }
    if (u.hostname === 'www.google.com' && u.pathname === '/url' && u.searchParams.get('q')) {
      return u.searchParams.get('q');
    }
  } catch {
    /* ignore */
  }
  return url;
}

export function classifyUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  for (const k of KINDS) {
    if (k.test(u)) return { kind: k.kind, label: k.label };
  }
  return { kind: 'link', label: u.hostname.replace(/^www\./, '') };
}

export function extractLinks({ html, text }) {
  const found = new Map();
  const add = (href, anchor) => {
    if (!href) return;
    let url = unwrap(href.trim().replace(/[),.;:!?'"]+$/, ''));
    if (!/^https?:\/\//i.test(url)) return;
    if (SKIP.some((re) => re.test(url))) return;
    if (url.length > 2000) return;
    const c = classifyUrl(url);
    if (!c) return;
    if (!found.has(url)) {
      const label = anchor && anchor.length > 3 && anchor.length < 120 && !/^https?:/.test(anchor) ? anchor : c.label;
      found.set(url, { url, kind: c.kind, label });
    }
  };

  if (html) {
    const re = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(html))) {
      const anchor = m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
      add(m[1].replace(/&amp;/g, '&'), anchor);
    }
  }
  if (text) {
    const re = /https?:\/\/[^\s<>"'\]]+/gi;
    let m;
    while ((m = re.exec(text))) add(m[0]);
  }
  return [...found.values()].slice(0, 60);
}
