import { api, html, icon, raw, ago, toast, toastError, popupMenu } from './ui.js';
import * as V from './views.js';
import { viewReader } from './reader.js';
import { viewQuizzes, viewQuiz, viewFlashcards } from './study.js';
import { viewAssistant, viewChat } from './assistant.js';

const app = document.getElementById('app');
const state = { me: null, status: null, cleanup: null, pollTimer: null };

// ---------- Motyw i rozmiar czcionki ----------
export const currentUser = () => state.me;

export function applyPrefs() {
  const theme = localStorage.getItem('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  document.documentElement.dataset.theme = theme;
  const size = Number(localStorage.getItem('readSize')) || 0;
  if (size) document.documentElement.style.setProperty('--read-size', `${size}px`);
  else document.documentElement.style.removeProperty('--read-size');
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
}
applyPrefs();

// ---------- Logowanie ----------
function renderLogin() {
  stopPolling();
  app.innerHTML = String(html`
    <div class="login">
      <div class="card login-card">
        <div class="brand-mark">${icon('book')}</div>
        <h1>Studia</h1>
        <p>Materiały z uczelni w jednym miejscu.</p>
        <form id="login-form">
          <label class="sr-only" for="pw">Hasło</label>
          <input class="field" id="pw" type="password" autocomplete="current-password" placeholder="Hasło" required>
          <button class="btn primary lg" type="submit">Wejdź</button>
          <div class="err" id="login-err" role="alert"></div>
        </form>
      </div>
    </div>`);
  const form = document.getElementById('login-form');
  form.querySelector('input').focus();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button');
    btn.disabled = true;
    try {
      await api('/login', { method: 'POST', body: { password: form.querySelector('input').value } });
      await boot();
    } catch (err) {
      document.getElementById('login-err').textContent = err.message;
      btn.disabled = false;
    }
  });
}

window.addEventListener('auth:required', () => {
  if (state.me) {
    state.me = null;
    renderLogin();
  }
});

// ---------- Szkielet ----------
const NAV = [
  { href: '#/', label: 'Pulpit', icon: 'home', match: /^\/?$/ },
  { href: '#/materialy', label: 'Materiały', icon: 'book', match: /^\/(materialy|m\/)/, badge: 'unread' },
  { href: '#/przedmioty', label: 'Przedmioty', icon: 'grid', match: /^\/(przedmioty|p\/)/ },
  { href: '#/terminy', label: 'Terminy', icon: 'calendar', match: /^\/terminy/, badge: 'deadlines' },
  { section: 'Nauka' },
  { href: '#/asystent', label: 'Asystent nauki', icon: 'chat', match: /^\/asystent/, accent: true },
  { href: '#/quizy', label: 'Quizy', icon: 'quiz', match: /^\/(quizy|quiz\/)/, badge: 'quizzes' },
  { href: '#/fiszki', label: 'Fiszki', icon: 'cards', match: /^\/fiszki/, badge: 'flashcards' },
  { section: 'Poczta' },
  { href: '#/ulubione', label: 'Ulubione', icon: 'star', match: /^\/ulubione/ },
  { href: '#/inne', label: 'Inne maile', icon: 'inbox', match: /^\/inne/ },
  { href: '#/odfiltrowane', label: 'Odfiltrowane', icon: 'shield', match: /^\/odfiltrowane/, badge: 'filtered' },
  { href: '#/dodaj', label: 'Dodaj materiał', icon: 'upload', match: /^\/dodaj/ },
  { href: '#/ustawienia', label: 'Ustawienia', icon: 'settings', match: /^\/ustawienia/ },
];

