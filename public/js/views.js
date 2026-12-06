import {
  api, html, raw, icon, esc, fmtDate, relDay, dayDiff, dayNum, monthShort, pl, plural, ago, toast, toastError,
  modal, confirmBox, KIND_LABEL, coursePill, debounce, fmtSize,
} from './ui.js';
import { refreshCounts, syncNowClick, applyPrefs, currentUser } from './app.js';
import { startChat, MODES } from './assistant.js';

// ---------- Wspólne komponenty ----------

export function materialCard(m, { showVerdict = false } = {}) {
  const unread = !m.read_at && m.verdict === 'study';
  const progress = m.progress > 0.02 && m.progress < 0.97 ? m.progress : 0;
  const verdictLabel = { spam: 'Spam', newsletter: 'Newsletter', other: 'Inne', study: 'Studia' }[m.verdict];
  return html`
    <a class="mcard ${unread ? 'unread' : ''}" href="#/m/${m.id}">
      <div class="mcard-top">
        ${m.course ? coursePill(m.course, { link: false }) : html`<span class="pill plain">${KIND_LABEL[m.kind] || 'Wiadomość'}</span>`}
        ${m.course && m.kind && m.kind !== 'material' ? html`<span>${KIND_LABEL[m.kind]}</span>` : ''}
        ${showVerdict ? html`<span class="tag">${verdictLabel}</span>` : ''}
        <time datetime="${m.date}">${fmtDate(m.date)}</time>
      </div>
      <h3>${m.title || m.subject}</h3>
      ${m.summary ? html`<p>${m.summary}</p>` : m.ai_status === 'pending' || m.ai_status === 'working' ? html`<p class="muted">✨ AI przygotowuje streszczenie…</p>` : ''}
      <div class="mcard-meta">
        ${m.attachment_count ? html`<span title="Załączniki">${icon('clip', 'sm')}${m.attachment_count}</span>` : ''}
        ${m.link_count ? html`<span title="Linki">${icon('link', 'sm')}${m.link_count}</span>` : ''}
        ${m.quiz_count ? html`<span title="Quizy">${icon('quiz', 'sm')}${m.quiz_count}</span>` : ''}
        ${m.starred ? html`<span style="color:var(--gold)">★</span>` : ''}
        <span class="from">${m.from_name || m.from_addr || ''}</span>
      </div>
      ${progress ? html`<div class="progress"><i style="width:${Math.round(progress * 100)}%"></i></div>` : ''}
    </a>`;
}

export function deadlineRow(d, { showCourse = true } = {}) {
  const diff = dayDiff(d.due_date);
  const cls = d.done ? 'done' : diff < 0 ? 'overdue' : diff <= 3 ? 'soon' : '';
  return html`
    <div class="dl ${cls}" data-dl="${d.id}">
      <div class="dl-date"><span class="d">${dayNum(d.due_date)}</span><span class="m">${monthShort(d.due_date)}</span></div>
      <div class="dl-body">
        <div class="dl-title">${d.title}</div>
        <div class="dl-meta">
          <span class="rel">${relDay(d.due_date)}${d.due_time ? `, ${d.due_time}` : ''}</span>
          ${showCourse && d.course_name ? html`<span class="pill" style="--c:${d.course_color}">${d.course_emoji || ''} ${d.course_name}</span>` : ''}
          ${d.message_id ? html`<a href="#/m/${d.message_id}" style="color:var(--accent)">zobacz mail</a>` : ''}
        </div>
      </div>
      <button class="check ${d.done ? 'on' : ''}" data-done="${d.id}" title="${d.done ? 'Oznacz jako niezrobione' : 'Zrobione!'}" aria-pressed="${d.done ? 'true' : 'false'}">${icon('check')}</button>
    </div>`;
}

export function bindDeadlineChecks(root, after) {
  root.querySelectorAll('[data-done]').forEach((b) =>
    b.addEventListener('click', async (e) => {
      e.preventDefault();
      const on = !b.classList.contains('on');
      b.classList.toggle('on', on);
      b.closest('.dl')?.classList.toggle('done', on);
      try {
        await api(`/deadlines/${b.dataset.done}`, { method: 'PATCH', body: { done: on } });
        if (on) toast('Zrobione! 🎉');
        refreshCounts();
        after?.();
      } catch (err) {
        toastError(err);
      }
    }),
  );
}

function topbar(title, sub = '', { search = true, q = '' } = {}) {
  return html`
    <div class="topbar">
      <h1>${title}${sub ? html`<span class="sub">${sub}</span>` : ''}</h1>
      ${search ? html`<form class="search" data-search>${icon('search', 'sm')}<input type="search" name="q" value="${q}" placeholder="Szukaj w materiałach…" aria-label="Szukaj"></form>` : ''}
    </div>`;
}

function bindSearch(root) {
  root.querySelector('[data-search]')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = e.target.q.value.trim();
    if (q) location.hash = `#/szukaj?q=${encodeURIComponent(q)}`;
  });
}

function greeting() {
  const h = new Date().getHours();
  if (h < 5) return 'Dobranoc';
  if (h < 12) return 'Dzień dobry';
  if (h < 18) return 'Miłego popołudnia';
  return 'Dobry wieczór';
}

// ---------- Pulpit ----------

