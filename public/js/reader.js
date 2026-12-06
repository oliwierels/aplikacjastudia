import {
  api, html, raw, icon, esc, fmtDate, fmtLong, fmtSize, relDay, pl, toast, toastError, modal, confirmBox, popupMenu,
  KIND_LABEL, coursePill, FILE_STYLE, LINK_ICON, FEATURED_LINKS, miniMarkdown, textToHtml,
} from './ui.js';
import { refreshCounts, applyPrefs } from './app.js';
import { quizDialog } from './views.js';
import { startChat } from './assistant.js';

function youtubeId(url) {
  try {
    const u = new URL(url);
    if (u.hostname === 'youtu.be') return u.pathname.slice(1);
    if (u.pathname.startsWith('/watch')) return u.searchParams.get('v');
    const m = u.pathname.match(/^\/(embed|shorts|live)\/([\w-]+)/);
    return m ? m[2] : null;
  } catch {
    return null;
  }
}

function fileCard(a) {
  const st = FILE_STYLE[a.type] || FILE_STYLE.other;
  const meta = [fmtSize(a.size)];
  if (a.pages) meta.push(a.type === 'pptx' ? pl(a.pages, 'slajd', 'slajdy', 'slajdów') : pl(a.pages, 'strona', 'strony', 'stron'));
  if (a.type === 'html') meta.unshift('artefakt / strona');
  if (a.text_status === 'empty' && a.type === 'pdf') meta.push('skan');
  if (a.text_status === 'too-large') meta.push('za duży');
  return html`
    <button class="file" data-att="${a.id}" type="button">
      <span class="ficon" style="--c:${st.c}">${st.t}</span>
      <span class="body"><span class="fname" title="${a.filename}">${a.filename}</span><span class="fmeta">${meta.join(' · ')}</span></span>
    </button>`;
}

function linkCard(l) {
  const host = (() => {
    try {
      return new URL(l.url).hostname.replace(/^www\./, '');
    } catch {
      return l.url;
    }
  })();
  const yt = l.kind === 'youtube' ? youtubeId(l.url) : null;
  return html`
    <div>
      <a class="link-card ${FEATURED_LINKS.has(l.kind) ? 'featured' : ''}" href="${l.url}" target="_blank" rel="noopener noreferrer">
        <span class="link-ico">${LINK_ICON[l.kind] || '🔗'}</span>
        <span class="body"><span class="t">${l.label}</span><span class="u">${host}</span></span>
        ${yt ? html`<button class="btn sm" data-yt="${yt}" type="button">${icon('play', 'sm')}Odtwórz tutaj</button>` : icon('external', 'sm')}
      </a>
    </div>`;
}

