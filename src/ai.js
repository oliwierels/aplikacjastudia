// Wszystko, co robi Claude: porządkowanie maili, quizy, fiszki i odpowiedzi na pytania.
import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { config } from './config.js';
import { logAiUsage } from './db.js';
import { fileType } from './extract.js';

let client = null;
export function anthropic() {
  if (!client) {
    client = new Anthropic({ apiKey: config.ai.apiKey, maxRetries: 3, timeout: 5 * 60 * 1000 });
  }
  return client;
}

// Gdy model odmówi (filtry bezpieczeństwa potrafią się mylić), API samo ponowi prośbę na modelu zapasowym.
export const FALLBACK = { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' };

export class AiError extends Error {}

export function friendlyError(err) {
  if (err instanceof AiError) return err;
  if (err instanceof Anthropic.AuthenticationError) return new AiError('Nieprawidłowy klucz ANTHROPIC_API_KEY.');
  if (err instanceof Anthropic.PermissionDeniedError) return new AiError('Klucz API nie ma dostępu do wybranego modelu.');
  if (err instanceof Anthropic.NotFoundError) return new AiError(`Model "${config.ai.model}" nie istnieje lub jest niedostępny.`);
  if (err instanceof Anthropic.RateLimitError) return new AiError('Przekroczono limit zapytań do AI — spróbuj za chwilę.');
  if (err instanceof Anthropic.BadRequestError) return new AiError(`AI odrzuciło zapytanie: ${err.message}`);
  if (err instanceof Anthropic.APIError) return new AiError(`Błąd usługi AI (${err.status ?? 'brak połączenia'}): ${err.message}`);
  if (err instanceof Anthropic.AnthropicError) return new AiError(`Błąd AI: ${err.message}`);
  return err;
}

function checkStop(response, what) {
  if (response.stop_reason === 'refusal') {
    throw new AiError(`AI odmówiło przygotowania: ${what}. Spróbuj ponownie lub z innym materiałem.`);
  }
  if (response.stop_reason === 'max_tokens') {
    throw new AiError(`Odpowiedź AI była za długa (${what}). Spróbuj ponownie.`);
  }
}

// ---------- Kontekst materiału ----------

const IMAGE_TYPES = { 'image/jpeg': 1, 'image/png': 1, 'image/gif': 1, 'image/webp': 1 };

function stripHtml(html) {
  return String(html || '')
    .replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function messageBody(m) {
  return (m.text && m.text.trim()) || stripHtml(m.html);
}

function header(m) {
  const d = m.date ? new Date(m.date) : null;
  return [
    `Temat: ${m.subject || '(bez tematu)'}`,
    m.from_addr || m.from_name ? `Od: ${m.from_name || ''} <${m.from_addr || ''}>` : null,
    d ? `Data: ${d.toISOString().slice(0, 10)}` : null,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Buduje bloki treści dla Claude z maila i jego załączników.
 * Tekst jest dołączany w całości aż do limitu znaków; skany PDF i zdjęcia idą jako pliki.
 */
export function materialBlocks(items, { maxChars = 600_000, includeFiles = true } = {}) {
  const blocks = [];
  const omitted = [];
  let used = 0;
  let pdfs = 0;
  let images = 0;
  for (const { message: m, attachments } of items) {
    const body = messageBody(m);
    let text = `<material id="${m.id}">\n${header(m)}\n\n${body || '(brak treści w mailu)'}\n`;
    for (const a of attachments) {
      if (a.inline) continue;
      if (a.text) text += `\n<zalacznik nazwa="${a.filename}">\n${a.text}\n</zalacznik>\n`;
      else if (a.text_status !== 'empty' && !(a.content_type || '').startsWith('image/')) {
        text += `\n[Załącznik "${a.filename}" — nie udało się odczytać treści]\n`;
      }
    }
    text += '</material>';
    if (used + text.length > maxChars) {
      const room = maxChars - used;
      if (room > 2000) {
        blocks.push({ type: 'text', text: `${text.slice(0, room)}\n[…materiał przycięty…]` });
        used = maxChars;
      }
      omitted.push(m.subject || `#${m.id}`);
      continue;
    }
    used += text.length;
    blocks.push({ type: 'text', text });

    if (!includeFiles) continue;
    for (const a of attachments) {
      if (!a.path) continue;
      const full = path.join(config.attachmentsDir, a.path);
      const type = fileType(a.filename, a.content_type);
      try {
        if (type === 'pdf' && a.text_status === 'empty' && pdfs < 2 && a.size <= 20 * 1024 * 1024) {
          blocks.push({ type: 'text', text: `Skan PDF "${a.filename}" (z materiału ${m.id}):` });
          blocks.push({
            type: 'document',
            source: { type: 'base64', media_type: 'application/pdf', data: fs.readFileSync(full).toString('base64') },
          });
          pdfs++;
        } else if (type === 'image' && !a.inline && IMAGE_TYPES[a.content_type] && images < 8 && a.size <= 3.7 * 1024 * 1024) {
          blocks.push({ type: 'text', text: `Zdjęcie/obraz "${a.filename}" (z materiału ${m.id}):` });
          blocks.push({
            type: 'image',
            source: { type: 'base64', media_type: a.content_type, data: fs.readFileSync(full).toString('base64') },
          });
          images++;
        }
      } catch {
        /* plik mógł zniknąć z dysku — pomijamy */
      }
    }
  }
  return { blocks, omitted, truncated: omitted.length > 0 };
}

// ---------- 1. Porządkowanie maila ----------

const AnalysisSchema = z.object({
  verdict: z.enum(['study', 'other', 'newsletter', 'spam']),
  verdict_reason: z.string(),
  kind: z.enum(['material', 'quiz', 'assignment', 'exam', 'schedule', 'announcement', 'admin', 'other']),
  course: z.string().nullable(),
  title: z.string(),
  summary: z.string(),
  key_points: z.array(z.string()),
  deadlines: z.array(
    z.object({
      date: z.string(),
      time: z.string().nullable(),
      title: z.string(),
    }),
  ),
  tags: z.array(z.string()),
});

const ANALYSIS_SYSTEM = `Porządkujesz skrzynkę mailową dorosłej studentki. To jej prywatna skrzynka (np. o2.pl): przychodzą na nią materiały dydaktyczne od prowadzących, wiadomości od starosty i z uczelni, ale też zwykła prywatna poczta, sklepy, banki, spam i newslettery.

Dla każdego maila zwróć:
- verdict:
  • "study" — wszystko, co dotyczy jej studiów: materiały, wykłady, prezentacje, zadania, terminy, zaliczenia, egzaminy, plan zajęć, informacje od prowadzących, starosty roku, dziekanatu lub uczelni, które jej dotyczą.
  • "other" — prawdziwa, nieszkodliwa wiadomość, która nie dotyczy nauki (sprawy prywatne, rodzina, zakupy, bank, urzędy, rachunki).
  • "newsletter" — wysyłki masowe, marketing, ogólnouczelniane biuletyny i reklamy wydarzeń, które nie wymagają od niej działania.
  • "spam" — niechciane oferty, oszustwa, phishing (np. "skrzynka pełna, zaloguj się", "dopłać do paczki", podszywanie się pod uczelnię).
- verdict_reason — jedno krótkie zdanie po polsku, dlaczego.
- kind — rodzaj: material (materiały do nauki), quiz (quiz, test lub pytania do samodzielnego rozwiązania — np. link do artefaktu Claude z quizem, załącznik HTML z quizem, formularz z pytaniami), assignment (zadanie/projekt do oddania), exam (kolokwium, egzamin, zaliczenie), schedule (plan, zmiana terminu lub sali, odwołane zajęcia), announcement (ogłoszenie), admin (sprawy dziekanatowe, opłaty, dokumenty), other.
- course — nazwa przedmiotu, którego dotyczy mail. Jeśli pasuje do któregoś z istniejących przedmiotów z listy, użyj DOKŁADNIE tej nazwy. Nową nazwę podaj w mianowniku, zwięźle, bez kodu przedmiotu i bez "wykład"/"ćwiczenia" (np. "Psychologia rozwojowa"). null, jeśli mail nie dotyczy konkretnego przedmiotu.
- title — krótki, czytelny tytuł po polsku (do 70 znaków), mówiący, co jest w środku (np. "Wykład 5: Teorie przywiązania — slajdy").
- summary — streszczenie po polsku w 2–4 zdaniach, prostym językiem. Jeśli są załączniki, napisz, co zawierają.
- key_points — 0–6 najważniejszych informacji lub pojęć (krótko). Dla spamu i newsletterów pusta lista.
- deadlines — tylko konkretne terminy, które jej dotyczą (oddanie pracy, kolokwium, egzamin, zajęcia odrobkowe, zapisy). date w formacie RRRR-MM-DD, time w formacie GG:MM albo null, title krótko po polsku. Daty względne ("w przyszły piątek") przelicz względem daty maila. Pusta lista, jeśli brak.
- tags — 0–5 krótkich tagów po polsku, małymi literami.

Pisz ciepło i rzeczowo, bez żargonu. Nie wymyślaj informacji, których nie ma w mailu.`;

export async function analyzeMessage(message, attachments, courseNames, { knownSender = false, teacher = null } = {}) {
  // Do klasyfikacji wystarczy treść maila i początek każdego załącznika
  // (pełna treść trafia do quizów i pytań).
  const body = messageBody(message).slice(0, 40_000);
  let text = `${header(message)}\n\nTreść maila:\n${body || '(pusta)'}\n`;
  const files = attachments.filter((a) => !a.inline);
  if (files.length) {
    text += '\nZałączniki:\n';
    for (const a of files.slice(0, 8)) {
      text += `\n— ${a.filename} (${a.content_type}${a.pages ? `, ${a.pages} str.` : ''})`;
      if (a.text) text += `\nPoczątek treści:\n${a.text.slice(0, 6000)}\n`;
    }
  }
  const userContent = `Istniejące przedmioty: ${courseNames.length ? courseNames.map((c) => `"${c}"`).join(', ') : '(jeszcze brak)'}
${knownSender ? 'Ten nadawca przysyłał już wcześniej materiały ze studiów.\n' : ''}${teacher ? `Nadawca pasuje do listy prowadzących podanej przez użytkowniczkę („${teacher}”), więc to najpewniej sprawa ze studiów — chyba że treść wyraźnie jest prywatna albo handlowa.\n` : ''}
<mail>
${text}
</mail>`;

  try {
    const response = await anthropic().beta.messages.parse({
      model: config.ai.model,
      max_tokens: 8000,
      ...FALLBACK,
      system: ANALYSIS_SYSTEM,
      messages: [{ role: 'user', content: userContent }],
      output_config: { effort: 'low', format: betaZodOutputFormat(AnalysisSchema) },
    });
    logAiUsage('analysis', response.model, response.usage);
    checkStop(response, 'analiza maila');
    if (!response.parsed_output) throw new AiError('AI nie zwróciło analizy.');
    return response.parsed_output;
  } catch (err) {
    throw friendlyError(err);
  }
}

// ---------- 2. Quiz i fiszki ----------

const QuizSchema = z.object({
  title: z.string(),
  questions: z.array(
    z.object({
      question: z.string(),
      options: z.array(z.string()),
      correct_index: z.number().int(),
      explanation: z.string(),
      difficulty: z.enum(['łatwe', 'średnie', 'trudne']),
    }),
  ),
  flashcards: z.array(z.object({ front: z.string(), back: z.string() })),
});

const QUIZ_SYSTEM = `Jesteś cierpliwym korepetytorem. Na podstawie materiałów ze studiów przygotowujesz quiz jednokrotnego wyboru i fiszki po polsku dla dorosłej studentki.

Zasady quizu:
- Pytania sprawdzają zrozumienie najważniejszych treści, a nie drobiazgi (numery slajdów, nazwiska z przypisów, daty wysłania maila).
- Każde pytanie ma 4 odpowiedzi; dokładnie jedna jest poprawna (correct_index liczony od 0). Błędne odpowiedzi mają być wiarygodne, ale jednoznacznie błędne.
- Rozkładaj poprawne odpowiedzi na różne pozycje.
- explanation: 1–3 zdania, dlaczego poprawna odpowiedź jest poprawna, w odniesieniu do materiału.
- Mieszaj poziomy trudności: mniej więcej 30% łatwe, 50% średnie, 20% trudne.
- Opieraj się wyłącznie na materiale. Jeśli materiał jest organizacyjny (np. tylko zmiana sali), zadaj mniej pytań — tyle, ile ma sens, nawet 2–3.

Fiszki: najważniejsze pojęcia i fakty. front — pojęcie lub krótkie pytanie, back — zwięzła odpowiedź (1–2 zdania).
title: krótki tytuł quizu po polsku.`;

function validateQuiz(q) {
  const questions = (q.questions || [])
    .filter(
      (x) =>
        x &&
        typeof x.question === 'string' &&
        Array.isArray(x.options) &&
        x.options.length >= 2 &&
        Number.isInteger(x.correct_index) &&
        x.correct_index >= 0 &&
        x.correct_index < x.options.length,
    )
    .slice(0, 30);
  const flashcards = (q.flashcards || []).filter((f) => f?.front && f?.back).slice(0, 60);
  if (!questions.length && !flashcards.length) {
    throw new AiError('AI nie znalazło w tym materiale treści, z których da się zrobić quiz.');
  }
  return { title: q.title || 'Quiz', questions, flashcards };
}

export async function generateQuiz(items, { questions = 10, flashcards = 12, focus = '' } = {}) {
  const { blocks, omitted } = materialBlocks(items, { maxChars: 600_000 });
  const ask = `Przygotuj quiz z ${questions} pytaniami i około ${flashcards} fiszkami na podstawie powyższych materiałów.${
    focus ? ` Skup się szczególnie na: ${focus}.` : ''
  }`;
  try {
    const response = await anthropic().beta.messages.parse({
      model: config.ai.model,
      max_tokens: 16000,
      ...FALLBACK,
      system: QUIZ_SYSTEM,
      messages: [{ role: 'user', content: [...blocks, { type: 'text', text: ask }] }],
      output_config: { effort: 'medium', format: betaZodOutputFormat(QuizSchema) },
    });
    logAiUsage('quiz', response.model, response.usage);
    checkStop(response, 'quiz');
    if (!response.parsed_output) throw new AiError('AI nie zwróciło quizu.');
    const quiz = validateQuiz(response.parsed_output);
    return {
      ...quiz,
      note: omitted.length ? `Materiałów było bardzo dużo — quiz nie obejmuje: ${omitted.slice(0, 5).join('; ')}${omitted.length > 5 ? '…' : ''}` : null,
    };
  } catch (err) {
    throw friendlyError(err);
  }
}

// ---------- 3. "Zapytaj o materiał" ----------

const TUTOR_SYSTEM = `Jesteś życzliwym korepetytorem dorosłej studentki. Odpowiadasz po polsku, prostym językiem, na pytania o materiał ze studiów, który dostajesz poniżej.
- Opieraj się na materiale. Jeśli czegoś w nim nie ma, powiedz to wprost, a potem możesz krótko wyjaśnić z ogólnej wiedzy, zaznaczając, że to spoza materiału.
- Gdy pomaga, używaj przykładów z życia i krótkich list. Bez zbędnych wstępów.
- Formatowanie: zwykły tekst z akapitami; dozwolone są listy zaczynające się od "- " i pogrubienia **tak**. Bez nagłówków i tabel.`;

export async function askAboutMaterial(items, question, history = []) {
  const { blocks } = materialBlocks(items, { maxChars: 500_000 });
  if (blocks.length) blocks[blocks.length - 1] = { ...blocks[blocks.length - 1], cache_control: { type: 'ephemeral' } };

  const turns = history
    .filter((t) => t && typeof t.q === 'string' && typeof t.a === 'string')
    .slice(-8);
  const messages = [];
  const firstQ = turns.length ? turns[0].q : question;
  messages.push({ role: 'user', content: [...blocks, { type: 'text', text: firstQ.slice(0, 4000) }] });
  if (turns.length) {
    messages.push({ role: 'assistant', content: turns[0].a.slice(0, 20000) });
    for (const t of turns.slice(1)) {
      messages.push({ role: 'user', content: t.q.slice(0, 4000) });
      messages.push({ role: 'assistant', content: t.a.slice(0, 20000) });
    }
    messages.push({ role: 'user', content: question.slice(0, 4000) });
  }

  try {
    const response = await anthropic().beta.messages.create({
      model: config.ai.model,
      max_tokens: 16000,
      ...FALLBACK,
      system: TUTOR_SYSTEM,
      messages,
      output_config: { effort: 'medium' },
    });
    logAiUsage('ask', response.model, response.usage);
    if (response.stop_reason === 'refusal') {
      throw new AiError('AI nie może odpowiedzieć na to pytanie. Spróbuj zadać je inaczej.');
    }
    const answer = response.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim();
    if (!answer) throw new AiError('AI nie zwróciło odpowiedzi.');
    return answer;
  } catch (err) {
    throw friendlyError(err);
  }
}