export async function viewDashboard(main) {
  const render = async () => {
    const d = await api('/dashboard');
    const name = d.name ? `, ${d.name}` : '';
    const todayRaw = new Date().toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long' });
    const today = todayRaw.charAt(0).toUpperCase() + todayRaw.slice(1);
    const upcomingWeek = d.deadlines.filter((x) => dayDiff(x.due_date) >= 0 && dayDiff(x.due_date) <= 7).length;
    const overdue = d.deadlines.filter((x) => dayDiff(x.due_date) < 0).length;
    const leadParts = [];
    if (d.counts.unread) leadParts.push(`${pl(d.counts.unread, 'nowy materiał', 'nowe materiały', 'nowych materiałów')} do przeczytania`);
    if (upcomingWeek) leadParts.push(`${pl(upcomingWeek, 'termin', 'terminy', 'terminów')} w najbliższym tygodniu`);
    if (overdue) leadParts.push(`${pl(overdue, 'zaległy termin', 'zaległe terminy', 'zaległych terminów')}`);
    const lead = leadParts.length ? `Masz ${leadParts.join(', ')}.` : 'Wszystko na bieżąco. Może krótka powtórka?';

    main.innerHTML = String(html`
      <div class="page">
        <div class="hero">
          <div>
            <div class="date">${today}</div>
            <h1>${greeting()}${name}!</h1>
            <p class="lead">${lead}</p>
          </div>
          <form class="search" data-search>${icon('search', 'sm')}<input type="search" name="q" placeholder="Szukaj w materiałach…" aria-label="Szukaj"></form>
        </div>

        ${!d.mailConfigured || !d.aiEnabled ? setupNotice(d) : ''}
        ${d.storageEphemeral ? html`<div class="notice warn" style="margin-top:22px">${icon('shield')}<div><strong>Dane nie są trwale zapisane.</strong> Aplikacja na Railway nie ma podpiętego wolumenu, więc po każdej aktualizacji baza znika i poczta jest pobierana od nowa. W Railway dodaj <b>Volume</b> do tej usługi z ścieżką <b>/data</b> (instrukcja w README).</div></div>` : ''}
        ${d.mailConfigured && d.sync?.last?.error ? html`<div class="notice warn" style="margin-top:22px">${icon('mail')}<div><strong>Nie udało się sprawdzić poczty.</strong> ${d.sync.last.error}<div class="btn-row" style="margin-top:10px"><button class="btn sm" data-sync>${icon('refresh', 'sm')}Spróbuj ponownie</button><a class="btn sm ghost" href="#/ustawienia">Szczegóły</a></div></div></div>` : ''}
        ${d.mailConfigured && d.sync?.running && !d.recent.length ? html`<div class="notice" style="margin-top:22px"><span class="spinner"></span><div><strong>Pobieram pocztę…</strong> Za chwilę pojawią się tu materiały. Pierwsze pobranie może potrwać kilka minut.</div></div>` : ''}

        <div class="stats">
          <a class="card stat" href="#/materialy"><span class="ico">${icon('book')}</span><span class="num">${d.counts.unread || 0}</span><span class="lbl">${plural(d.counts.unread || 0, 'nowy materiał', 'nowe materiały', 'nowych materiałów')}</span></a>
          <a class="card stat" href="#/terminy"><span class="ico">${icon('calendar')}</span><span class="num">${upcomingWeek}</span><span class="lbl">${plural(upcomingWeek, 'termin', 'terminy', 'terminów')} w tym tygodniu</span></a>
          <a class="card stat" href="#/fiszki"><span class="ico">${icon('cards')}</span><span class="num">${d.flashcardsDue}</span><span class="lbl">fiszek do powtórki</span></a>
          <a class="card stat" href="#/quizy"><span class="ico">${icon('flame')}</span><span class="num">${d.quiz.attempts ? `${Math.round((d.quiz.avg || 0) * 100)}%` : '—'}</span><span class="lbl">${d.quiz.attempts ? `średnio w ${pl(d.quiz.attempts, 'quizie', 'quizach', 'quizach')} (30 dni)` : 'zrób pierwszy quiz'}</span></a>
        </div>

        <div class="section ${d.externalQuizzes?.length ? 'two-col' : ''}">
          ${aiCard(d)}
          ${d.externalQuizzes?.length ? html`
            <div>
              <div class="section-head"><h2>Quizy od prowadzących</h2><a href="#/quizy">${d.externalQuizzesNew ? `${d.externalQuizzesNew} do zrobienia →` : 'Wszystkie →'}</a></div>
              <div class="list">${d.externalQuizzes.map((q) => {
                const todo = q.items.some((i) => !i.done_at);
                return html`<a class="card xq-mini" href="#/quizy"><span class="xq-ico">${todo ? '🎯' : '✅'}</span><span class="body"><h3>${q.title}</h3><p>${q.from_name || q.from_addr} · ${relDay(String(q.date).slice(0, 10))}</p></span>${todo ? html`<span class="badge">Nowy</span>` : ''}</a>`;
              })}</div>
            </div>` : ''}
        </div>

        ${d.continueReading.length ? html`
          <div class="section">
            <div class="section-head"><h2>Kontynuuj czytanie</h2></div>
            <div class="grid">${d.continueReading.map((m) => materialCard(m))}</div>
          </div>` : ''}

        <div class="two-col section">
          <div>
            <div class="section-head"><h2>Nowe materiały</h2><a href="#/materialy">Wszystkie →</a></div>
            ${d.recent.length
              ? html`<div class="list">${d.recent.map((m) => materialCard(m))}</div>`
              : html`<div class="card empty"><div class="big">📭</div><h3>Jeszcze pusto</h3><p>${d.mailConfigured ? 'Materiały pojawią się tu po sprawdzeniu poczty.' : 'Połącz skrzynkę albo dodaj materiał ręcznie.'}</p>
                  <div class="btn-row" style="justify-content:center">${d.mailConfigured ? html`<button class="btn primary" data-sync>${icon('refresh', 'sm')}Sprawdź pocztę</button>` : ''}<a class="btn" href="#/dodaj">${icon('upload', 'sm')}Dodaj materiał</a></div></div>`}
          </div>
          <div>
            <div class="section-head"><h2>Najbliższe terminy</h2><a href="#/terminy">Wszystkie →</a></div>
            <div class="card dl-list" id="dash-dl">
              ${d.deadlines.length ? d.deadlines.map((x) => deadlineRow(x)) : html`<div class="empty" style="padding:30px 16px"><div class="big">🌿</div><p>Brak terminów na horyzoncie.</p></div>`}
            </div>
            ${d.courses.length ? html`
              <div class="section-head" style="margin-top:30px"><h2>Przedmioty</h2><a href="#/przedmioty">Wszystkie →</a></div>
              <div class="chips">${d.courses.map((c) => html`<a class="pill" style="--c:${c.color};padding:7px 13px 7px 10px;font-size:14px" href="#/p/${c.id}">${c.emoji} ${c.name}${c.unread ? html` <b>· ${c.unread}</b>` : ''}</a>`)}</div>` : ''}
          </div>
        </div>
      </div>`);
    bindSearch(main);
    bindDeadlineChecks(main);
    bindAiCard(main);
    main.querySelectorAll('[data-sync]').forEach((b) => b.addEventListener('click', syncNowClick));
  };
  await render();
  const onChange = (e) => {
    if (e?.detail?.live && userBusy(main)) return;
    render().catch(() => {});
  };
  window.addEventListener('data:changed', onChange);
  return () => window.removeEventListener('data:changed', onChange);
}

