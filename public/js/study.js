import { api, html, raw, icon, fmtDate, relDay, pl, toast, toastError, confirmBox, coursePill, popupMenu, LINK_ICON } from './ui.js';
import { refreshCounts } from './app.js';
import { quizDialog } from './views.js';
import { openViewer } from './reader.js';
import { startChat } from './assistant.js';

// ---------- Lista quizów ----------
export async function viewQuizzes(main, query) {
  const [external, quizzes, courses, cards] = await Promise.all([
    api('/external-quizzes'),
    api('/quizzes'),
    api('/courses'),
    api('/flashcards'),
  ]);
  let tab = query?.get('tab') === 'moje' ? 'moje' : 'prowadzacy';
  const newCount = external.reduce((n, q) => n + q.items.filter((i) => !i.done_at).length, 0);

  // Grupujemy po nadawcy: „Rafał Nowak — 3 quizy”.
  const groups = [];
  for (const q of external) {
    const key = q.from_addr || q.from_name;
    let g = groups.find((x) => x.key === key);
    if (!g) groups.push((g = { key, name: q.from_name || q.from_addr, addr: q.from_addr, quizzes: [] }));
    g.quizzes.push(q);
  }

  const initials = (n) => String(n || '?').replace(/^(dr hab\.|dr|prof\.|mgr|inż\.)\s+/gi, '').split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

  const itemLabel = (it) => (it.type === 'html' ? 'Plik z quizem' : it.kind === 'artifact' ? 'Artefakt Claude' : it.label);
  const xqCard = (q) => {
    const allDone = q.items.length && q.items.every((i) => i.done_at);
    return html`
      <div class="card xq ${allDone ? 'done' : ''}" data-msg="${q.message_id}">
        <div class="xq-main">
          <span class="xq-ico">${allDone ? '✅' : '🎯'}</span>
          <div class="body">
            <h3><a href="#/m/${q.message_id}">${q.title}</a></h3>
            <p class="meta">${q.course ? coursePill(q.course, { link: false }) : ''}<span>${relDay(String(q.date).slice(0, 10))}</span>${allDone ? html`<span class="ok-txt">Zrobione</span>` : ''}</p>
            ${q.summary ? html`<p class="sum">${q.summary}</p>` : ''}
          </div>
          <button class="btn sm ghost icon" data-xmore="${q.message_id}" title="Więcej">${icon('more', 'sm')}</button>
        </div>
        <div class="xq-items">
          ${q.items.map(
            (it) => html`
            <div class="xq-item">
              <span class="ico">${it.type === 'html' ? '🧩' : LINK_ICON[it.kind] || '🔗'}</span>
              <span class="lbl">${itemLabel(it)}${it.opened_at && !it.done_at ? html` <span class="muted">· otwarty</span>` : ''}</span>
              <button class="btn sm ${it.done_at ? '' : 'primary'}" data-open="${it.key}">${icon('play', 'sm')}${it.done_at ? 'Otwórz' : 'Rozwiąż'}</button>
              <button class="btn sm ghost tick ${it.done_at ? 'on' : ''}" data-done="${it.key}" title="${it.done_at ? 'Oznacz jako niezrobiony' : 'Oznacz jako zrobiony'}" aria-pressed="${Boolean(it.done_at)}">${icon('check', 'sm')}<span class="label-hide">${it.done_at ? 'Zrobione' : 'Zrobione?'}</span></button>
            </div>`,
          )}
        </div>
      </div>`;
  };

  const render = () => {
    main.innerHTML = String(html`
    <div class="page">
      <div class="topbar"><h1>Quizy<span class="sub">Quizy od prowadzących i Twoje własne — z każdego materiału albo całego przedmiotu.</span></h1></div>

      <div class="seg tabs-seg" role="tablist">
        <button class="${tab === 'prowadzacy' ? 'active' : ''}" data-tab="prowadzacy" role="tab"><span class="e">🎯</span> Od prowadzących${newCount ? html` <span class="badge">${newCount}</span>` : ''}</button>
        <button class="${tab === 'moje' ? 'active' : ''}" data-tab="moje" role="tab"><span class="e">🧩</span> Moje quizy${quizzes.length ? html` <span class="muted">${quizzes.length}</span>` : ''}</button>
      </div>

      ${tab === 'prowadzacy'
        ? groups.length
          ? html`${groups.map(
              (g) => html`
              <div class="teacher section">
                <div class="teacher-head">
                  <span class="avatar">${initials(g.name)}</span>
                  <div><h2>${g.name}</h2><span class="muted">${pl(g.quizzes.length, 'quiz', 'quizy', 'quizów')}${(() => {
                    const n = g.quizzes.filter((q) => q.items.some((i) => !i.done_at)).length;
                    return n ? ` · ${pl(n, 'do zrobienia', 'do zrobienia', 'do zrobienia')}` : ' · wszystko zrobione 🎉';
                  })()}</span></div>
                </div>
                <div class="list">${g.quizzes.map(xqCard)}</div>
              </div>`,
            )}`
          : html`<div class="card empty"><div class="big">🎯</div><h3>Jeszcze nie ma quizów od prowadzących</h3>
              <p>Gdy prowadzący przyśle quiz mailem — jako artefakt Claude, plik HTML, Quizlet czy Kahoot — pojawi się tutaj automatycznie, pogrupowany według nadawcy.</p>
              <p class="muted" style="font-size:14px">Jakiś quiz się nie pojawił? Otwórz ten mail i w menu ⋯ wybierz „To jest quiz od prowadzącego”.</p></div>`
        : html`
          <div class="grid" style="margin-bottom:10px">
            <a class="card pad" href="#/fiszki" style="display:flex;gap:16px;align-items:center">
              <span style="font-size:38px">🃏</span>
              <div style="flex:1"><h3 class="serif" style="font-size:20px">Fiszki do powtórki</h3><p class="muted" style="margin:4px 0 0">${cards.length ? `${pl(cards.length, 'karta czeka', 'karty czekają', 'kart czeka')} na dziś` : 'Na dziś wszystko powtórzone 🎉'}</p></div>
              ${cards.length ? html`<span class="btn primary">${icon('play', 'sm')}Start</span>` : ''}
            </a>
            <div class="card pad">
              <h3 class="serif" style="font-size:20px;margin-bottom:10px">Quiz z przedmiotu</h3>
              ${courses.length
                ? html`<div style="display:flex;gap:8px"><select class="field" id="qc">${courses.map((c) => html`<option value="${c.id}">${c.emoji} ${c.name}</option>`)}</select><button class="btn primary" id="qc-go">${icon('sparkles', 'sm')}Utwórz</button></div>`
                : html`<p class="muted" style="margin:0">Przedmioty pojawią się, gdy AI uporządkuje maile.</p>`}
            </div>
          </div>
          <div class="section">
            ${quizzes.length
              ? html`<div class="list">${quizzes.map(
                  (q) => html`
                  <div class="card row-item" style="align-items:center">
                    <span style="font-size:28px">🧩</span>
                    <div class="body">
                      <h3><a href="#/quiz/${q.id}">${q.title}</a></h3>
                      <p style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">${q.course ? coursePill(q.course, { link: false }) : ''}<span>${pl(q.question_count, 'pytanie', 'pytania', 'pytań')} · ${pl(q.flashcard_count, 'fiszka', 'fiszki', 'fiszek')} · ${fmtDate(q.created_at)}</span>
                      ${q.attempts ? html`<span>· ${pl(q.attempts, 'podejście', 'podejścia', 'podejść')}</span>` : ''}</p>
                    </div>
                    ${q.best != null ? html`<span class="badge ${q.best >= 0.8 ? '' : 'soft'}" title="Najlepszy wynik">${Math.round(q.best * 100)}%</span>` : ''}
                    <div class="btn-row">
                      ${q.flashcard_count ? html`<a class="btn sm ghost" href="#/fiszki/${q.id}" title="Fiszki">${icon('cards', 'sm')}</a>` : ''}
                      <a class="btn sm" href="#/quiz/${q.id}">${icon('play', 'sm')}Rozwiąż</a>
                      <button class="btn sm ghost icon" data-del="${q.id}" title="Usuń">${icon('trash', 'sm')}</button>
                    </div>
                  </div>`,
                )}</div>`
              : html`<div class="card empty"><div class="big">🧩</div><h3>Jeszcze żadnego quizu</h3><p>Otwórz dowolny materiał i kliknij „Zrób quiz” — albo utwórz quiz z całego przedmiotu powyżej.</p><a class="btn primary" href="#/materialy">Przejdź do materiałów</a></div>`}
          </div>`}
    </div>`);
    bind();
  };

  const setStatus = async (key, body) => {
    await api('/external-quizzes/status', { method: 'POST', body: { key, ...body } });
    for (const q of external) for (const it of q.items) if (it.key === key) {
      if ('done' in body) it.done_at = body.done ? new Date().toISOString() : null;
      if (body.opened) it.opened_at ||= new Date().toISOString();
    }
  };

  function bind() {
    main.querySelectorAll('[data-tab]').forEach((b) =>
      b.addEventListener('click', () => {
        tab = b.dataset.tab;
        history.replaceState(null, '', `#/quizy${tab === 'moje' ? '?tab=moje' : ''}`);
        render();
      }),
    );
    main.querySelectorAll('[data-open]').forEach((b) =>
      b.addEventListener('click', async () => {
        const key = b.dataset.open;
        const q = external.find((x) => x.items.some((i) => i.key === key));
        const it = q.items.find((i) => i.key === key);
        if (it.type === 'html') openViewer({ id: it.id, type: 'html', filename: `${it.label}.html` });
        else window.open(it.url, '_blank', 'noopener');
        setStatus(key, { opened: true }).catch(() => {});
      }),
    );
    main.querySelectorAll('[data-done]').forEach((b) =>
      b.addEventListener('click', async () => {
        const key = b.dataset.done;
        const it = external.flatMap((q) => q.items).find((i) => i.key === key);
        try {
          await setStatus(key, { done: !it.done_at });
          if (it.done_at) toast('Brawo! Quiz oznaczony jako zrobiony ✅');
          render();
          refreshCounts();
        } catch (err) {
          toastError(err);
        }
      }),
    );
    main.querySelectorAll('[data-xmore]').forEach((b) =>
      b.addEventListener('click', (e) => {
        const q = external.find((x) => String(x.message_id) === b.dataset.xmore);
        popupMenu(e.currentTarget, [
          { label: 'Otwórz maila', icon: 'mail', action: () => (location.hash = `#/m/${q.message_id}`) },
          { label: 'Przećwicz z asystentem', icon: 'chat', action: () => startChat({ mode: 'exam', courseId: q.course?.id || null, text: `Przepytaj mnie z zakresu quizu „${q.title}” [[M${q.message_id}]] — podobnymi pytaniami, ale innymi niż w quizie.` }) },
          { label: 'Zrób podobny quiz w aplikacji', icon: 'sparkles', action: () => quizDialog({ endpoint: `/messages/${q.message_id}/quiz`, defaultQuestions: 10, title: `Quiz: ${q.title}` }) },
          '-',
          {
            label: 'To nie jest quiz',
            icon: 'x',
            action: async () => {
              await api(`/messages/${q.message_id}`, { method: 'PATCH', body: { quiz_flag: false } });
              external.splice(external.indexOf(q), 1);
              for (const g of groups) g.quizzes = g.quizzes.filter((x) => x !== q);
              groups.splice(0, groups.length, ...groups.filter((g) => g.quizzes.length));
              toast('Usunięto z listy quizów');
              render();
              refreshCounts();
            },
          },
        ]);
      }),
    );
    main.querySelector('#qc-go')?.addEventListener('click', () => {
      const id = main.querySelector('#qc').value;
      const c = courses.find((x) => String(x.id) === id);
      quizDialog({ endpoint: `/courses/${id}/quiz`, defaultQuestions: 15, title: `Quiz: ${c?.name || ''}` });
    });
    main.querySelectorAll('[data-del]').forEach((b) =>
      b.addEventListener('click', async () => {
        if (!(await confirmBox('Usunąć quiz?', 'Razem z wynikami i fiszkami.', { ok: 'Usuń', danger: true }))) return;
        await api(`/quizzes/${b.dataset.del}`, { method: 'DELETE' });
        b.closest('.row-item').remove();
        toast('Usunięto quiz');
      }),
    );
  }

  render();
}