function renderShell() {
  app.innerHTML = String(html`
    <div class="shell">
      <aside class="sidebar">
        <a class="brand" href="#/"><span class="brand-mark">${icon('book')}</span>Studia</a>
        <nav id="nav">
          ${NAV.map((n) =>
            n.section
              ? html`<div class="nav-label">${n.section}</div>`
              : html`<a class="nav-item ${n.accent ? 'accent' : ''}" href="${n.href}" data-match="${n.match.source}">${icon(n.icon)}<span>${n.label}</span>${
                  n.badge ? html`<span class="badge hidden" data-badge="${n.badge}"></span>` : ''
                }</a>`,
          )}
        </nav>
        <div class="sidebar-foot"><div class="sync-box" id="sync-box"></div></div>
      </aside>
      <main id="main"></main>
      <nav class="tabbar" id="tabbar">
        <a href="#/" data-match="^\\/?$">${icon('home')}<span>Pulpit</span></a>
        <a href="#/materialy" data-match="^\\/(materialy|m\\/)">${icon('book')}<span>Materiały</span><span class="badge hidden" data-badge="unread"></span></a>
        <a href="#/asystent" class="tab-ai" data-match="^\\/asystent">${icon('chat')}<span>Asystent</span></a>
        <a href="#/quizy" data-match="^\\/(quizy|quiz\\/|fiszki)">${icon('quiz')}<span>Quizy</span><span class="badge hidden" data-badge="quizzes"></span></a>
        <button type="button" id="more-btn" data-match="^\\/(terminy|inne|odfiltrowane|dodaj|ustawienia|ulubione|przedmioty|p\\/)">${icon('more')}<span>Więcej</span></button>
      </nav>
    </div>`);
  document.getElementById('more-btn').addEventListener('click', (e) => {
    popupMenu(e.currentTarget, [
      { label: 'Przedmioty', icon: 'grid', action: () => (location.hash = '#/przedmioty') },
      { label: 'Terminy', icon: 'calendar', action: () => (location.hash = '#/terminy') },
      { label: 'Fiszki', icon: 'cards', action: () => (location.hash = '#/fiszki') },
      { label: 'Ulubione', icon: 'star', action: () => (location.hash = '#/ulubione') },
      { label: 'Inne maile', icon: 'inbox', action: () => (location.hash = '#/inne') },
      { label: 'Odfiltrowane', icon: 'shield', action: () => (location.hash = '#/odfiltrowane') },
      '-',
      { label: 'Dodaj materiał', icon: 'upload', action: () => (location.hash = '#/dodaj') },
      { label: 'Ustawienia', icon: 'settings', action: () => (location.hash = '#/ustawienia') },
    ]);
  });
}

function updateNav(path) {
  document.querySelectorAll('[data-match]').forEach((a) => {
    a.classList.toggle('active', new RegExp(a.dataset.match).test(path));
  });
}

function setBadge(name, n) {
  document.querySelectorAll(`[data-badge="${name}"]`).forEach((b) => {
    b.textContent = n > 99 ? '99+' : String(n || '');
    b.classList.toggle('hidden', !n);
  });
}

export function applyCounts(d) {
  if (!d) return;
  setBadge('unread', d.counts?.unread || 0);
  setBadge('flashcards', d.flashcardsDue || 0);
  setBadge('quizzes', d.externalQuizzesNew || 0);
  const soon = (d.deadlines || []).filter((x) => {
    const diff = (new Date(x.due_date) - new Date()) / 86400000;
    return diff < 3;
  }).length;
  setBadge('deadlines', soon);
  document.querySelector('[data-badge="filtered"]')?.classList.add('hidden');
}

// ---------- Status synchronizacji ----------
function renderSync(st) {
  const box = document.getElementById('sync-box');
  if (!box || !st) return;
  const { sync, queue } = st;
  let title;
  let sub;
  let busy = false;
  let err = false;
  if (!sync.configured) {
    title = 'Poczta nie połączona';
    sub = 'Zobacz Ustawienia';
  } else if (sync.running) {
    title = 'Sprawdzam pocztę…';
    sub = sync.fetched ? `Pobrano już ${sync.fetched}` : sync.stage === 'connect' ? 'Łączę ze skrzynką…' : 'To może chwilę potrwać';
    busy = true;
  } else if (sync.lastError) {
    title = 'Problem z pocztą';
    sub = 'Szczegóły w Ustawieniach';
    err = true;
  } else {
    title = 'Poczta aktualna';
    sub = `Sprawdzono ${ago(sync.last?.finished_at)}`;
  }
  if (queue.pending > 0) {
    sub = sync.running && sync.fetched ? `Pobrano ${sync.fetched} · AI porządkuje: ${queue.pending}` : `AI porządkuje: ${queue.pending}`;
    busy = true;
  }
  box.classList.toggle('error', err);
  box.innerHTML = String(html`
    <div class="txt"><strong>${title}</strong>${sub}</div>
    ${busy ? raw('<span class="spinner" aria-label="Pracuję"></span>') : ''}
    ${sync.configured && !sync.running ? html`<button class="btn icon sm ghost" id="sync-now" title="Sprawdź pocztę teraz">${icon('refresh', 'sm')}</button>` : ''}`);
  box.querySelector('#sync-now')?.addEventListener('click', syncNowClick);
}

export async function syncNowClick() {
  try {
    await api('/sync', { method: 'POST', body: {} });
    toast('Sprawdzam pocztę…');
    poll(true);
  } catch (err) {
    toastError(err);
  }
}