/** Czy ktoś właśnie coś wpisuje — wtedy nie przerysowujemy widoku w tle. */
function userBusy(root) {
  const a = document.activeElement;
  if (a && root.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return true;
  return [...root.querySelectorAll('input[type=text],input[type=search],input:not([type]),textarea')].some((el) => el.value.trim());
}

function aiCard(d) {
  if (!d.aiEnabled) {
    return html`<div class="card ai-card"><div class="ask-head"><span class="ai-ico">${icon('sparkles')}</span><div><h3>Asystent nauki</h3><p>Włączy się po dodaniu klucza ANTHROPIC_API_KEY w Railway.</p></div></div></div>`;
  }
  return html`
    <div class="card ai-card">
      <div class="ask-head"><span class="ai-ico">${icon('sparkles')}</span><div><h3>Asystent nauki</h3><p>Zna wszystkie Twoje materiały. Zapytaj, ucz się albo daj się przepytać.</p></div></div>
      <form class="composer" data-ai-ask>
        <textarea class="field" name="q" rows="1" placeholder="Zapytaj o cokolwiek z materiałów…" aria-label="Pytanie do asystenta"></textarea>
        <button class="btn primary send" type="submit" title="Zapytaj">${icon('send')}</button>
      </form>
      <div class="chips">
        <button type="button" class="chip" data-ai-mode="exam" data-ai-text="Przepytaj mnie przed najbliższym kolokwium">${MODES.exam.emoji} Przepytaj mnie</button>
        <button type="button" class="chip" data-ai-mode="learn" data-ai-text="Wytłumacz mi najważniejsze tematy z ostatnich zajęć">${MODES.learn.emoji} Ucz mnie</button>
        <button type="button" class="chip" data-ai-mode="ask" data-ai-text="Co mam do zrobienia w tym tygodniu?">📅 Co w tym tygodniu?</button>
      </div>
      ${d.chats?.length ? html`
        <div class="recent-chats">
          ${d.chats.map((c) => html`<a href="#/asystent/${c.id}"><span>${MODES[c.mode]?.emoji || '💬'}</span><span>${c.title}</span><span class="muted" style="font-size:12.5px">${ago(c.updated_at)}</span></a>`)}
          <a href="#/asystent" style="color:var(--accent);font-weight:550"><span>→</span><span>Wszystkie rozmowy</span></a>
        </div>` : ''}
    </div>`;
}

function bindAiCard(main) {
  const form = main.querySelector('[data-ai-ask]');
  if (!form) return;
  const ta = form.querySelector('textarea');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = ta.value.trim();
    if (!text) return ta.focus();
    startChat({ mode: 'ask', text });
  });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  main.querySelectorAll('[data-ai-mode]').forEach((b) =>
    b.addEventListener('click', () => startChat({ mode: b.dataset.aiMode, text: b.dataset.aiText })),
  );
}

function setupNotice(d) {
  const items = [];
  if (!d.mailConfigured) items.push(`połącz skrzynkę pocztową — w Railway brakuje: ${(d.mailMissing || ['IMAP_…']).join(', ')}`);
  if (!d.aiEnabled) items.push('dodaj klucz ANTHROPIC_API_KEY, żeby włączyć streszczenia, porządkowanie i quizy');
  return html`<div class="notice warn" style="margin-top:22px">${icon('settings')}<div><strong>Prawie gotowe.</strong> Żeby wszystko działało: ${items.join('; ')}. Szczegóły w <a href="#/ustawienia" style="text-decoration:underline">Ustawieniach</a>.</div></div>`;
}

// ---------- Lista materiałów / wyszukiwanie / filtry ----------

const VIEW_TITLES = {
  study: ['Materiały', 'Wszystko, co przyszło z uczelni — uporządkowane.'],
  other: ['Inne maile', 'Prawdziwe wiadomości, które nie dotyczą nauki.'],
  starred: ['Ulubione', 'Materiały oznaczone gwiazdką.'],
  filtered: ['Odfiltrowane', 'Spam i newslettery. Jeśli coś trafiło tu przez pomyłkę, przywróć to jednym kliknięciem.'],
  all: ['Wyniki wyszukiwania', ''],
};

