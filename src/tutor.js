// Asystent nauki: czat, który zna wszystkie materiały ze studiów.
// Model dostaje katalog materiałów (tytuły, streszczenia, kluczowe pojęcia, terminy) i dwa narzędzia:
// wyszukiwanie w pełnej treści oraz czytanie konkretnego materiału. Odpowiedź płynie strumieniem.
import { z } from 'zod';
import { config } from './config.js';
import { db, fold, ftsQuery, logAiUsage, parseJson } from './db.js';
import { AiError, anthropic, FALLBACK, friendlyError, messageBody } from './ai.js';
import { externalQuizzes } from './external-quizzes.js';

export const MODES = {
  ask: 'Zapytaj',
  learn: 'Ucz mnie',
  exam: 'Przepytaj mnie',
};

const MAX_TOOL_ROUNDS = 8;
const READ_PAGE = 30_000;
const CATALOG_MAX = 160_000;

// ---------- Katalog materiałów (wiedza, którą asystent ma "pod ręką") ----------

function short(s, n) {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function today() {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Warsaw' });
}

export function buildCatalog(courseId = null) {
  const where = courseId ? 'AND m.course_id = ?' : '';
  const args = courseId ? [courseId] : [];
  const mats = db
    .prepare(
      `SELECT m.id, m.title, m.subject, m.date, m.kind, m.summary, m.key_points, m.from_name,
              c.name AS course
       FROM messages m LEFT JOIN courses c ON c.id = m.course_id
       WHERE m.verdict = 'study' ${where}
       ORDER BY c.name IS NULL, c.name, m.date`,
    )
    .all(...args);
  const attStmt = db.prepare('SELECT filename, pages FROM attachments WHERE message_id = ? AND inline = 0');

  // Przy bardzo dużej liczbie materiałów skracamy streszczenia, żeby katalog się zmieścił.
  let summaryLen = 400;
  let lines = [];
  for (let pass = 0; pass < 4; pass++) {
    lines = mats.map((m) => {
      const atts = attStmt.all(m.id).map((a) => `${a.filename}${a.pages ? ` (${a.pages} s.)` : ''}`);
      const kp = parseJson(m.key_points, []);
      return [
        `[M${m.id}] ${String(m.date || '').slice(0, 10)} · ${m.course || 'bez przedmiotu'} · ${short(m.title || m.subject, 110)}`,
        m.from_name ? `  od: ${short(m.from_name, 60)}` : null,
        m.summary && summaryLen ? `  streszczenie: ${short(m.summary, summaryLen)}` : null,
        kp.length && summaryLen >= 200 ? `  kluczowe: ${kp.map((k) => short(k, 90)).join('; ')}` : null,
        atts.length ? `  załączniki: ${short(atts.join(', '), 200)}` : null,
      ]
        .filter(Boolean)
        .join('\n');
    });
    if (lines.join('\n').length <= CATALOG_MAX) break;
    summaryLen = [200, 80, 0][pass] ?? 0;
  }
  let text = lines.join('\n');
  if (text.length > CATALOG_MAX) text = `${text.slice(0, CATALOG_MAX)}\n[…katalog przycięty — użyj wyszukiwarki]`;

  const deadlines = db
    .prepare(
      `SELECT d.due_date, d.due_time, d.title, c.name AS course FROM deadlines d LEFT JOIN courses c ON c.id = d.course_id
       WHERE d.done = 0 AND d.due_date >= date(?, '-3 days') ${courseId ? 'AND d.course_id = ?' : ''}
       ORDER BY d.due_date LIMIT 40`,
    )
    .all(today(), ...args);
  const courses = db
    .prepare(
      `SELECT c.name, COUNT(m.id) AS n FROM courses c LEFT JOIN messages m ON m.course_id = c.id AND m.verdict = 'study'
       GROUP BY c.id ORDER BY c.name`,
    )
    .all();
  const quizzes = externalQuizzes()
    .filter((q) => !courseId || q.course?.id === courseId)
    .slice(0, 30);

  return {
    count: mats.length,
    text: `Dzisiaj: ${today()}

<przedmioty>
${courses.map((c) => `- ${c.name} (${c.n} mat.)`).join('\n') || '(brak)'}
</przedmioty>

<terminy>
${deadlines.map((d) => `- ${d.due_date}${d.due_time ? ` ${d.due_time}` : ''} · ${d.course || '—'} · ${d.title}`).join('\n') || '(brak nadchodzących terminów)'}
</terminy>

<quizy_od_prowadzacych>
${quizzes.map((q) => `- [M${q.message_id}] ${String(q.date).slice(0, 10)} · ${q.from_name || q.from_addr} · ${short(q.title, 90)}`).join('\n') || '(brak)'}
</quizy_od_prowadzacych>

<materialy liczba="${mats.length}">
${text || '(jeszcze brak materiałów)'}
</materialy>`,
  };
}

// ---------- Narzędzia ----------

const SearchInput = z.object({
  query: z.string().min(1).max(200),
});
const ReadInput = z.object({
  id: z.number().int().positive(),
  offset: z.number().int().min(0).optional(),
});

const TOOLS = [
  {
    name: 'search_materials',
    description:
      'Wyszukuje w PEŁNEJ treści wszystkich materiałów ze studiów (maile i tekst załączników: PDF, Word, PowerPoint, artefakty). ' +
      'Zwraca do 8 najlepszych materiałów z fragmentami tekstu wokół trafień. Używaj krótkich zapytań z kluczowymi słowami (2–4 słowa), ' +
      'np. "dobór warstwowy" albo "Bowlby przywiązanie". Polskie znaki nie są wymagane.',
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Słowa kluczowe do wyszukania.' } },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_material',
    description:
      'Czyta pełną treść jednego materiału (mail + tekst wszystkich załączników) po jego numerze z katalogu, np. 12 dla [M12]. ' +
      `Długie materiały są dzielone na części po ${READ_PAGE} znaków — wynik podaje next_offset, jeśli jest dalszy ciąg.`,
    input_schema: {
      type: 'object',
      properties: {
        id: { type: 'integer', description: 'Numer materiału (bez litery M).' },
        offset: { type: 'integer', description: 'Od którego znaku czytać (domyślnie 0).' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
];

function fullText(id) {
  const m = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  if (!m) return null;
  const atts = db.prepare('SELECT filename, text, text_status FROM attachments WHERE message_id = ? AND inline = 0').all(id);
  let text = `${messageBody(m) || '(brak treści w mailu)'}\n`;
  for (const a of atts) {
    if (a.text) text += `\n=== Załącznik: ${a.filename} ===\n${a.text}\n`;
    else if (a.text_status === 'empty') text += `\n=== Załącznik: ${a.filename} — skan bez warstwy tekstowej (nie da się go tu przeczytać) ===\n`;
  }
  return { m, text };
}

function snippets(text, terms, max = 3) {
  const folded = fold(text);
  const out = [];
  let from = 0;
  while (out.length < max) {
    let best = -1;
    for (const t of terms) {
      const i = folded.indexOf(t, from);
      if (i !== -1 && (best === -1 || i < best)) best = i;
    }
    if (best === -1) break;
    const start = Math.max(0, best - 280);
    const end = Math.min(text.length, best + 420);
    out.push(`${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`);
    from = end;
  }
  return out;
}

function searchMaterials({ query }) {
  const q = ftsQuery(query);
  if (!q) return { results: [], note: 'Za krótkie zapytanie.' };
  const terms = fold(query).split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
  let rows = [];
  try {
    rows = db
      .prepare(
        `SELECT m.id, m.title, m.subject, m.date, c.name AS course
         FROM search_index s JOIN messages m ON m.id = s.rowid LEFT JOIN courses c ON c.id = m.course_id
         WHERE search_index MATCH ? AND m.verdict = 'study'
         ORDER BY rank LIMIT 8`,
      )
      .all(q);
  } catch {
    rows = [];
  }
  // Gdy wszystkie słowa naraz nic nie dają, szukamy dowolnego z nich.
  if (!rows.length && terms.length > 1) {
    try {
      rows = db
        .prepare(
          `SELECT m.id, m.title, m.subject, m.date, c.name AS course
           FROM search_index s JOIN messages m ON m.id = s.rowid LEFT JOIN courses c ON c.id = m.course_id
           WHERE search_index MATCH ? AND m.verdict = 'study'
           ORDER BY rank LIMIT 8`,
        )
        .all(terms.map((t) => `"${t}"*`).join(' OR '));
    } catch {
      rows = [];
    }
  }
  return {
    results: rows.map((r) => {
      const ft = fullText(r.id);
      return {
        id: `M${r.id}`,
        title: r.title || r.subject,
        course: r.course,
        date: String(r.date || '').slice(0, 10),
        fragments: ft ? snippets(ft.text, terms) : [],
      };
    }),
  };
}

function readMaterial({ id, offset = 0 }) {
  const ft = fullText(id);
  if (!ft) return { error: `Nie ma materiału M${id}.` };
  const { m, text } = ft;
  const part = text.slice(offset, offset + READ_PAGE);
  const next = offset + READ_PAGE < text.length ? offset + READ_PAGE : null;
  return {
    id: `M${m.id}`,
    title: m.title || m.subject,
    from: m.from_name || m.from_addr,
    date: String(m.date || '').slice(0, 10),
    total_chars: text.length,
    offset,
    next_offset: next,
    text: part,
  };
}

function runTool(block) {
  if (block.name === 'search_materials') {
    const p = SearchInput.safeParse(block.input);
    if (!p.success) return { error: true, content: 'Nieprawidłowe dane wejściowe: podaj "query".' };
    return { content: JSON.stringify(searchMaterials(p.data)), status: { type: 'search', query: p.data.query } };
  }
  if (block.name === 'read_material') {
    const p = ReadInput.safeParse(block.input);
    if (!p.success) return { error: true, content: 'Nieprawidłowe dane wejściowe: podaj liczbę "id".' };
    const r = readMaterial(p.data);
    return { content: JSON.stringify(r), error: Boolean(r.error), status: { type: 'read', id: p.data.id, title: r.title || null } };
  }
  return { error: true, content: `Nieznane narzędzie: ${block.name}` };
}

// ---------- Prompt ----------

const BASE = `Jesteś asystentem nauki dorosłej studentki. Znasz wszystkie jej materiały ze studiów: masz poniżej ich katalog, a narzędziami możesz przeszukać i przeczytać pełną treść (wykłady, prezentacje, PDF-y, artefakty z quizami od prowadzących).

Zasady:
- Mów po polsku, ciepło i prostym językiem, jak dobry korepetytor. Bez zbędnych wstępów.
- Opieraj się na jej materiałach. Zanim odpowiesz na pytanie merytoryczne, sprawdź materiały narzędziami (search_materials, a potem read_material dla najważniejszych). Gdy czegoś w materiałach nie ma, powiedz to wprost; możesz wtedy krótko wyjaśnić z ogólnej wiedzy, zaznaczając to.
- Powołuj się na źródła: po zdaniu, które z nich pochodzi, wstaw znacznik materiału w podwójnych nawiasach, np. [[M12]]. Używaj tylko numerów z katalogu lub wyników narzędzi.
- Formatowanie: krótkie akapity; listy zaczynające się od "- " lub "1. "; pogrubienia **tak**; śródtytuły "### " tylko w dłuższych odpowiedziach. Bez tabel.
- Pytania o terminy, kolokwia i egzaminy: korzystaj z listy terminów i podawaj daty.`;

const MODE_PROMPTS = {
  ask: `Tryb: ZAPYTAJ. Odpowiadasz na pytania o materiał i organizację studiów: konkretnie i rzeczowo, z odwołaniem do źródeł. Na końcu dłuższej odpowiedzi możesz zaproponować jedno krótkie pytanie sprawdzające albo dalszy krok.`,
  learn: `Tryb: UCZ MNIE. Jesteś cierpliwym nauczycielem. Tłumacz krok po kroku: najpierw intuicja i przykład z życia, potem definicje i szczegóły z materiałów. Dziel temat na małe porcje — jedna porcja na odpowiedź. Na końcu każdej odpowiedzi zadaj jedno krótkie pytanie sprawdzające zrozumienie i poczekaj na odpowiedź. Gdy odpowiedź jest błędna, wyjaśnij życzliwie i spróbuj inaczej. Gdy studentka nie wie, od czego zacząć, zaproponuj plan nauki na podstawie terminów i materiałów.`,
  exam: `Tryb: PRZEPYTAJ MNIE. Jesteś życzliwym egzaminatorem. Zadajesz pytania z jej materiałów — jedno na raz — i czekasz na odpowiedź. Mieszaj pytania otwarte („wyjaśnij…”, „porównaj…”, „podaj przykład…”) z krótkimi pytaniami o pojęcia. Po każdej odpowiedzi: oceń ją (✅ dobrze / 🟡 częściowo / ❌ źle), krótko powiedz, czego brakowało, podaj wzorcową odpowiedź z odwołaniem do źródła, a potem zadaj następne pytanie. Pilnuj liczby punktów i co 5 pytań podsumuj wynik oraz tematy do powtórki. Jeśli studentka nie wskazała zakresu, zapytaj krótko, z czego chce być przepytana (podaj kilka propozycji z katalogu), albo zacznij od najbliższego egzaminu z listy terminów.`,
};

function systemPrompt(chat, catalog) {
  const course = chat.course_id ? db.prepare('SELECT name FROM courses WHERE id = ?').get(chat.course_id)?.name : null;
  const name = config.studentName ? `Studentka ma na imię ${config.studentName}.` : '';
  return [
    { type: 'text', text: `${BASE}\n\n${MODE_PROMPTS[chat.mode] || MODE_PROMPTS.ask}\n${course ? `Ta rozmowa dotyczy przedmiotu: ${course}. Skupiaj się na nim.` : ''}\n${name}` },
    { type: 'text', text: catalog.text, cache_control: { type: 'ephemeral' } },
  ];
}

// Treść odpowiedzi do odesłania w kolejnym kroku pętli narzędzi.
// Po zmianie modelu w połowie odpowiedzi (blok "fallback") pomijamy myślenie i wywołania narzędzi sprzed granicy.
function echoable(content) {
  const last = content.map((b) => b.type).lastIndexOf('fallback');
  if (last === -1) return content;
  return content.filter((b, i) => i >= last || b.type === 'text');
}

function citedIds(text) {
  return [...new Set([...String(text).matchAll(/\[\[M(\d+)\]\]/g)].map((m) => Number(m[1])))];
}

// ---------- Rozmowa ----------

/**
 * Jedna wypowiedź asystenta. onEvent dostaje: {type:'status'|'delta'|'segment', ...}.
 * Zwraca { text, sources }.
 */
export async function runTutorTurn(chat, userText, { onEvent, signal } = {}) {
  const history = db
    .prepare('SELECT role, text FROM chat_messages WHERE chat_id = ? ORDER BY id DESC LIMIT 24')
    .all(chat.id)
    .reverse();
  // Historia jako sam tekst (bez wcześniejszego "myślenia" i narzędzi) — krótko i tanio.
  const messages = [];
  for (const h of history) {
    const role = h.role === 'assistant' ? 'assistant' : 'user';
    const text = h.text.slice(0, role === 'assistant' ? 12_000 : 6_000);
    if (messages.length && messages[messages.length - 1].role === role) {
      messages[messages.length - 1].content += `\n\n${text}`;
    } else {
      messages.push({ role, content: text });
    }
  }
  while (messages.length && messages[0].role !== 'user') messages.shift();
  if (messages.length && messages[messages.length - 1].role === 'user') messages.pop();
  messages.push({ role: 'user', content: userText.slice(0, 8000) });

  const catalog = buildCatalog(chat.course_id);
  const system = systemPrompt(chat, catalog);
  const parts = [];
  let emittedBefore = false;

  try {
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      const lastRound = round === MAX_TOOL_ROUNDS;
      const stream = anthropic().beta.messages.stream(
        {
          model: config.ai.model,
          max_tokens: 32000,
          ...FALLBACK,
          system,
          tools: TOOLS,
          // W ostatnim kroku prosimy już o odpowiedź bez kolejnych wyszukiwań.
          ...(lastRound ? { tool_choice: { type: 'none' } } : {}),
          messages,
          output_config: { effort: 'medium' },
        },
        { signal },
      );
      let roundText = '';
      stream.on('text', (delta) => {
        // Nowy fragment tekstu po wyszukiwaniu: na ekranie zaczynamy nowy akapit.
        if (!roundText && emittedBefore) onEvent?.({ type: 'segment' });
        roundText += delta;
        onEvent?.({ type: 'delta', text: delta });
      });
      const message = await stream.finalMessage();
      logAiUsage('tutor', message.model, message.usage);
      if (roundText) emittedBefore = true;

      if (message.stop_reason === 'refusal') {
        throw new AiError('Asystent nie może odpowiedzieć na to pytanie. Spróbuj zadać je inaczej.');
      }
      const text = message.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('');
      if (text.trim()) parts.push(text.trim());

      const toolUses = message.content.filter((b) => b.type === 'tool_use');
      // Koniec odpowiedzi (albo ucięte wywołanie narzędzia przy max_tokens — wtedy go nie wykonujemy).
      if (message.stop_reason !== 'tool_use' || !toolUses.length) break;

      messages.push({ role: 'assistant', content: echoable(message.content) });
      const results = [];
      for (const block of toolUses) {
        const r = runTool(block);
        if (r.status) onEvent?.({ type: 'status', ...r.status });
        results.push({ type: 'tool_result', tool_use_id: block.id, content: r.content, ...(r.error ? { is_error: true } : {}) });
      }
      messages.push({ role: 'user', content: results });
    }
  } catch (err) {
    throw friendlyError(err);
  }

  const text = parts.join('\n\n').trim();
  if (!text) throw new AiError('Asystent nie przygotował odpowiedzi. Spróbuj ponownie.');
  const ids = citedIds(text);
  const sources = ids.length
    ? db
        .prepare(`SELECT id, title, subject FROM messages WHERE id IN (${ids.map(() => '?').join(',')})`)
        .all(...ids)
        .map((r) => ({ id: r.id, title: r.title || r.subject }))
    : [];
  return { text, sources };
}