// ---------- Podgląd załącznika (pełny ekran) ----------
export async function openViewer(a) {
  const v = document.createElement('div');
  v.className = 'viewer';
  const rawUrl = `/api/attachments/${a.id}/raw`;
  v.innerHTML = String(html`
    <div class="viewer-bar">
      <button class="btn icon ghost" data-close title="Zamknij">${icon('x')}</button>
      <span class="t">${a.filename}</span>
      <a class="btn sm" href="${rawUrl}?download=1">${icon('download', 'sm')}<span class="label-hide">Pobierz</span></a>
      ${['pdf', 'image', 'html'].includes(a.type) ? html`<a class="btn sm" href="${rawUrl}" target="_blank" rel="noopener">${icon('external', 'sm')}<span class="label-hide">Nowa karta</span></a>` : ''}
    </div>
    <div class="viewer-body"><div class="loading"><span class="spinner"></span>Otwieram…</div></div>`);
  document.body.append(v);
  document.body.style.overflow = 'hidden';
  const close = () => {
    v.remove();
    document.body.style.overflow = '';
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => e.key === 'Escape' && close();
  document.addEventListener('keydown', onKey);
  v.querySelector('[data-close]').addEventListener('click', close);
  const body = v.querySelector('.viewer-body');

  if (a.type === 'pdf') {
    body.innerHTML = `<iframe src="${rawUrl}" title="${esc(a.filename)}"></iframe>`;
  } else if (a.type === 'image') {
    body.innerHTML = `<div class="img-wrap"><img src="${rawUrl}" alt="${esc(a.filename)}"></div>`;
  } else if (a.type === 'html') {
    // Artefakt: osobna piaskownica (nagłówek CSP sandbox z serwera + atrybut sandbox).
    body.innerHTML = `<iframe src="${rawUrl}" sandbox="allow-scripts allow-popups allow-forms allow-modals" title="${esc(a.filename)}"></iframe>`;
  } else if (a.type === 'video') {
    body.innerHTML = `<div class="img-wrap"><video src="${rawUrl}" controls style="max-width:100%;max-height:80vh"></video></div>`;
  } else if (a.type === 'audio') {
    body.innerHTML = `<div class="img-wrap"><audio src="${rawUrl}" controls></audio></div>`;
  } else {
    try {
      const p = await api(`/attachments/${a.id}/preview`);
      if (p.kind === 'html') {
        body.innerHTML = `<div class="doc prose">${p.html}</div>`;
        body.querySelectorAll('a').forEach((x) => {
          x.target = '_blank';
          x.rel = 'noopener noreferrer';
        });
      } else {
        body.innerHTML = `<div class="doc prose">${slidesToHtml(p.text)}</div>`;
      }
    } catch {
      body.innerHTML = String(html`<div class="empty"><div class="big">📦</div><h3>Brak podglądu</h3><p>Tego pliku nie da się wyświetlić w przeglądarce.</p><a class="btn primary" href="${rawUrl}?download=1">${icon('download', 'sm')}Pobierz plik</a></div>`);
    }
  }
}

function slidesToHtml(text) {
  return String(text || '')
    .split(/\n{2,}/)
    .map((p) => {
      const slide = p.match(/^--- (Slajd \d+) ---\n?([\s\S]*)$/);
      if (slide) {
        const [body, notes] = slide[2].split('\n[Notatki prowadzącego] ');
        return `<div class="slide-h">${esc(slide[1])}</div><p>${esc(body).replace(/\n/g, '<br>')}</p>${notes ? `<p class="notes">Notatki: ${esc(notes)}</p>` : ''}`;
      }
      return `<p>${esc(p).replace(/\n/g, '<br>')}</p>`;
    })
    .join('');
}

// ---------- Czytnik ----------
export async function viewReader(main, id) {
  const m = await api(`/messages/${id}`);
  if (!m.read_at && m.verdict === 'study') {
    api(`/messages/${id}`, { method: 'PATCH', body: { read: true } }).then(refreshCounts).catch(() => {});
  }
  const files = m.attachments.filter((a) => !a.inline);
  const links = [...m.links].sort((a, b) => Number(FEATURED_LINKS.has(b.kind)) - Number(FEATURED_LINKS.has(a.kind)));
  const filtered = m.verdict === 'spam' || m.verdict === 'newsletter';
  const aiBusy = m.ai_status === 'pending' || m.ai_status === 'working';
  const qa = [];

  main.innerHTML = String(html`
    <div class="page">
      <div class="reader">
        <a class="back" href="${filtered ? '#/odfiltrowane' : m.verdict === 'other' ? '#/inne' : '#/materialy'}" id="back">${icon('back', 'sm')}Wróć</a>
        <div class="reader-meta">
          <span id="course-slot">${coursePill(m.course)}</span>
          ${m.kind ? html`<span class="tag">${KIND_LABEL[m.kind] || m.kind}</span>` : ''}
          ${filtered ? html`<span class="badge warn">${m.verdict === 'spam' ? 'Spam' : 'Newsletter'}</span>` : ''}
          <span>${fmtDate(m.date, { withYear: true })}</span>
        </div>
        <h1 class="title">${m.title || m.subject}</h1>
        <div class="from-line">od <strong>${m.from_name || m.from_addr}</strong>${m.from_name && m.from_addr ? html` &lt;${m.from_addr}&gt;` : ''}${m.title && m.title !== m.subject ? html`<br><span>Temat: ${m.subject}</span>` : ''}</div>

        <div class="toolbar">
          <button class="btn sm ${m.starred ? 'on' : ''}" id="star" title="Ulubione">${icon('star', 'sm')}<span class="label-hide">${m.starred ? 'W ulubionych' : 'Ulubione'}</span></button>
          <button class="btn sm primary" id="make-quiz">${icon('sparkles', 'sm')}Zrób quiz</button>
          <button class="btn sm" id="ask-jump">${icon('chat', 'sm')}<span class="label-hide">Zapytaj AI</span></button>
          <span class="spacer"></span>
          <button class="btn icon sm ghost" id="font" title="Wielkość tekstu">${icon('text')}</button>
          <button class="btn icon sm ghost" id="theme" title="Motyw">${icon(document.documentElement.dataset.theme === 'dark' ? 'sun' : 'moon')}</button>
          <button class="btn icon sm ghost" id="more" title="Więcej">${icon('more')}</button>
        </div>

        ${filtered ? html`<div class="notice warn" style="margin-bottom:24px">${icon('shield')}<div><strong>Ten mail został odfiltrowany.</strong> ${m.verdict_reason || ''}${m.spam_reasons?.length ? html`<br><span class="muted">${m.spam_reasons.join(' · ')}</span>` : ''}<div class="btn-row" style="margin-top:10px"><button class="btn sm primary" data-verdict="study">To jest materiał</button><button class="btn sm" data-verdict="other">To zwykły mail</button></div></div></div>` : ''}

        ${m.is_teacher_quiz ? html`<a class="notice" href="#/quizy" style="margin-bottom:20px;align-items:center"><span style="font-size:22px">🎯</span><div><strong>Quiz od prowadzącego.</strong> Jest w zakładce <u>Quizy</u> — tam rozwiążesz go i odhaczysz jako zrobiony.</div></a>` : ''}
        ${aiBusy ? html`<div class="summary-box"><div class="label">${icon('sparkles', 'sm')}W skrócie</div><p class="muted" style="display:flex;gap:10px;align-items:center"><span class="spinner"></span>AI czyta ten materiał…</p></div>` : ''}
        ${!aiBusy && m.summary && m.ai_status === 'done' ? html`
          <div class="summary-box">
            <div class="label">${icon('sparkles', 'sm')}W skrócie</div>
            <p>${m.summary}</p>
            ${m.key_points.length ? html`<ul>${m.key_points.map((k) => html`<li>${k}</li>`)}</ul>` : ''}
            ${m.deadlines.length ? html`<div class="dls">${m.deadlines.map((d) => html`<span class="pill">📅 ${d.title} — ${relDay(d.due_date)} (${d.due_date.split('-').reverse().join('.')}${d.due_time ? `, ${d.due_time}` : ''})</span>`)}</div>` : ''}
          </div>` : ''}
        ${m.ai_status === 'error' ? html`<div class="notice warn" style="margin-bottom:24px">${icon('sparkles')}<div>AI nie przeczytało tego maila: ${m.ai_error}. <button class="btn sm" id="retry-ai" style="margin-left:6px">Spróbuj ponownie</button></div></div>` : ''}

        ${files.length ? html`<section class="r-section"><h2>${icon('clip', 'sm')}Załączniki (${files.length})</h2><div class="files">${files.map(fileCard)}</div></section>` : ''}
        ${links.length ? html`<section class="r-section"><h2>${icon('link', 'sm')}Linki i artefakty (${links.length})</h2><div class="links">${links.map(linkCard)}</div></section>` : ''}

        <section class="r-section">
          <h2>${icon('mail', 'sm')}Treść wiadomości</h2>
          <div class="card body-card prose" id="body">${m.html ? raw(m.html) : m.text ? raw(textToHtml(m.text)) : html`<p class="muted">(pusta wiadomość)</p>`}</div>
        </section>

        ${m.quizzes.length ? html`
          <section class="r-section"><h2>${icon('quiz', 'sm')}Quizy z tego materiału</h2>
            <div class="list">${m.quizzes.map((q) => html`<a class="card row-item" href="#/quiz/${q.id}"><span style="font-size:24px">🧩</span><div class="body"><h3>${q.title}</h3><p>${pl(q.question_count, 'pytanie', 'pytania', 'pytań')}${q.best != null ? ` · najlepiej ${Math.round(q.best * 100)}%` : ' · jeszcze nie rozwiązany'}</p></div><span class="btn sm">${icon('play', 'sm')}Rozwiąż</span></a>`)}</div>
          </section>` : ''}

        <section class="r-section" id="ask-section">
          <div class="card ask">
            <div class="ask-head"><span class="ai-ico">${icon('sparkles')}</span><div><h3>Zapytaj o ten materiał</h3><p>AI odpowie na podstawie tej wiadomości i załączników.</p></div></div>
            <div class="chips" id="suggest">
              ${['Wyjaśnij mi to prościej', 'Jakie są najważniejsze pojęcia?', 'Daj przykład z życia', 'Co może być na kolokwium?'].map((s) => html`<button class="chip" type="button">${s}</button>`)}
            </div>
            <div class="qa" id="qa"></div>
            <form class="ask-form" id="ask-form">
              <textarea class="field" rows="1" placeholder="Zadaj pytanie…" aria-label="Pytanie"></textarea>
              <button class="btn primary icon" type="submit" title="Wyślij" style="padding:12px">${icon('send')}</button>
            </form>
          </div>
        </section>
      </div>
    </div>`);

  // Pasek postępu czytania
  const bar = document.createElement('div');
  bar.className = 'reader-progress';
  bar.innerHTML = '<i></i>';
  document.body.append(bar);
  let maxP = m.progress || 0;
  let saveTimer = null;
  const onScroll = () => {
    const h = document.documentElement;
    const p = Math.min(1, (h.scrollTop + h.clientHeight) / h.scrollHeight);
    bar.firstChild.style.width = `${h.scrollTop > 40 ? p * 100 : 0}%`;
    if (p > maxP + 0.05 || (p > 0.97 && maxP < 1)) {
      maxP = p > 0.97 ? 1 : p;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => api(`/messages/${id}`, { method: 'PATCH', body: { progress: maxP } }).catch(() => {}), 800);
    }
  };
  window.addEventListener('scroll', onScroll, { passive: true });

  // Załączniki i linki
  main.querySelectorAll('[data-att]').forEach((b) =>
    b.addEventListener('click', () => openViewer(m.attachments.find((a) => a.id === Number(b.dataset.att)))),
  );
  main.querySelectorAll('[data-yt]').forEach((b) =>
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const wrap = b.closest('div');
      if (wrap.querySelector('iframe')) return;
      wrap.insertAdjacentHTML('beforeend', `<iframe class="yt" src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(b.dataset.yt)}?autoplay=1" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen title="YouTube"></iframe>`);
    }),
  );
  main.querySelectorAll('#body a').forEach((a) => {
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  });

  // Pasek narzędzi
  main.querySelector('#star').addEventListener('click', async (e) => {
    const b = e.currentTarget;
    const on = !b.classList.contains('on');
    b.classList.toggle('on', on);
    b.querySelector('span').textContent = on ? 'W ulubionych' : 'Ulubione';
    await api(`/messages/${id}`, { method: 'PATCH', body: { starred: on } }).catch(toastError);
  });
  main.querySelector('#make-quiz').addEventListener('click', () => quizDialog({ endpoint: `/messages/${id}/quiz`, title: 'Quiz z tego materiału' }));
  main.querySelector('#ask-jump').addEventListener('click', () => {
    main.querySelector('#ask-section').scrollIntoView({ behavior: 'smooth' });
    setTimeout(() => main.querySelector('#ask-form textarea').focus(), 400);
  });
  main.querySelector('#font').addEventListener('click', () => {
    const sizes = [17, 19, 21, 24];
    const cur = Number(localStorage.getItem('readSize')) || 19;
    const next = sizes[(sizes.indexOf(cur) + 1) % sizes.length] || 19;
    localStorage.setItem('readSize', String(next));
    applyPrefs();
    toast(`Tekst: ${{ 17: 'mały', 19: 'średni', 21: 'duży', 24: 'bardzo duży' }[next]}`);
  });
  main.querySelector('#theme').addEventListener('click', (e) => {
    const order = ['light', 'sepia', 'dark'];
    const cur = document.documentElement.dataset.theme;
    const next = order[(order.indexOf(cur) + 1) % order.length];
    localStorage.setItem('theme', next);
    applyPrefs();
    e.currentTarget.innerHTML = String(icon(next === 'dark' ? 'sun' : 'moon'));
    toast({ light: 'Motyw jasny', sepia: 'Motyw sepia', dark: 'Motyw ciemny' }[next]);
  });
  main.querySelector('#more').addEventListener('click', (e) => {
    popupMenu(e.currentTarget, [
      { label: 'Ucz się z asystentem', icon: 'chat', action: () => startChat({ mode: 'learn', courseId: m.course?.id || null, text: `Naucz mnie tego, co jest w materiale „${m.title || m.subject}” [[M${id}]]. Zacznij od najważniejszego.` }) },
      { label: 'Przepytaj mnie z tego', icon: 'target', action: () => startChat({ mode: 'exam', courseId: m.course?.id || null, text: `Przepytaj mnie z materiału „${m.title || m.subject}” [[M${id}]].` }) },
      '-',
      { label: 'Zmień przedmiot', icon: 'grid', action: () => changeCourse(m) },
      { label: 'Oznacz jako nieprzeczytane', icon: 'eye', action: async () => {
        await api(`/messages/${id}`, { method: 'PATCH', body: { read: false } });
        refreshCounts();
        toast('Oznaczono jako nieprzeczytane');
      } },
      '-',
      ...(m.verdict !== 'study' ? [{ label: 'Przenieś do materiałów', icon: 'book', action: () => setVerdict('study') }] : []),
      ...(m.verdict !== 'other' ? [{ label: 'To nie dotyczy studiów', icon: 'inbox', action: () => setVerdict('other') }] : []),
      ...(m.verdict !== 'spam' ? [{ label: 'To spam', icon: 'shield', action: () => setVerdict('spam') }] : []),
      ...(m.ai_status !== 'disabled' ? [{ label: 'Przeczytaj ponownie przez AI', icon: 'refresh', action: reprocess }] : []),
      '-',
      m.is_teacher_quiz
        ? { label: 'To nie jest quiz od prowadzącego', icon: 'x', action: () => setQuizFlag(false) }
        : { label: 'To jest quiz od prowadzącego', icon: 'target', action: () => setQuizFlag(true) },
      ...(m.from_addr && m.sender_trust !== 'study' ? [{ label: 'Ten nadawca wysyła materiały', icon: 'book', action: () => setSender('study') }] : []),
      ...(m.from_addr && m.sender_trust !== 'ignore' ? [{ label: 'Pomijaj tego nadawcę', icon: 'shield', action: () => setSender('ignore') }] : []),
      '-',
      { label: 'Usuń z aplikacji', icon: 'trash', danger: true, action: async () => {
        if (await confirmBox('Usunąć ten materiał?', 'Zniknie z aplikacji razem z quizami (w skrzynce pocztowej zostanie).', { ok: 'Usuń', danger: true })) {
          await api(`/messages/${id}`, { method: 'DELETE' });
          toast('Usunięto');
          refreshCounts();
          history.back();
        }
      } },
    ]);
  });
  main.querySelectorAll('[data-verdict]').forEach((b) => b.addEventListener('click', () => setVerdict(b.dataset.verdict)));
  main.querySelector('#retry-ai')?.addEventListener('click', reprocess);

  async function setVerdict(v) {
    try {
      await api(`/messages/${id}`, { method: 'PATCH', body: { verdict: v } });
      toast({ study: 'Przeniesiono do materiałów', other: 'Przeniesiono do innych maili', spam: 'Oznaczono jako spam' }[v]);
      refreshCounts();
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    } catch (err) {
      toastError(err);
    }
  }
  async function setQuizFlag(v) {
    try {
      await api(`/messages/${id}`, { method: 'PATCH', body: { quiz_flag: v } });
      toast(v ? 'Dodano do zakładki Quizy 🎯' : 'Usunięto z zakładki Quizy');
      refreshCounts();
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    } catch (err) {
      toastError(err);
    }
  }
  async function setSender(trust) {
    try {
      await api('/senders', { method: 'POST', body: { addr: m.from_addr, name: m.from_name, trust } });
      if (trust === 'study') {
        if (m.verdict !== 'study') await api(`/messages/${id}`, { method: 'PATCH', body: { verdict: 'study' } });
        toast(`Maile od ${m.from_name || m.from_addr} będą trafiać do materiałów`);
      } else {
        if (m.verdict === 'study') await api(`/messages/${id}`, { method: 'PATCH', body: { verdict: 'other' } });
        toast(`Nowe maile od ${m.from_name || m.from_addr} będą pomijane`);
      }
      refreshCounts();
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    } catch (err) {
      toastError(err);
    }
  }
  async function reprocess() {
    try {
      await api(`/messages/${id}/reprocess`, { method: 'POST', body: {} });
      toast('AI czyta materiał ponownie…');
      setTimeout(() => window.dispatchEvent(new HashChangeEvent('hashchange')), 400);
    } catch (err) {
      toastError(err);
    }
  }

  // Pytania do AI
  const form = main.querySelector('#ask-form');
  const ta = form.querySelector('textarea');
  const qaBox = main.querySelector('#qa');
  ta.addEventListener('input', () => {
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(160, ta.scrollHeight)}px`;
  });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  main.querySelectorAll('#suggest .chip').forEach((c) =>
    c.addEventListener('click', () => {
      ta.value = c.textContent;
      form.requestSubmit();
    }),
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const question = ta.value.trim();
    if (!question) return;
    ta.value = '';
    ta.style.height = 'auto';
    qaBox.insertAdjacentHTML('beforeend', String(html`<div class="bubble q">${question}</div>`));
    qaBox.insertAdjacentHTML('beforeend', '<div class="bubble a" data-pending><span class="spinner" style="display:inline-block;vertical-align:middle"></span> <span class="muted">Myślę…</span></div>');
    const pending = qaBox.querySelector('[data-pending]');
    form.querySelector('button').disabled = true;
    try {
      const { answer } = await api(`/messages/${id}/ask`, { method: 'POST', body: { question, history: qa } });
      qa.push({ q: question, a: answer });
      pending.removeAttribute('data-pending');
      pending.innerHTML = miniMarkdown(answer);
    } catch (err) {
      pending.remove();
      toastError(err);
    } finally {
      form.querySelector('button').disabled = false;
    }
  });

  // Gdy AI skończy czytać ten mail, odśwież widok.
  let poll = null;
  if (aiBusy) {
    poll = setInterval(async () => {
      try {
        const fresh = await api(`/messages/${id}`);
        if (!['pending', 'working'].includes(fresh.ai_status)) {
          clearInterval(poll);
          window.dispatchEvent(new HashChangeEvent('hashchange'));
        }
      } catch {
        clearInterval(poll);
      }
    }, 4000);
  }

  return () => {
    window.removeEventListener('scroll', onScroll);
    bar.remove();
    clearInterval(poll);
    clearTimeout(saveTimer);
  };
}

async function changeCourse(m) {
  const courses = await api('/courses');
  modal(
    String(html`
      <h2>Przedmiot</h2>
      <p class="muted">Wybierz przedmiot albo wpisz nowy.</p>
      <div class="chips" style="margin:14px 0">${courses.map((c) => html`<button class="chip ${m.course?.id === c.id ? 'active' : ''}" data-cid="${c.id}" type="button">${c.emoji} ${c.name}</button>`)}</div>
      <label class="lbl" for="new-course">Nowy przedmiot</label>
      <input class="field" id="new-course" placeholder="np. Socjologia">
      <div class="actions" style="justify-content:space-between"><button class="btn ghost" id="no-course" type="button">Bez przedmiotu</button><div class="btn-row"><button class="btn" data-close>Anuluj</button><button class="btn primary" id="save-course">Zapisz</button></div></div>`),
    {
      onMount: (box, close) => {
        const save = async (body) => {
          try {
            await api(`/messages/${m.id}`, { method: 'PATCH', body });
            close();
            toast('Zapisano');
            window.dispatchEvent(new HashChangeEvent('hashchange'));
          } catch (err) {
            toastError(err);
          }
        };
        box.querySelectorAll('[data-cid]').forEach((b) => b.addEventListener('click', () => save({ course_id: Number(b.dataset.cid) })));
        box.querySelector('#no-course').addEventListener('click', () => save({ course_id: null }));
        box.querySelector('#save-course').addEventListener('click', () => {
          const name = box.querySelector('#new-course').value.trim();
          if (name) save({ course_name: name });
          else close();
        });
      },
    },
  );
}

export { fmtLong };