export async function viewList(main, { view, query }) {
  const q = query.get('q') || '';
  const course = query.get('kurs') || '';
  const kind = query.get('rodzaj') || '';
  const unread = query.get('nowe') === '1';
  const [title, sub] = VIEW_TITLES[view];
  const courses = view === 'study' ? await api('/courses') : [];
  let offset = 0;
  const pageSize = 30;

  main.innerHTML = String(html`
    <div class="page">
      ${topbar(title, view === 'all' ? `„${q}”` : sub, { q })}
      ${view === 'study' ? html`
        <div class="filters">
          <select class="field" id="f-course" aria-label="Przedmiot">
            <option value="">Wszystkie przedmioty</option>
            ${courses.map((c) => html`<option value="${c.id}" ${String(c.id) === course ? raw('selected') : ''}>${c.emoji} ${c.name}</option>`)}
          </select>
          <div class="chips">
            ${[['', 'Wszystko'], ['material', 'Materiały'], ['assignment', 'Zadania'], ['exam', 'Zaliczenia'], ['schedule', 'Plan'], ['announcement', 'Ogłoszenia']].map(
              ([k, l]) => html`<button class="chip ${kind === k ? 'active' : ''}" data-kind="${k}">${l}</button>`,
            )}
            <button class="chip ${unread ? 'active' : ''}" data-unread>Tylko nowe</button>
          </div>
          <span style="flex:1"></span>
          <button class="btn sm ghost" id="read-all">${icon('check', 'sm')}Oznacz wszystkie jako przeczytane</button>
        </div>` : ''}
      <div id="items" class="${view === 'filtered' ? 'list' : 'grid'}"></div>
      <div class="load-more hidden" id="more"><button class="btn">Pokaż więcej</button></div>
    </div>`);
  bindSearch(main);

  const setQuery = (patch) => {
    const p = new URLSearchParams(query);
    for (const [k, v] of Object.entries(patch)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    location.hash = `#/materialy${p.toString() ? `?${p}` : ''}`;
  };
  main.querySelector('#f-course')?.addEventListener('change', (e) => setQuery({ kurs: e.target.value }));
  main.querySelectorAll('[data-kind]').forEach((b) => b.addEventListener('click', () => setQuery({ rodzaj: b.dataset.kind })));
  main.querySelector('[data-unread]')?.addEventListener('click', () => setQuery({ nowe: unread ? '' : '1' }));
  main.querySelector('#read-all')?.addEventListener('click', async () => {
    await api('/messages/read-all', { method: 'POST', body: { course_id: course || null } });
    toast('Oznaczono jako przeczytane');
    refreshCounts();
    load(true);
  });

  const box = main.querySelector('#items');
  const more = main.querySelector('#more');
  async function load(reset = false) {
    if (reset) offset = 0;
    const p = new URLSearchParams({ view, limit: pageSize, offset });
    if (q) p.set('q', q);
    if (course) p.set('course', course);
    if (kind) p.set('kind', kind);
    if (unread) p.set('unread', '1');
    const { items, total } = await api(`/messages?${p}`);
    const htmlItems = view === 'filtered' ? items.map(filteredRow) : items.map((m) => materialCard(m, { showVerdict: view === 'all' }));
    if (reset) box.innerHTML = '';
    if (!items.length && offset === 0) {
      box.className = '';
      box.innerHTML = String(emptyFor(view, q));
    } else {
      box.insertAdjacentHTML('beforeend', htmlItems.map(String).join(''));
    }
    offset += items.length;
    more.classList.toggle('hidden', offset >= total);
    if (view === 'filtered') bindFiltered(box);
  }
  more.querySelector('button').addEventListener('click', () => load());
  await load();
  const onChange = (e) => {
    if (e?.detail?.live && (userBusy(main) || window.scrollY > 300)) return;
    load(true).catch(() => {});
  };
  window.addEventListener('data:changed', onChange);
  return () => window.removeEventListener('data:changed', onChange);
}

function emptyFor(view, q) {
  const e = {
    study: ['📭', 'Brak materiałów', 'Gdy przyjdą maile z uczelni, pojawią się tutaj.'],
    other: ['📬', 'Pusto', 'Tu trafiają maile niezwiązane z nauką.'],
    starred: ['⭐', 'Nic tu jeszcze nie ma', 'Oznacz ważny materiał gwiazdką, żeby mieć go pod ręką.'],
    filtered: ['🛡️', 'Czysto!', 'Żadnego spamu ani newsletterów.'],
    all: ['🔎', 'Nic nie znaleziono', `Brak wyników dla „${q}”. Spróbuj innego słowa.`],
  }[view];
  return html`<div class="empty"><div class="big">${e[0]}</div><h3>${e[1]}</h3><p>${e[2]}</p></div>`;
}

function filteredRow(m) {
  return html`
    <div class="card row-item" data-row="${m.id}">
      <span class="badge ${m.verdict === 'spam' ? 'warn' : 'soft'}">${m.verdict === 'spam' ? 'Spam' : 'Newsletter'}</span>
      <div class="body">
        <h3><a href="#/m/${m.id}">${m.subject}</a></h3>
        <p>${m.from_name || ''} &lt;${m.from_addr}&gt; · ${fmtDate(m.date)}${m.verdict_reason ? html` · <i>${m.verdict_reason}</i>` : ''}</p>
      </div>
      <div class="btn-row">
        <button class="btn sm" data-restore="${m.id}" data-v="study">To materiał</button>
        <button class="btn sm ghost" data-restore="${m.id}" data-v="other">Inne</button>
      </div>
    </div>`;
}

function bindFiltered(box) {
  box.querySelectorAll('[data-restore]').forEach((b) => {
    if (b.dataset.bound) return;
    b.dataset.bound = '1';
    b.addEventListener('click', async () => {
      try {
        await api(`/messages/${b.dataset.restore}`, { method: 'PATCH', body: { verdict: b.dataset.v } });
        b.closest('[data-row]').remove();
        toast(b.dataset.v === 'study' ? 'Przeniesiono do materiałów' : 'Przeniesiono do innych maili');
        refreshCounts();
      } catch (err) {
        toastError(err);
      }
    });
  });
}

// ---------- Przedmioty ----------

export async function viewCourses(main) {
  const courses = await api('/courses');
  main.innerHTML = String(html`
    <div class="page">
      ${topbar('Przedmioty', 'AI samo rozpoznaje przedmiot każdego maila. Możesz zmienić nazwę, emoji albo połączyć duplikaty.')}
      ${courses.length
        ? html`<div class="grid tight">${courses.map(
            (c) => html`
            <a class="card ccard" style="--c:${c.color}" href="#/p/${c.id}">
              <div class="emoji">${c.emoji}</div>
              <h3>${c.name}</h3>
              <div class="meta">
                <span>${pl(c.materials, 'materiał', 'materiały', 'materiałów')}</span>
                ${c.unread ? html`<span class="badge">${c.unread} nowe</span>` : ''}
                ${c.upcoming ? html`<span class="badge warn">${pl(c.upcoming, 'termin', 'terminy', 'terminów')}</span>` : ''}
                ${c.quizzes ? html`<span>· ${pl(c.quizzes, 'quiz', 'quizy', 'quizów')}</span>` : ''}
              </div>
              ${c.last_date ? html`<div class="muted" style="font-size:13px">Ostatnio: ${fmtDate(c.last_date)}</div>` : ''}
            </a>`,
          )}</div>`
        : html`<div class="empty"><div class="big">🗂️</div><h3>Jeszcze brak przedmiotów</h3><p>Przedmioty utworzą się same, gdy AI przeczyta pierwsze maile z uczelni.</p></div>`}
    </div>`);
  bindSearch(main);
}

export async function viewCourse(main, id, query) {
  const tab = query.get('tab') || 'materialy';
  const [c, all, list] = await Promise.all([
    api(`/courses/${id}`),
    api('/courses'),
    api(`/messages?view=study&course=${id}&limit=100`),
  ]);
  const others = all.filter((x) => x.id !== id);
  const stats = all.find((x) => x.id === id) || {};

  main.innerHTML = String(html`
    <div class="page">
      <a class="back" href="#/przedmioty">${icon('back', 'sm')}Przedmioty</a>
      <div class="course-head" style="--c:${c.color}">
        <div class="emoji">${c.emoji}</div>
        <div style="flex:1;min-width:220px">
          <h1>${c.name}</h1>
          <div class="muted">${pl(stats.materials || 0, 'materiał', 'materiały', 'materiałów')}${stats.unread ? ` · ${stats.unread} nowe` : ''}${stats.upcoming ? ` · ${pl(stats.upcoming, 'nadchodzący termin', 'nadchodzące terminy', 'nadchodzących terminów')}` : ''}</div>
        </div>
        <div class="btn-row">
          ${currentUser()?.aiEnabled !== false ? html`
            <button class="btn primary" id="course-exam">${icon('target', 'sm')}Przepytaj mnie</button>
            <button class="btn" id="course-learn">${icon('chat', 'sm')}Ucz się z asystentem</button>` : ''}
          <button class="btn" id="course-quiz">${icon('sparkles', 'sm')}Quiz z przedmiotu</button>
          <button class="btn icon" id="course-edit" title="Edytuj przedmiot">${icon('edit')}</button>
        </div>
      </div>
      <div class="tabs" role="tablist">
        ${[['materialy', `Materiały (${list.total})`], ['terminy', `Terminy (${c.deadlines.length})`], ['quizy', `Quizy (${c.quizzes.length})`]].map(
          ([k, l]) => html`<a class="tab ${tab === k ? 'active' : ''}" href="#/p/${id}?tab=${k}" role="tab">${l}</a>`,
        )}
      </div>
      <div id="tab-body">
        ${tab === 'materialy'
          ? list.items.length
            ? html`<div class="grid">${list.items.map((m) => materialCard(m))}</div>`
            : html`<div class="empty"><div class="big">📭</div><p>Brak materiałów.</p></div>`
          : ''}
        ${tab === 'terminy'
          ? c.deadlines.length
            ? html`<div class="card dl-list">${c.deadlines.map((d) => deadlineRow({ ...d, course_name: null }, { showCourse: false }))}</div>`
            : html`<div class="empty"><div class="big">🌿</div><p>Brak terminów dla tego przedmiotu.</p></div>`
          : ''}
        ${tab === 'quizy'
          ? c.quizzes.length
            ? html`<div class="list">${c.quizzes.map(quizRowSimple)}</div>`
            : html`<div class="empty"><div class="big">🧩</div><p>Nie ma jeszcze quizów. Kliknij „Quiz z całego przedmiotu”.</p></div>`
          : ''}
      </div>
    </div>`);
  bindDeadlineChecks(main);

  main.querySelector('#course-quiz').addEventListener('click', () => quizDialog({ endpoint: `/courses/${id}/quiz`, defaultQuestions: 15, title: `Quiz: ${c.name}` }));
  main.querySelector('#course-edit').addEventListener('click', () => editCourse(c, others));
  main.querySelector('#course-exam')?.addEventListener('click', () => startChat({ mode: 'exam', courseId: id, text: `Przepytaj mnie z przedmiotu ${c.name}.` }));
  main.querySelector('#course-learn')?.addEventListener('click', () => (location.hash = `#/asystent?tryb=learn&przedmiot=${id}`));
}

function quizRowSimple(q) {
  return html`
    <a class="card row-item" href="#/quiz/${q.id}">
      <span style="font-size:26px">🧩</span>
      <div class="body"><h3>${q.title}</h3><p>${pl(q.question_count, 'pytanie', 'pytania', 'pytań')} · ${pl(q.flashcard_count, 'fiszka', 'fiszki', 'fiszek')} · ${fmtDate(q.created_at)}</p></div>
      ${q.best != null ? html`<span class="badge ${q.best >= 0.8 ? '' : 'soft'}">${Math.round(q.best * 100)}%</span>` : ''}
    </a>`;
}

function editCourse(c, others) {
  const EMOJI = ['📘', '📗', '📙', '📕', '📓', '🧪', '🧮', '🧠', '🗺️', '⚖️', '💡', '🎓', '🩺', '💻', '🎨', '🌍', '📜', '🗣️', '👶', '💶'];
  const COLORS = ['#2f6f5e', '#3b5bdb', '#c2410c', '#9c36b5', '#0b7285', '#b8860b', '#c92a2a', '#5f3dc4', '#2b8a3e', '#a61e4d'];
  modal(
    String(html`
      <h2>Edytuj przedmiot</h2>
      <label class="lbl" for="c-name">Nazwa</label>
      <input class="field" id="c-name" value="${c.name}">
      <label class="lbl">Ikona</label>
      <div class="chips" id="c-emoji">${EMOJI.map((e) => html`<button class="chip ${e === c.emoji ? 'active' : ''}" data-e="${e}" type="button">${e}</button>`)}</div>
      <label class="lbl">Kolor</label>
      <div class="chips" id="c-color">${COLORS.map((col) => html`<button type="button" class="chip ${col === c.color ? 'active' : ''}" data-c="${col}" style="width:34px;height:34px;padding:0;background:${col};border-color:${col}" aria-label="${col}"></button>`)}</div>
      ${others.length ? html`
        <label class="lbl" for="c-merge">Połącz z innym przedmiotem (np. duplikat)</label>
        <div style="display:flex;gap:8px"><select class="field" id="c-merge"><option value="">— wybierz —</option>${others.map((o) => html`<option value="${o.id}">${o.emoji} ${o.name}</option>`)}</select>
        <button class="btn" id="c-merge-btn" type="button">Połącz</button></div>` : ''}
      <div class="actions" style="justify-content:space-between">
        <button class="btn ghost danger" id="c-del" type="button">${icon('trash', 'sm')}Usuń</button>
        <div class="btn-row"><button class="btn" data-close>Anuluj</button><button class="btn primary" id="c-save">Zapisz</button></div>
      </div>`),
    {
      onMount: (m, close) => {
        let emoji = c.emoji;
        let color = c.color;
        m.querySelectorAll('[data-e]').forEach((b) => b.addEventListener('click', () => {
          emoji = b.dataset.e;
          m.querySelectorAll('[data-e]').forEach((x) => x.classList.toggle('active', x === b));
        }));
        m.querySelectorAll('[data-c]').forEach((b) => b.addEventListener('click', () => {
          color = b.dataset.c;
          m.querySelectorAll('[data-c]').forEach((x) => x.classList.toggle('active', x === b));
        }));
        m.querySelector('#c-save').addEventListener('click', async () => {
          try {
            await api(`/courses/${c.id}`, { method: 'PATCH', body: { name: m.querySelector('#c-name').value, emoji, color } });
            close();
            toast('Zapisano');
            window.dispatchEvent(new HashChangeEvent('hashchange'));
          } catch (err) {
            toastError(err);
          }
        });
        m.querySelector('#c-merge-btn')?.addEventListener('click', async () => {
          const into = m.querySelector('#c-merge').value;
          if (!into) return;
          await api(`/courses/${c.id}/merge`, { method: 'POST', body: { into: Number(into) } });
          close();
          toast('Połączono przedmioty');
          location.hash = `#/p/${into}`;
        });
        m.querySelector('#c-del').addEventListener('click', async () => {
          close();
          if (await confirmBox('Usunąć przedmiot?', 'Materiały zostaną, tylko bez przypisanego przedmiotu.', { ok: 'Usuń', danger: true })) {
            await api(`/courses/${c.id}`, { method: 'DELETE' });
            location.hash = '#/przedmioty';
          }
        });
      },
    },
  );
}

/** Okno "zrób quiz" — wspólne dla materiału i przedmiotu. */
export function quizDialog({ endpoint, defaultQuestions = 10, title = 'Nowy quiz' }) {
  modal(
    String(html`
      <h2>${title}</h2>
      <p class="muted">AI przygotuje pytania z odpowiedziami i fiszki na podstawie materiałów. Trwa to zwykle do minuty.</p>
      <label class="lbl">Liczba pytań</label>
      <div class="seg" id="q-n">${[5, 10, 15, 20].map((n) => html`<button type="button" data-n="${n}" class="${n === defaultQuestions || (defaultQuestions === 15 && n === 15) ? 'active' : ''}">${n}</button>`)}</div>
      <label class="lbl" for="q-focus">Na czym się skupić? <span class="muted">(opcjonalnie)</span></label>
      <input class="field" id="q-focus" placeholder="np. definicje, teorie, daty…">
      <div class="actions"><button class="btn" data-close>Anuluj</button><button class="btn primary" id="q-go">${icon('sparkles', 'sm')}Utwórz quiz</button></div>`),
    {
      onMount: (m, close) => {
        let n = defaultQuestions;
        m.querySelectorAll('[data-n]').forEach((b) => b.addEventListener('click', () => {
          n = Number(b.dataset.n);
          m.querySelectorAll('[data-n]').forEach((x) => x.classList.toggle('active', x === b));
        }));
        m.querySelector('#q-go').addEventListener('click', async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          btn.innerHTML = '<span class="spinner"></span>Przygotowuję pytania…';
          try {
            const r = await api(endpoint, { method: 'POST', body: { questions: n, focus: m.querySelector('#q-focus').value } });
            close();
            location.hash = `#/quiz/${r.id}`;
          } catch (err) {
            toastError(err);
            btn.disabled = false;
            btn.innerHTML = `${icon('sparkles', 'sm')}Spróbuj ponownie`;
          }
        });
      },
    },
  );
}