let lastBusy = false;
let liveSig = '';
let liveAt = 0;
async function poll(force = false) {
  clearTimeout(state.pollTimer);
  try {
    const st = await api('/status');
    state.status = st;
    renderSync(st);
    const busy = st.sync.running || st.queue.pending > 0;
    // Gdy praca w tle się skończy, odśwież pulpit/listę, żeby pokazać nowe rzeczy.
    if (lastBusy && !busy) {
      window.dispatchEvent(new CustomEvent('data:changed'));
      refreshCounts();
    } else if (busy) {
      // W trakcie długiego pobierania pokazujemy nowe rzeczy co jakiś czas, nie dopiero na końcu.
      const sig = `${st.sync.fetched || 0}|${st.queue.done || 0}`;
      if (sig !== liveSig && Date.now() - liveAt > 20000) {
        if (liveSig) {
          window.dispatchEvent(new CustomEvent('data:changed', { detail: { live: true } }));
          refreshCounts();
        }
        liveSig = sig;
        liveAt = Date.now();
      }
    }
    lastBusy = busy;
    state.pollTimer = setTimeout(poll, busy || force ? 3500 : 60000);
  } catch {
    state.pollTimer = setTimeout(poll, 60000);
  }
}
function stopPolling() {
  clearTimeout(state.pollTimer);
}

export async function refreshCounts() {
  try {
    applyCounts(await api('/dashboard'));
  } catch {
    /* ignore */
  }
}

// ---------- Router ----------
const ROUTES = [
  [/^\/?$/, V.viewDashboard],
  [/^\/materialy$/, (m, p, q) => V.viewList(m, { view: 'study', query: q })],
  [/^\/inne$/, (m, p, q) => V.viewList(m, { view: 'other', query: q })],
  [/^\/ulubione$/, (m, p, q) => V.viewList(m, { view: 'starred', query: q })],
  [/^\/odfiltrowane$/, (m, p, q) => V.viewList(m, { view: 'filtered', query: q })],
  [/^\/szukaj$/, (m, p, q) => V.viewList(m, { view: 'all', query: q })],
  [/^\/m\/(\d+)$/, (m, p) => viewReader(m, Number(p[1]))],
  [/^\/przedmioty$/, V.viewCourses],
  [/^\/p\/(\d+)$/, (m, p, q) => V.viewCourse(m, Number(p[1]), q)],
  [/^\/terminy$/, V.viewDeadlines],
  [/^\/quizy$/, (m, p, q) => viewQuizzes(m, q)],
  [/^\/asystent$/, (m, p, q) => viewAssistant(m, q)],
  [/^\/asystent\/(\d+)$/, (m, p) => viewChat(m, Number(p[1]))],
  [/^\/quiz\/(\d+)$/, (m, p) => viewQuiz(m, Number(p[1]))],
  [/^\/fiszki$/, (m) => viewFlashcards(m, null)],
  [/^\/fiszki\/(\d+)$/, (m, p) => viewFlashcards(m, Number(p[1]))],
  [/^\/dodaj$/, V.viewAdd],
  [/^\/ustawienia$/, V.viewSettings],
];

async function route() {
  if (!state.me) return;
  const hash = location.hash.replace(/^#/, '') || '/';
  const [path, qs] = hash.split('?');
  const query = new URLSearchParams(qs || '');
  if (typeof state.cleanup === 'function') state.cleanup();
  state.cleanup = null;
  document.querySelectorAll('.menu, .overlay, .viewer, .reader-progress').forEach((x) => x.remove());
  updateNav(path);
  const main = document.getElementById('main');
  window.scrollTo(0, 0);
  for (const [re, fn] of ROUTES) {
    const m = path.match(re);
    if (m) {
      main.innerHTML = '<div class="loading"><span class="spinner"></span>Ładuję…</div>';
      try {
        state.cleanup = await fn(main, m, query, state);
      } catch (err) {
        if (err.status === 401) return;
        main.innerHTML = String(html`<div class="page"><div class="empty"><div class="big">😕</div><h3>Nie udało się wczytać</h3><p>${err.message}</p>
          <button class="btn" data-reload>Odśwież</button></div></div>`);
      }
      return;
    }
  }
  main.innerHTML = String(html`<div class="page"><div class="empty"><div class="big">🧭</div><h3>Nie ma takiej strony</h3><a class="btn" href="#/">Wróć na pulpit</a></div></div>`);
}

window.addEventListener('hashchange', route);
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-reload]')) location.reload();
});

async function boot() {
  try {
    state.me = await api('/me');
  } catch (err) {
    if (err.status === 401) return renderLogin();
    app.innerHTML = String(html`<div class="login"><div class="card login-card"><h1>Brak połączenia</h1><p>${err.message}</p><button class="btn primary" data-reload>Spróbuj ponownie</button></div></div>`);
    return;
  }
  renderShell();
  poll();
  refreshCounts();
  route();
}

boot();