// ---------- Rozwiązywanie quizu ----------
const KEYS = ['A', 'B', 'C', 'D', 'E', 'F'];
const PRAISE = ['Dobrze!', 'Brawo!', 'Świetnie!', 'Tak jest!', 'Doskonale!'];

export async function viewQuiz(main, id) {
  const quiz = await api(`/quizzes/${id}`);
  const qs = quiz.questions;
  let i = 0;
  let answers = [];
  let locked = false;

  const header = () => html`
    <a class="back" href="${quiz.message_id ? `#/m/${quiz.message_id}` : '#/quizy'}">${icon('back', 'sm')}${quiz.message_id ? 'Wróć do materiału' : 'Quizy'}</a>
    <div style="display:flex;gap:10px;align-items:center;margin-bottom:6px">${quiz.course ? coursePill(quiz.course, { link: false }) : ''}</div>
    <h1 class="serif" style="font-size:clamp(24px,3vw,30px);margin-bottom:18px">${quiz.title}</h1>
    ${quiz.note ? html`<div class="notice" style="margin-bottom:16px">${icon('sparkles')}<div>${quiz.note}</div></div>` : ''}`;

  function renderQuestion() {
    locked = false;
    const q = qs[i];
    main.innerHTML = String(html`
      <div class="page"><div class="quiz-wrap">
        ${header()}
        <div class="quiz-top"><span>${i + 1} / ${qs.length}</span><div class="bar"><i style="width:${(i / qs.length) * 100}%"></i></div><span>${answers.filter((a, k) => a === qs[k].correct_index).length} ✓</span></div>
        <div class="card qcard">
          <div class="qnum">Pytanie ${i + 1}${q.difficulty ? html`<span class="tag">${q.difficulty}</span>` : ''}</div>
          <h2>${q.question}</h2>
          <div class="options">${q.options.map((o, k) => html`<button class="opt" data-k="${k}"><span class="key">${KEYS[k]}</span><span>${o}</span></button>`)}</div>
          <div id="explain"></div>
          <div class="quiz-actions hidden" id="next-wrap"><button class="btn primary lg" id="next">${i + 1 < qs.length ? raw(`Dalej ${icon('next', 'sm')}`) : 'Zobacz wynik'}</button></div>
        </div>
        <p class="muted" style="text-align:center;font-size:13px;margin-top:14px">Skróty: klawisze 1–${q.options.length} lub A–${KEYS[q.options.length - 1]}, Enter = dalej</p>
      </div></div>`);
    main.querySelectorAll('.opt').forEach((b) => b.addEventListener('click', () => choose(Number(b.dataset.k))));
    main.querySelector('#next').addEventListener('click', next);
  }

  function choose(k) {
    if (locked) return;
    locked = true;
    const q = qs[i];
    answers[i] = k;
    const ok = k === q.correct_index;
    main.querySelectorAll('.opt').forEach((b) => {
      const kk = Number(b.dataset.k);
      b.disabled = true;
      if (kk === q.correct_index) b.classList.add('correct');
      else if (kk === k) b.classList.add('wrong');
      else b.classList.add('dim');
    });
    main.querySelector('#explain').innerHTML = String(html`
      <div class="explain ${ok ? 'good' : 'bad'}">
        <strong>${ok ? PRAISE[Math.floor(Math.random() * PRAISE.length)] : `Niestety — poprawna odpowiedź to ${KEYS[q.correct_index]}.`}</strong>
        <p>${q.explanation}</p>
      </div>`);
    main.querySelector('#next-wrap').classList.remove('hidden');
    main.querySelector('#next').focus({ preventScroll: true });
    main.querySelector('#next-wrap').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function next() {
    if (!locked) return;
    i += 1;
    if (i < qs.length) renderQuestion();
    else finish();
  }

  async function finish() {
    const score = answers.filter((a, k) => a === qs[k].correct_index).length;
    const pct = Math.round((score / qs.length) * 100);
    api(`/quizzes/${id}/attempts`, { method: 'POST', body: { answers } }).catch(() => {});
    const [title, sub] =
      pct >= 90 ? ['Rewelacja! 🏆', 'Ten materiał masz w małym palcu.'] :
      pct >= 70 ? ['Bardzo dobrze! 🌟', 'Jeszcze krótka powtórka i będzie perfekcyjnie.'] :
      pct >= 50 ? ['Nieźle! 💪', 'Przejrzyj pytania z błędami i spróbuj jeszcze raz.'] :
      ['Dobry początek 🌱', 'Wróć do materiału albo powtórz fiszki — następnym razem pójdzie lepiej.'];
    const wrong = qs.map((q, k) => ({ q, k })).filter(({ q, k }) => answers[k] !== q.correct_index);
    const C = 2 * Math.PI * 70;
    main.innerHTML = String(html`
      <div class="page"><div class="quiz-wrap">
        ${header()}
        <div class="card result">
          ${pct >= 80 ? raw(`<div class="confetti">${Array.from({ length: 36 }, (_, n) => `<i style="left:${(n * 97) % 100}%;background:${['#2f6f5e', '#c2410c', '#3b5bdb', '#b8860b', '#9c36b5'][n % 5]};animation-delay:${(n % 9) * 0.12}s"></i>`).join('')}</div>`) : ''}
          <div class="ring">
            <svg viewBox="0 0 160 160"><circle class="track" cx="80" cy="80" r="70"/><circle class="val" cx="80" cy="80" r="70" stroke-dasharray="${C}" stroke-dashoffset="${C}" id="ring-val"/></svg>
            <div class="pct">${pct}%</div>
          </div>
          <h2>${title}</h2>
          <p class="muted" style="margin:0 0 6px">${score} z ${qs.length} poprawnie. ${sub}</p>
          <div class="btn-row" style="justify-content:center;margin-top:20px">
            <button class="btn primary lg" id="again">${icon('refresh', 'sm')}Jeszcze raz</button>
            ${quiz.flashcards.length ? html`<a class="btn lg" href="#/fiszki/${id}">${icon('cards', 'sm')}Fiszki (${quiz.flashcards.length})</a>` : ''}
          </div>
          ${wrong.length ? html`
            <div class="review">
              <h3 class="serif" style="font-size:19px;margin-top:6px">Do powtórki</h3>
              ${wrong.map(({ q, k }) => html`<div class="item"><div class="q">${q.question}</div><div class="a">Twoja odpowiedź: ${answers[k] != null ? q.options[answers[k]] : '—'}<br>Poprawna: <b>${q.options[q.correct_index]}</b></div><div class="a muted" style="margin-top:6px">${q.explanation}</div></div>`)}
            </div>` : ''}
        </div>
      </div></div>`);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const ring = main.querySelector('#ring-val');
        if (ring) ring.style.strokeDashoffset = String(C * (1 - pct / 100));
      }),
    );
    main.querySelector('#again').addEventListener('click', () => {
      i = 0;
      answers = [];
      renderQuestion();
    });
  }

  if (!qs.length) {
    main.innerHTML = String(html`<div class="page"><div class="quiz-wrap">${header()}<div class="card empty"><p>Ten quiz nie ma pytań — ale ma fiszki.</p><a class="btn primary" href="#/fiszki/${id}">Otwórz fiszki</a></div></div></div>`);
    return null;
  }
  renderQuestion();

  const onKey = (e) => {
    if (e.target.closest('input, textarea, select')) return;
    const q = qs[i];
    if (!q) return;
    const k = /^[1-6]$/.test(e.key) ? Number(e.key) - 1 : KEYS.indexOf(e.key.toUpperCase());
    if (!locked && k >= 0 && k < q.options.length) {
      e.preventDefault();
      choose(k);
    } else if (locked && (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight')) {
      e.preventDefault();
      next();
    }
  };
  document.addEventListener('keydown', onKey);
  return () => document.removeEventListener('keydown', onKey);
}

// ---------- Fiszki ----------
export async function viewFlashcards(main, quizId) {
  const cards = await api(`/flashcards${quizId ? `?quiz=${quizId}` : ''}`);
  let i = 0;
  let known = 0;
  const again = [];

  if (!cards.length) {
    main.innerHTML = String(html`<div class="page narrow"><div class="topbar"><h1>Fiszki</h1></div>
      <div class="card empty"><div class="big">🎉</div><h3>Na dziś wszystko powtórzone</h3><p>Karty wracają do powtórki w odstępach: 1, 3, 7, 16 i 35 dni — im lepiej je znasz, tym rzadziej.</p><a class="btn primary" href="#/quizy">Przejdź do quizów</a></div></div>`);
    return null;
  }

  function render() {
    const c = cards[i];
    main.innerHTML = String(html`
      <div class="page">
        <a class="back" href="${quizId ? `#/quiz/${quizId}` : '#/quizy'}">${icon('back', 'sm')}${quizId ? 'Wróć do quizu' : 'Nauka'}</a>
        <div class="quiz-wrap" style="max-width:620px">
          <div class="quiz-top"><span>${i + 1} / ${cards.length}</span><div class="bar"><i style="width:${(i / cards.length) * 100}%"></i></div><span>${known} ✓</span></div>
        </div>
        <div class="fc-stage">
          <div class="fc" id="fc" tabindex="0" role="button" aria-label="Odwróć kartę">
            <div class="fc-face front"><span class="src">${c.course_name ? `${c.course_name} · ` : ''}${c.quiz_title}</span><div class="txt">${c.front}</div><span class="hint">Dotknij, żeby zobaczyć odpowiedź</span></div>
            <div class="fc-face back"><span class="src">Odpowiedź</span><div class="txt">${c.back}</div></div>
          </div>
        </div>
        <div class="fc-actions hidden" id="fc-actions">
          <button class="btn lg again" id="fc-again">${icon('refresh', 'sm')}Jeszcze raz</button>
          <button class="btn lg know" id="fc-know">${icon('check', 'sm')}Umiem</button>
        </div>
        <p class="muted" style="text-align:center;font-size:13px;margin-top:14px">Spacja = odwróć · ← jeszcze raz · → umiem</p>
      </div>`);
    const fc = main.querySelector('#fc');
    fc.addEventListener('click', flip);
    main.querySelector('#fc-again').addEventListener('click', () => grade(false));
    main.querySelector('#fc-know').addEventListener('click', () => grade(true));
  }

  function flip() {
    const fc = main.querySelector('#fc');
    fc.classList.toggle('flipped');
    main.querySelector('#fc-actions').classList.remove('hidden');
  }

  async function grade(ok) {
    const c = cards[i];
    if (ok) known += 1;
    else again.push(c);
    api('/flashcards/review', { method: 'POST', body: { quiz_id: c.quiz_id, index: c.index, known: ok } }).catch(toastError);
    i += 1;
    if (i < cards.length) return render();
    if (again.length) {
      // Karty "jeszcze raz" wracają na koniec tej sesji.
      cards.push(...again.splice(0));
      return render();
    }
    refreshCounts();
    main.innerHTML = String(html`<div class="page narrow"><div class="card result">
      <div style="font-size:54px">🎉</div><h2>Sesja skończona!</h2>
      <p class="muted">Powtórzone karty: ${cards.length}. Wrócą, gdy przyjdzie czas na kolejną powtórkę.</p>
      <div class="btn-row" style="justify-content:center;margin-top:18px"><a class="btn primary" href="#/">Pulpit</a><a class="btn" href="#/quizy">Quizy</a></div>
    </div></div>`);
  }

  render();
  const onKey = (e) => {
    if (e.target.closest('input, textarea, select')) return;
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      if (main.querySelector('#fc')) flip();
    } else if (e.key === 'ArrowLeft' && main.querySelector('#fc.flipped')) grade(false);
    else if (e.key === 'ArrowRight' && main.querySelector('#fc.flipped')) grade(true);
  };
  document.addEventListener('keydown', onKey);
  return () => document.removeEventListener('keydown', onKey);
}