// ---------- Terminy ----------

export async function viewDeadlines(main) {
  const [rows, courses] = await Promise.all([api('/deadlines'), api('/courses')]);
  const open = rows.filter((d) => !d.done);
  const groups = [
    ['Zaległe', open.filter((d) => dayDiff(d.due_date) < 0)],
    ['Dziś i jutro', open.filter((d) => dayDiff(d.due_date) >= 0 && dayDiff(d.due_date) <= 1)],
    ['W tym tygodniu', open.filter((d) => dayDiff(d.due_date) > 1 && dayDiff(d.due_date) <= 7)],
    ['Później', open.filter((d) => dayDiff(d.due_date) > 7)],
  ].filter(([, l]) => l.length);
  const done = rows.filter((d) => d.done).slice(-30).reverse();

  main.innerHTML = String(html`
    <div class="page narrow">
      ${topbar('Terminy', 'Kolokwia, oddanie prac, egzaminy — wyłapane z maili. Możesz też dodać własne.', { search: false })}
      <div class="btn-row" style="margin-bottom:22px"><button class="btn primary" id="add-dl">${icon('plus', 'sm')}Dodaj termin</button></div>
      ${groups.length
        ? groups.map(([label, list]) => html`<div class="section" style="margin-top:22px"><div class="section-head"><h2>${label}</h2><span class="muted">${list.length}</span></div><div class="card dl-list">${list.map((d) => deadlineRow(d))}</div></div>`)
        : html`<div class="card empty"><div class="big">🌿</div><h3>Nic nie goni</h3><p>Nie ma żadnych otwartych terminów.</p></div>`}
      ${done.length ? html`<details class="section"><summary class="muted" style="cursor:pointer;font-weight:600">Zrobione (${done.length})</summary><div class="card dl-list" style="margin-top:12px">${done.map((d) => deadlineRow(d))}</div></details>` : ''}
    </div>`);
  bindDeadlineChecks(main);
  main.querySelector('#add-dl').addEventListener('click', () => {
    modal(
      String(html`
        <h2>Nowy termin</h2>
        <label class="lbl" for="d-title">Co?</label><input class="field" id="d-title" placeholder="np. Kolokwium z psychologii">
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div><label class="lbl" for="d-date">Kiedy?</label><input class="field" type="date" id="d-date"></div>
          <div><label class="lbl" for="d-time">Godzina</label><input class="field" type="time" id="d-time"></div>
        </div>
        <label class="lbl" for="d-course">Przedmiot</label>
        <select class="field" id="d-course"><option value="">—</option>${courses.map((c) => html`<option value="${c.id}">${c.emoji} ${c.name}</option>`)}</select>
        <div class="actions"><button class="btn" data-close>Anuluj</button><button class="btn primary" id="d-save">Dodaj</button></div>`),
      {
        onMount: (m, close) => {
          m.querySelector('#d-save').addEventListener('click', async () => {
            try {
              await api('/deadlines', {
                method: 'POST',
                body: { title: m.querySelector('#d-title').value, due_date: m.querySelector('#d-date').value, due_time: m.querySelector('#d-time').value, course_id: m.querySelector('#d-course').value },
              });
              close();
              toast('Dodano termin');
              window.dispatchEvent(new HashChangeEvent('hashchange'));
            } catch (err) {
              toastError(err);
            }
          });
        },
      },
    );
  });
}

