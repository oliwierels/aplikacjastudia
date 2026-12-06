// Asystent nauki: czat znający wszystkie materiały (zapytaj / ucz mnie / przepytaj mnie).
import { api, html, raw, icon, esc, pl, ago, toast, toastError, confirmBox, popupMenu, modal } from './ui.js';
import { currentUser } from './app.js';

export const MODES = {
  ask: {
    label: 'Zapytaj',
    emoji: '💬',
    desc: 'Szybkie odpowiedzi z Twoich materiałów, ze źródłami.',
    placeholder: 'Zapytaj o cokolwiek z materiałów…',
  },
  learn: {
    label: 'Ucz mnie',
    emoji: '🧑‍🏫',
    desc: 'Tłumaczy krok po kroku i sprawdza, czy rozumiesz.',
    placeholder: 'Czego chcesz się dziś nauczyć?',
  },
  exam: {
    label: 'Przepytaj mnie',
    emoji: '🎓',
    desc: 'Egzamin próbny: pytanie po pytaniu, z oceną i wyjaśnieniem.',
    placeholder: 'Z czego mam Cię przepytać?',
  },
};

function suggestions(mode, courses) {
  const c = courses.slice(0, 3).map((x) => x.name);
  if (mode === 'learn') {
    return [
      'Ułóż mi plan nauki do najbliższego egzaminu',
      ...c.map((n) => `Wytłumacz mi najważniejsze tematy z: ${n}`),
      'Wytłumacz prościej to, co było na ostatnim wykładzie',
    ];
  }
  if (mode === 'exam') {
    return [
      'Przepytaj mnie przed najbliższym kolokwium',
      ...c.map((n) => `Przepytaj mnie z: ${n}`),
      'Przepytaj mnie z quizów od prowadzących',
    ];
  }
  return [
    'Co mam do zrobienia w tym tygodniu?',
    'Jakie pytania mogą być na najbliższym kolokwium?',
    'Streść najważniejsze rzeczy z ostatnich materiałów',
    ...c.slice(0, 2).map((n) => `O czym jest przedmiot ${n}?`),
  ];
}

// ---------- Formatowanie odpowiedzi (prosty Markdown + odnośniki do materiałów) ----------

let titlesCache = null;
async function loadTitles(force = false) {
  if (!titlesCache || force) {
    try {
      titlesCache = await api('/material-titles');
    } catch {
      titlesCache = titlesCache || {};
    }
  }
  return titlesCache;
}

function cite(id, titles) {
  const t = titles?.[id];
  const label = t ? (t.t.length > 42 ? `${t.t.slice(0, 40)}…` : t.t) : `materiał ${id}`;
  return `<a class="cite" href="#/m/${id}" title="${esc(t?.t || '')}">${t?.e || '📄'} ${esc(label)}</a>`;
}