// ---------- Dodaj materiał ----------

export async function viewAdd(main) {
  const courses = await api('/courses');
  let files = [];
  main.innerHTML = String(html`
    <div class="page narrow">
      ${topbar('Dodaj materiał', 'Wgraj pliki od prowadzącego, maile zapisane jako .eml albo wklej notatkę. AI uporządkuje je tak samo jak maile.', { search: false })}
      <div class="card pad">
        <label class="drop" id="drop" for="file-input">
          <div class="big">📥</div>
          <strong>Przeciągnij pliki tutaj</strong>
          <div class="muted">albo kliknij, żeby wybrać — PDF, Word, PowerPoint, zdjęcia, .eml (do 40 MB naraz)</div>
        </label>
        <input type="file" id="file-input" multiple class="hidden" accept=".pdf,.doc,.docx,.ppt,.pptx,.odt,.odp,.txt,.md,.csv,.html,.htm,.eml,image/*">
        <div class="file-list" id="file-list"></div>
        <label class="lbl" for="a-title">Tytuł <span class="muted">(opcjonalnie)</span></label>
        <input class="field" id="a-title" placeholder="np. Wykład 3 — notatki">
        <label class="lbl" for="a-course">Przedmiot <span class="muted">(opcjonalnie — AI dobierze sama)</span></label>
        <input class="field" id="a-course" list="course-list" placeholder="np. Psychologia rozwojowa">
        <datalist id="course-list">${courses.map((c) => html`<option value="${c.name}">`)}</datalist>
        <label class="lbl" for="a-text">Notatka lub tekst <span class="muted">(opcjonalnie)</span></label>
        <textarea class="field" id="a-text" rows="6" placeholder="Wklej tu treść, link do artefaktu albo własne notatki…"></textarea>
        <div class="actions" style="display:flex;justify-content:flex-end;margin-top:18px"><button class="btn primary lg" id="a-save">${icon('upload', 'sm')}Dodaj</button></div>
      </div>
    </div>`);
  const drop = main.querySelector('#drop');
  const input = main.querySelector('#file-input');
  const list = main.querySelector('#file-list');
  const show = () => {
    list.innerHTML = files
      .map((f, i) => String(html`<div>${icon('clip', 'sm')}<span style="flex:1">${f.name}</span><span class="muted">${fmtSize(f.size)}</span><button class="btn icon sm ghost" data-rm="${i}" type="button">${icon('x', 'sm')}</button></div>`))
      .join('');
    list.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', () => {
      files.splice(Number(b.dataset.rm), 1);
      show();
    }));
  };
  input.addEventListener('change', () => {
    files = files.concat([...input.files]);
    input.value = '';
    show();
  });
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => {
    e.preventDefault();
    drop.classList.add('over');
  }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => {
    e.preventDefault();
    drop.classList.remove('over');
  }));
  drop.addEventListener('drop', (e) => {
    files = files.concat([...e.dataTransfer.files]);
    show();
  });
  main.querySelector('#a-save').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const total = files.reduce((s, f) => s + f.size, 0);
    if (total > 40 * 1024 * 1024) return toast('Pliki są za duże — maksymalnie 40 MB naraz.', 'error');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>Wysyłam…';
    try {
      const payload = await Promise.all(
        files.map(
          (f) =>
            new Promise((resolve, reject) => {
              const r = new FileReader();
              r.onload = () => resolve({ name: f.name, type: f.type, data: String(r.result).split(',')[1] || '' });
              r.onerror = reject;
              r.readAsDataURL(f);
            }),
        ),
      );
      const res = await api('/manual', {
        method: 'POST',
        body: { title: main.querySelector('#a-title').value, text: main.querySelector('#a-text').value, course_name: main.querySelector('#a-course').value, files: payload },
      });
      if (res.note) toast(res.note);
      else toast('Dodano! AI zaraz to uporządkuje.');
      refreshCounts();
      location.hash = res.ids.length === 1 ? `#/m/${res.ids[0]}` : '#/materialy';
    } catch (err) {
      toastError(err);
      btn.disabled = false;
      btn.innerHTML = `${icon('upload', 'sm')}Dodaj`;
    }
  });
}

// ---------- Ustawienia ----------

export async function viewSettings(main) {
  const [s, senders] = await Promise.all([api('/settings'), api('/senders').catch(() => [])]);
  const theme = document.documentElement.dataset.theme;
  const size = Number(localStorage.getItem('readSize')) || 19;
  const tokens = s.ai.usage.reduce((a, u) => ({ i: a.i + (u.input_tokens || 0), o: a.o + (u.output_tokens || 0), n: a.n + u.calls }), { i: 0, o: 0, n: 0 });
  const KIND = { analysis: 'porządkowanie maili', quiz: 'quizy', ask: 'pytania', tutor: 'asystent nauki' };
  main.innerHTML = String(html`
    <div class="page narrow">
      ${topbar('Ustawienia', '', { search: false })}

      <div class="section-head"><h2>Wygląd</h2></div>
      <div class="card pad">
        <label class="lbl" style="margin-top:0">Motyw</label>
        <div class="seg" id="theme">${[['light', '☀️ Jasny'], ['sepia', '📜 Sepia'], ['dark', '🌙 Ciemny']].map(([k, l]) => html`<button data-t="${k}" class="${theme === k ? 'active' : ''}">${l}</button>`)}</div>
        <label class="lbl">Wielkość tekstu w czytniku</label>
        <div class="seg" id="size">${[[17, 'Mały'], [19, 'Średni'], [21, 'Duży'], [24, 'Bardzo duży']].map(([k, l]) => html`<button data-s="${k}" class="${size === k ? 'active' : ''}">${l}</button>`)}</div>
      </div>

      <div class="section-head section"><h2>Poczta</h2></div>
      ${s.storageEphemeral ? html`<div class="notice warn" style="margin-bottom:14px">${icon('shield')}<div><strong>Dane nie są trwale zapisane.</strong> Aplikacja na Railway nie ma podpiętego wolumenu, więc po każdej aktualizacji baza znika i poczta jest pobierana od nowa. W Railway dodaj <b>Volume</b> do tej usługi z ścieżką <b>/data</b> (instrukcja w README).</div></div>` : ''}
      <div class="card pad">
        ${s.mail.configured
          ? html`<dl class="kv">
              <dt>Serwer</dt><dd>${s.mail.host}${s.mail.hostFromPreset ? html` <span class="muted" style="font-weight:400">(dobrany po adresie)</span>` : ''}</dd>
              <dt>Konto</dt><dd>${s.mail.user}</dd>
              <dt>Foldery</dt><dd>${s.mail.folders.join(', ')}${s.mail.folderProblems?.length ? html`<br><span style="color:var(--danger);font-weight:400">Nie udało się odczytać: ${s.mail.folderProblems.join(', ')}</span>` : ''}</dd>
              <dt>Sprawdzanie</dt><dd>${s.mail.intervalMinutes ? `co ${s.mail.intervalMinutes} min` : 'tylko ręcznie'}</dd>
              ${s.mail.trusted.length ? html`<dt>Zaufane domeny</dt><dd>${s.mail.trusted.join(', ')}</dd>` : ''}
            </dl>
            <div class="btn-row" style="margin-top:16px"><button class="btn primary" id="sync">${icon('refresh', 'sm')}Sprawdź pocztę teraz</button></div>
            ${s.syncLog.length ? html`
              <div class="lbl" style="margin-top:20px">Ostatnie sprawdzenia</div>
              <div class="list" style="gap:6px">${s.syncLog.map((l) => html`<div style="font-size:14px;display:flex;gap:10px"><span class="muted" style="min-width:110px">${ago(l.started_at)}</span>${l.error ? html`<span style="color:var(--danger)">${l.error}</span>` : html`<span>${l.finished_at ? `nowych: ${l.new_count}` : 'w toku…'}</span>`}</div>`)}</div>` : ''}`
          : html`<div class="notice warn">${icon('mail')}<div>Skrzynka nie jest połączona. W Railway brakuje zmiennych: <b>${(s.mail.missing || []).join(', ')}</b>. Dla poczty o2: IMAP_HOST = poczta.o2.pl, IMAP_USER = pełny adres, IMAP_PASSWORD = hasło (przy logowaniu dwustopniowym hasło do programu pocztowego). W poczcie o2 włącz też dostęp IMAP (Ustawienia → Opcje → IMAP/POP). Do tego czasu możesz <a href="#/dodaj" style="text-decoration:underline">dodawać materiały ręcznie</a>.</div></div>`}
      </div>

      <div class="section-head section"><h2>Nadawcy</h2></div>
      <div class="card pad" id="senders-card">
        <p class="muted" style="margin:0;font-size:14.5px">Skrzynka jest prywatna, więc aplikacja uczy się, kto przysyła materiały do nauki (prowadzący, starosta roku, dziekanat). Maile od nich zawsze trafiają do materiałów. Nadawców z listy „pomijani” AI nie czyta.</p>
        <form id="teachers" style="margin-top:14px">
          <label class="lbl" for="teacher-names" style="margin-top:0">Prowadzący (imiona lub nazwiska, po przecinku)</label>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <input class="field" id="teacher-names" name="names" value="${(s.mail.teacherNames || []).join(', ')}" placeholder="np. Rafał Nowak, Agnieszka" style="flex:1 1 240px">
            <button class="btn" type="submit">${icon('check', 'sm')}Zapisz</button>
          </div>
          <p class="muted" style="font-size:13px;margin:6px 0 0">Maile od tych osób trafią do materiałów, a ich quizy do zakładki Quizy.</p>
        </form>
        <div class="senders" id="senders"></div>
        <form id="add-sender" style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap">
          <input class="field" type="email" name="addr" placeholder="adres@nadawcy.pl" required style="flex:1 1 220px" aria-label="Adres nadawcy">
          <button class="btn" type="submit">${icon('plus', 'sm')}Dodaj jako nadawcę materiałów</button>
        </form>
      </div>

      <div class="section-head section"><h2>Sztuczna inteligencja</h2></div>
      <div class="card pad">
        ${s.ai.enabled
          ? html`<dl class="kv">
              <dt>Model</dt><dd>${s.ai.model}</dd>
              <dt>W kolejce</dt><dd>${s.queue.pending} ${s.queue.errors ? html`· <span style="color:var(--danger)">${pl(s.queue.errors, 'błąd', 'błędy', 'błędów')}</span>` : ''}</dd>
              <dt>Ostatnie 30 dni</dt><dd>${pl(tokens.n, 'zapytanie', 'zapytania', 'zapytań')} · ${Math.round(tokens.i / 1000)} tys. tokenów wejścia · ${Math.round(tokens.o / 1000)} tys. wyjścia</dd>
              ${s.ai.usage.map((u) => html`<dt></dt><dd class="muted" style="font-weight:400">${KIND[u.kind] || u.kind}: ${u.calls}×</dd>`)}
            </dl>
            ${s.queue.errors ? html`<div class="btn-row" style="margin-top:16px"><button class="btn" id="retry">${icon('refresh', 'sm')}Ponów nieudane analizy</button></div>` : ''}`
          : html`<div class="notice warn">${icon('sparkles')}<div>AI jest wyłączone. Dodaj zmienną <b>ANTHROPIC_API_KEY</b> w Railway, żeby włączyć streszczenia, rozpoznawanie przedmiotów i terminów, quizy, fiszki i pytania do materiałów. Filtr spamu działa i bez AI (na regułach).</div></div>`}
      </div>

      <div class="section-head section"><h2>Konto</h2></div>
      ${currentUser()?.passwordRequired === false
        ? html`<div class="notice warn">${icon('shield')}<div>Aplikacja działa <b>bez hasła</b> — każdy, kto zna link, widzi te materiały i może korzystać z AI. Żeby to zmienić, ustaw zmienną <b>APP_PASSWORD</b> w Railway.</div></div>`
        : html`<div class="card pad"><button class="btn" id="logout">${icon('logout', 'sm')}Wyloguj</button></div>`}
    </div>`);

  main.querySelectorAll('[data-t]').forEach((b) => b.addEventListener('click', () => {
    localStorage.setItem('theme', b.dataset.t);
    applyPrefs();
    main.querySelectorAll('[data-t]').forEach((x) => x.classList.toggle('active', x === b));
  }));
  main.querySelectorAll('[data-s]').forEach((b) => b.addEventListener('click', () => {
    localStorage.setItem('readSize', b.dataset.s);
    applyPrefs();
    main.querySelectorAll('[data-s]').forEach((x) => x.classList.toggle('active', x === b));
  }));
  main.querySelector('#sync')?.addEventListener('click', syncNowClick);

  const list = senders.slice();
  const renderSenders = () => {
    const box = main.querySelector('#senders');
    if (!list.length) {
      box.innerHTML = String(html`<p class="muted" style="font-size:14px;margin:4px 0 0">Jeszcze nikogo — lista uzupełni się sama, gdy AI rozpozna pierwsze materiały.</p>`);
      return;
    }
    box.innerHTML = String(html`${list.map(
      (x) => html`<div class="sender-row">
        <span>${x.trust === 'study' ? '📚' : '🚫'}</span>
        <span class="body"><b>${x.name || x.addr}</b>${x.name ? html`<small>${x.addr}</small>` : ''}<small>${x.trust === 'study' ? 'materiały' : 'pomijany'}${x.source === 'auto' ? ' · rozpoznany przez AI' : ''}${x.messages ? ` · ${pl(x.messages, 'mail', 'maile', 'maili')}` : ''}</small></span>
        <button class="btn sm ghost icon" data-sender-rm="${x.addr}" title="Usuń z listy">${icon('x', 'sm')}</button>
      </div>`,
    )}`);
    box.querySelectorAll('[data-sender-rm]').forEach((b) =>
      b.addEventListener('click', async () => {
        await api(`/senders/${encodeURIComponent(b.dataset.senderRm)}`, { method: 'DELETE' });
        list.splice(list.findIndex((x) => x.addr === b.dataset.senderRm), 1);
        renderSenders();
        toast('Usunięto z listy');
      }),
    );
  };
  renderSenders();
  main.querySelector('#teachers').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const r = await api('/settings/teacher-names', { method: 'POST', body: { names: e.currentTarget.elements.names.value } });
      e.currentTarget.elements.names.value = r.names.join(', ');
      toast(r.moved ? `Zapisano — ${pl(r.moved, 'mail przeniesiony', 'maile przeniesione', 'maili przeniesionych')} do materiałów` : 'Zapisano listę prowadzących');
      refreshCounts();
    } catch (err) {
      toastError(err);
    }
  });
  main.querySelector('#add-sender').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = e.currentTarget.elements.addr;
    const addr = input.value.trim().toLowerCase();
    try {
      await api('/senders', { method: 'POST', body: { addr, trust: 'study' } });
      const i = list.findIndex((x) => x.addr === addr);
      const row = { addr, name: null, trust: 'study', source: 'user', messages: 0 };
      if (i >= 0) list[i] = { ...list[i], trust: 'study', source: 'user' };
      else list.unshift(row);
      input.value = '';
      renderSenders();
      toast('Dodano — nowe maile od tego nadawcy trafią do materiałów');
    } catch (err) {
      toastError(err);
    }
  });

  main.querySelector('#retry')?.addEventListener('click', async () => {
    const r = await api('/messages/reprocess-errors', { method: 'POST', body: {} });
    toast(`Ponawiam: ${r.count}`);
  });
  main.querySelector('#logout')?.addEventListener('click', async () => {
    await api('/logout', { method: 'POST', body: {} });
    location.hash = '#/';
    location.reload();
  });
}

export { esc, debounce };