function inline(s, titles) {
  return esc(s)
    .replace(/\[\[M(\d+)\]\]/g, (_, id) => cite(id, titles))
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

export function renderAnswer(text, titles, { streaming = false } = {}) {
  let src = String(text || '').replace(/\r/g, '');
  // Niedokończony odnośnik w trakcie pisania — chowamy, żeby nie migał.
  if (streaming) src = src.replace(/\[\[?M?\d*\]?$/, '');
  const out = [];
  let list = null;
  let para = [];
  const flushPara = () => {
    if (para.length) out.push(`<p>${para.map((l) => inline(l, titles)).join('<br>')}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i, titles)}</li>`).join('')}</${list.tag}>`);
    list = null;
  };
  for (const line of src.split('\n')) {
    const h = line.match(/^#{1,4}\s+(.*)$/);
    const ul = line.match(/^\s*[-*•]\s+(.*)$/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (!line.trim()) {
      flushPara();
      flushList();
    } else if (h) {
      flushPara();
      flushList();
      out.push(`<h4>${inline(h[1], titles)}</h4>`);
    } else if (ul || ol) {
      flushPara();
      const tag = ul ? 'ul' : 'ol';
      if (list && list.tag !== tag) flushList();
      if (!list) list = { tag, items: [] };
      list.items.push((ul || ol)[1]);
    } else if (list && /^\s{2,}\S/.test(line)) {
      list.items[list.items.length - 1] += ` ${line.trim()}`;
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara();
  flushList();
  return out.join('');
}

// ---------- Strona główna asystenta ----------

export async function viewAssistant(main, query) {
  const me = currentUser();
  const [chats, courses] = await Promise.all([me?.aiEnabled === false ? [] : api('/chats'), api('/courses')]);
  let mode = MODES[query.get('tryb')] ? query.get('tryb') : 'ask';
  let courseId = Number(query.get('przedmiot')) || null;
  const materialCount = courses.reduce((n, c) => n + (c.materials || 0), 0);

  main.innerHTML = String(html`
    <div class="page narrow assistant">
      <div class="ai-hero">
        <div class="ai-orb">${icon('sparkles')}</div>
        <h1>Asystent nauki</h1>
        <p>Zna ${materialCount ? pl(materialCount, 'Twój materiał', 'Twoje materiały', 'Twoich materiałów') : 'wszystkie Twoje materiały'} — wykłady, prezentacje i quizy od prowadzących. Zapytaj, ucz się albo daj się przepytać przed egzaminem.</p>
      </div>

      ${me?.aiEnabled === false
        ? html`<div class="notice warn">${icon('sparkles')}<div>Asystent potrzebuje klucza AI. Dodaj zmienną <b>ANTHROPIC_API_KEY</b> w Railway.</div></div>`
        : html`
        <div class="modes" role="radiogroup" aria-label="Tryb">
          ${Object.entries(MODES).map(
            ([k, m]) => html`<button type="button" class="mode-card ${k === mode ? 'active' : ''}" data-mode="${k}" role="radio" aria-checked="${k === mode}">
              <span class="e">${m.emoji}</span><span class="t">${m.label}</span><span class="d">${m.desc}</span></button>`,
          )}
        </div>
        ${courses.length ? html`
          <div class="scope chips" aria-label="Zakres">
            <button type="button" class="chip ${!courseId ? 'active' : ''}" data-course="">Wszystkie przedmioty</button>
            ${courses.map((c) => html`<button type="button" class="chip ${courseId === c.id ? 'active' : ''}" data-course="${c.id}">${c.emoji} ${c.name}</button>`)}
          </div>` : ''}
        <form class="composer big" id="start">
          <textarea class="field" name="q" rows="2" placeholder="${MODES[mode].placeholder}" aria-label="Pytanie"></textarea>
          <button class="btn primary send" type="submit" title="Wyślij">${icon('send')}</button>
        </form>
        <div class="chips suggest" id="sugg"></div>`}

      ${chats.length ? html`
        <div class="section">
          <div class="section-head"><h2>Rozmowy</h2><span class="muted">${chats.length}</span></div>
          <div class="list">${chats.map(
            (c) => html`
            <a class="card row-item chat-row" href="#/asystent/${c.id}">
              <span class="chat-ico">${MODES[c.mode]?.emoji || '💬'}</span>
              <span class="body">
                <h3>${c.title || 'Nowa rozmowa'}</h3>
                <p>${c.last_answer || 'Bez odpowiedzi'}</p>
              </span>
              <span class="meta">${c.course ? html`<span class="pill" style="--c:${c.course.color}">${c.course.emoji} ${c.course.name}</span>` : ''}<span class="muted">${ago(c.updated_at)}</span></span>
            </a>`,
          )}</div>
        </div>` : ''}
    </div>`);

  const form = main.querySelector('#start');
  if (!form) return;
  const ta = form.querySelector('textarea');
  const renderSuggest = () => {
    const pool = courseId ? suggestions(mode, courses.filter((c) => c.id === courseId)) : suggestions(mode, courses);
    main.querySelector('#sugg').innerHTML = String(html`${pool.slice(0, 5).map((s) => html`<button type="button" class="chip">${s}</button>`)}`);
  };
  renderSuggest();
  main.querySelectorAll('[data-mode]').forEach((b) =>
    b.addEventListener('click', () => {
      mode = b.dataset.mode;
      main.querySelectorAll('[data-mode]').forEach((x) => {
        x.classList.toggle('active', x === b);
        x.setAttribute('aria-checked', String(x === b));
      });
      ta.placeholder = MODES[mode].placeholder;
      renderSuggest();
    }),
  );
  main.querySelectorAll('[data-course]').forEach((b) =>
    b.addEventListener('click', () => {
      courseId = Number(b.dataset.course) || null;
      main.querySelectorAll('[data-course]').forEach((x) => x.classList.toggle('active', x === b));
      renderSuggest();
    }),
  );
  main.querySelector('#sugg').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    ta.value = chip.textContent;
    form.requestSubmit();
  });
  autoGrow(ta);
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = ta.value.trim();
    if (!text) return ta.focus();
    await startChat({ mode, courseId, text });
  });
}

/** Zakłada rozmowę i od razu zadaje pierwsze pytanie (używane też z innych ekranów). */
export async function startChat({ mode = 'ask', courseId = null, text = '' } = {}) {
  try {
    const chat = await api('/chats', { method: 'POST', body: { mode, course_id: courseId } });
    if (text) sessionStorage.setItem(`chat-pending:${chat.id}`, text);
    location.hash = `#/asystent/${chat.id}`;
  } catch (err) {
    toastError(err);
  }
}

function autoGrow(ta) {
  const fit = () => {
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 200)}px`;
  };
  ta.addEventListener('input', fit);
  fit();
}

// ---------- Rozmowa ----------

const STATUS = {
  search: (e) => `🔎 Szukam w materiałach: „${e.query}”`,
  read: (e) => `📖 Czytam: ${e.title || `materiał ${e.id}`}`,
};

export async function viewChat(main, id) {
  const [chat, titles] = await Promise.all([api(`/chats/${id}`), loadTitles(true)]);
  const mode = MODES[chat.mode] || MODES.ask;
  let busy = false;
  let controller = null;

  main.innerHTML = String(html`
    <div class="chat-page">
      <div class="chat-head">
        <a class="btn icon ghost" href="#/asystent" title="Wszystkie rozmowy">${icon('back')}</a>
        <div class="ttl">
          <h1 id="chat-title">${chat.title || 'Nowa rozmowa'}</h1>
          <div class="sub"><span class="pill plain">${mode.emoji} ${mode.label}</span>${chat.course ? html`<span class="pill" style="--c:${chat.course.color}">${chat.course.emoji} ${chat.course.name}</span>` : html`<span class="muted">wszystkie przedmioty</span>`}</div>
        </div>
        <button class="btn sm" id="new-chat" title="Nowa rozmowa">${icon('plus', 'sm')}<span class="label-hide">Nowa</span></button>
        <button class="btn icon ghost" id="chat-more" title="Więcej">${icon('more')}</button>
      </div>
      <div class="chat-msgs" id="msgs" aria-live="polite"></div>
      <div class="chat-dock">
        <form class="composer" id="composer">
          <textarea class="field" name="q" rows="1" placeholder="${mode.placeholder}" aria-label="Wiadomość"></textarea>
          <button class="btn primary send" type="submit" title="Wyślij" id="send">${icon('send')}</button>
        </form>
        <p class="chat-note">Asystent korzysta z Twoich materiałów, ale może się pomylić — sprawdzaj w źródłach.</p>
      </div>
    </div>`);

  const msgs = main.querySelector('#msgs');
  const form = main.querySelector('#composer');
  const ta = form.querySelector('textarea');
  const sendBtn = main.querySelector('#send');
  autoGrow(ta);

  const nearBottom = () => window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 160;
  const toBottom = (force = false) => {
    if (force || nearBottom()) window.scrollTo({ top: document.documentElement.scrollHeight, behavior: force ? 'auto' : 'smooth' });
  };

  function userBubble(text) {
    const el = document.createElement('div');
    el.className = 'msg user';
    el.innerHTML = `<div class="bubble q">${esc(text).replace(/\n/g, '<br>')}</div>`;
    return el;
  }
  function sourcesHtml(sources) {
    if (!sources?.length) return '';
    return `<div class="sources"><span>Źródła:</span>${sources.map((s) => cite(s.id, titles)).join('')}</div>`;
  }
  function assistantBubble(text, sources) {
    const el = document.createElement('div');
    el.className = 'msg ai';
    el.innerHTML = `<div class="ai-avatar">${icon('sparkles', 'sm')}</div><div class="answer"><div class="md">${renderAnswer(text, titles)}</div>${sourcesHtml(sources)}
      <div class="answer-actions"><button class="btn sm ghost" data-copy type="button">${icon('copy', 'sm')}Kopiuj</button></div></div>`;
    el.querySelector('[data-copy]').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(text.replace(/\s*\[\[M\d+\]\]/g, ''));
        toast('Skopiowano');
      } catch {
        toast('Nie udało się skopiować');
      }
    });
    return el;
  }

  function renderHistory() {
    msgs.innerHTML = '';
    if (!chat.messages.length) {
      msgs.innerHTML = String(html`<div class="chat-empty"><div class="ai-orb">${icon('sparkles')}</div><h3>${mode.label}</h3><p>${mode.desc}</p></div>`);
    }
    for (const m of chat.messages) msgs.append(m.role === 'user' ? userBubble(m.text) : assistantBubble(m.text, m.sources));
  }
  renderHistory();

  function setBusy(v) {
    busy = v;
    sendBtn.innerHTML = String(v ? icon('stop') : icon('send'));
    sendBtn.title = v ? 'Zatrzymaj' : 'Wyślij';
    sendBtn.classList.toggle('stop', v);
  }

  async function ask(text) {
    msgs.querySelector('.chat-empty')?.remove();
    msgs.querySelector('.msg.error')?.remove();
    msgs.append(userBubble(text));
    const live = document.createElement('div');
    live.className = 'msg ai live';
    live.innerHTML = `<div class="ai-avatar">${icon('sparkles', 'sm')}</div><div class="answer"><div class="status"></div><div class="md"><span class="typing"><i></i><i></i><i></i></span></div></div>`;
    msgs.append(live);
    toBottom(true);
    const statusEl = live.querySelector('.status');
    const mdEl = live.querySelector('.md');
    let acc = '';
    let raf = 0;
    const paint = () => {
      raf = 0;
      mdEl.innerHTML = renderAnswer(acc, titles, { streaming: true }) + '<span class="caret"></span>';
      toBottom();
    };
    setBusy(true);
    controller = new AbortController();
    try {
      const res = await fetch(`/api/chats/${id}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
        signal: controller.signal,
      });
      if (res.status === 401) {
        window.dispatchEvent(new Event('auth:required'));
        return;
      }
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || 'Nie udało się połączyć z asystentem.');
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let finished = false;
      while (!finished) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) !== -1) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const ev = chunk.match(/^event: (.+)$/m)?.[1];
          const dataLine = chunk.match(/^data: (.*)$/m)?.[1];
          if (!ev || !dataLine) continue;
          const data = JSON.parse(dataLine);
          if (ev === 'delta') {
            acc += data.text;
            if (!raf) raf = requestAnimationFrame(paint);
          } else if (ev === 'segment') {
            acc += '\n\n';
          } else if (STATUS[ev]) {
            const s = document.createElement('div');
            s.textContent = STATUS[ev](data);
            statusEl.append(s);
            toBottom();
          } else if (ev === 'done') {
            finished = true;
            const final = assistantBubble(data.text, data.sources);
            live.replaceWith(final);
            chat.messages.push({ role: 'user', text }, { role: 'assistant', text: data.text, sources: data.sources });
            if (!chat.title) {
              chat.title = text.slice(0, 70);
              main.querySelector('#chat-title').textContent = chat.title;
            }
          } else if (ev === 'error') {
            throw new Error(data.error);
          }
        }
      }
      if (!finished) throw new Error('Połączenie zostało przerwane. Spróbuj ponownie.');
    } catch (err) {
      cancelAnimationFrame(raf);
      live.remove();
      msgs.lastElementChild?.remove(); // pytanie wraca do pola tekstowego
      if (err.name === 'AbortError') {
        ta.value = text;
        toast('Zatrzymano');
      } else {
        ta.value = text;
        const e = document.createElement('div');
        e.className = 'msg error';
        e.innerHTML = String(html`<div class="notice warn">${icon('x')}<div>${err.message}<div style="margin-top:8px"><button class="btn sm" type="button" data-retry>${icon('refresh', 'sm')}Spróbuj ponownie</button></div></div></div>`);
        e.querySelector('[data-retry]').addEventListener('click', () => form.requestSubmit());
        msgs.append(e);
      }
      ta.dispatchEvent(new Event('input'));
      if (!chat.messages.length && !msgs.children.length) renderHistory();
    } finally {
      controller = null;
      setBusy(false);
      toBottom();
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (busy) {
      controller?.abort();
      return;
    }
    const text = ta.value.trim();
    if (!text) return ta.focus();
    ta.value = '';
    ta.dispatchEvent(new Event('input'));
    ask(text);
  });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer: coarse)').matches) {
      e.preventDefault();
      form.requestSubmit();
    }
  });

  main.querySelector('#new-chat').addEventListener('click', () => {
    location.hash = `#/asystent?tryb=${chat.mode}${chat.course_id ? `&przedmiot=${chat.course_id}` : ''}`;
  });
  main.querySelector('#chat-more').addEventListener('click', (e) => {
    popupMenu(e.currentTarget, [
      {
        label: 'Zmień nazwę',
        icon: 'edit',
        action: () => {
          const m = modal(
            html`<h2>Nazwa rozmowy</h2><input class="field" id="rn" value="${chat.title || ''}" maxlength="100"><div class="actions"><button class="btn" data-x>Anuluj</button><button class="btn primary" data-ok>Zapisz</button></div>`,
            {
              onMount: (el, close) => {
                const input = el.querySelector('#rn');
                input.focus();
                el.querySelector('[data-x]').addEventListener('click', close);
                el.querySelector('[data-ok]').addEventListener('click', async () => {
                  const t = input.value.trim();
                  if (!t) return;
                  await api(`/chats/${id}`, { method: 'PATCH', body: { title: t } });
                  chat.title = t;
                  main.querySelector('#chat-title').textContent = t;
                  close();
                });
              },
            },
          );
          return m;
        },
      },
      {
        label: 'Usuń rozmowę',
        icon: 'trash',
        danger: true,
        action: async () => {
          if (!(await confirmBox('Usunąć rozmowę?', 'Tej operacji nie da się cofnąć.', { ok: 'Usuń', danger: true }))) return;
          await api(`/chats/${id}`, { method: 'DELETE' });
          location.hash = '#/asystent';
        },
      },
    ]);
  });

  // Pytanie zadane na ekranie startowym.
  const pending = sessionStorage.getItem(`chat-pending:${id}`);
  if (pending) {
    sessionStorage.removeItem(`chat-pending:${id}`);
    ask(pending);
  } else {
    toBottom(true);
    if (!matchMedia('(pointer: coarse)').matches) ta.focus();
  }

  return () => controller?.abort();
}
