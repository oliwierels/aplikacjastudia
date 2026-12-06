// Dane pokazowe do lokalnego podglądu: prywatna skrzynka (jak o2.pl) z materiałami od prowadzących,
// quizami-artefaktami od dr. Rafała Nowaka, prywatną pocztą, spamem i newsletterami.
// Uruchom:  DATA_DIR=./data-demo APP_PASSWORD=demo npm run demo  &&  DATA_DIR=./data-demo APP_PASSWORD=demo npm start
// Bez klucza AI skrypt wpisuje gotowe streszczenia i przykładowy quiz, żeby było widać, jak to wygląda.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';

process.env.SYNC_INTERVAL_MINUTES = '0';

const here = path.dirname(fileURLToPath(import.meta.url));
const assets = path.join(here, '..', 'demo', 'assets');
const { aiConfigured } = await import('../src/config.js');
const { db } = await import('../src/db.js');
const { ingestRawEmail } = await import('../src/mail/ingest.js');
const { applyAnalysis } = await import('../src/processor.js');

const day = 86400000;
const iso = (offsetDays) => new Date(Date.now() + offsetDays * day).toISOString().slice(0, 10);
const plDate = (offsetDays) =>
  new Date(Date.now() + offsetDays * day).toLocaleDateString('pl-PL', { day: 'numeric', month: 'long' });
const ago = (days, hour = 10) => {
  const d = new Date(Date.now() - days * day);
  d.setHours(hour, 15, 0, 0);
  return d;
};
const file = (name, contentType) => ({ filename: name, content: fs.readFileSync(path.join(assets, name)), contentType });

const EMAILS = [
  {
    mail: {
      from: '"dr Anna Kowalczyk" <a.kowalczyk@uczelnia.edu.pl>',
      subject: 'PR-ROZW wykład 5 - slajdy + materiał dodatkowy',
      date: ago(1, 9),
      text: `Dzień dobry Państwu,

w załączniku przesyłam slajdy z dzisiejszego wykładu o teoriach przywiązania (Bowlby, Ainsworth, style przywiązania).

Dodatkowo przygotowałam interaktywne podsumowanie — można je otworzyć tutaj:
https://claude.ai/public/artifacts/3f1c2a9e-teorie-przywiazania

Polecam też krótki film o procedurze „Obcej sytuacji”: https://www.youtube.com/watch?v=QTsewNrHUHU

Na kolokwium obowiązuje porównanie stylów przywiązania oraz rola wrażliwości opiekuna.

Pozdrawiam serdecznie
Anna Kowalczyk`,
      attachments: [file('wyklad-5-teorie-przywiazania.pdf', 'application/pdf')],
    },
    analysis: {
      verdict: 'study', verdict_reason: 'Materiały z wykładu od prowadzącej.', kind: 'material', course: 'Psychologia rozwojowa',
      title: 'Wykład 5: Teorie przywiązania — slajdy',
      summary: 'Slajdy z wykładu o teoriach przywiązania: koncepcja Bowlby’ego, badanie „Obca sytuacja” Mary Ainsworth i cztery style przywiązania. Prowadząca dołączyła interaktywne podsumowanie i film o procedurze badania.',
      key_points: ['Bowlby: przywiązanie to biologiczny system zapewniający dziecku bezpieczeństwo', '„Obca sytuacja” — 8 epizodów rozłąki i powrotu opiekuna', 'Style: bezpieczny, unikający, ambiwalentny, zdezorganizowany', 'Kluczowa jest wrażliwość opiekuna, nie karmienie (eksperyment Harlowa)', 'Na kolokwium: porównanie stylów i rola wrażliwości opiekuna'],
      deadlines: [], tags: ['wykład', 'przywiązanie', 'kolokwium'],
    },
  },
  {
    mail: {
      from: '"dr Anna Kowalczyk" <a.kowalczyk@uczelnia.edu.pl>',
      subject: 'Esej zaliczeniowy - wytyczne',
      date: ago(4, 14),
      text: `Szanowni Państwo,

przesyłam wytyczne do eseju zaliczeniowego (w załączniku). Termin oddania: ${plDate(9)}, do godz. 23:59, przez Moodle: https://moodle.uczelnia.edu.pl/course/view.php?id=4412

W razie pytań zapraszam na dyżur (wtorki 12:00–13:30, pok. 214).

Pozdrawiam
A. Kowalczyk`,
      attachments: [file('esej-wytyczne.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')],
    },
    analysis: {
      verdict: 'study', verdict_reason: 'Wytyczne do pracy zaliczeniowej.', kind: 'assignment', course: 'Psychologia rozwojowa',
      title: 'Esej zaliczeniowy — wytyczne i termin',
      summary: 'Wytyczne do eseju zaliczeniowego: dwa tematy do wyboru, 8–10 tys. znaków, min. 5 pozycji literatury (2 po angielsku), przypisy APA. Pracę oddaje się jako PDF przez Moodle.',
      key_points: ['Temat: rola przywiązania w dorosłości albo kryzysy wg Eriksona', 'Objętość 8–10 tys. znaków, Times 12, interlinia 1,5', 'Min. 5 źródeł, w tym 2 anglojęzyczne; styl APA 7', 'Ocena: argumentacja 40%, literatura 30%, struktura 20%, forma 10%'],
      deadlines: [{ date: iso(9), time: '23:59', title: 'Oddanie eseju z psychologii rozwojowej' }], tags: ['esej', 'zaliczenie'],
    },
  },
  {
    mail: {
      from: '"mgr Piotr Zieliński" <p.zielinski@uczelnia.edu.pl>',
      subject: 'Socjologia ćw. 7 — prezentacja',
      date: ago(2, 18),
      text: `Dzień dobry,
w załączeniu prezentacja z zajęć o strukturze społecznej i stratyfikacji. Proszę przeczytać do następnych zajęć tekst Bourdieu (link w folderze): https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp

Kolokwium z ćwiczeń: ${plDate(12)} o 9:45, sala 105.
PZ`,
      attachments: [file('struktura-spoleczna.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation')],
    },
    analysis: {
      verdict: 'study', verdict_reason: 'Prezentacja z ćwiczeń i termin kolokwium.', kind: 'material', course: 'Socjologia',
      title: 'Ćwiczenia 7: Struktura społeczna — prezentacja',
      summary: 'Prezentacja o strukturze społecznej: stratyfikacja, ruchliwość społeczna, funkcjonalizm kontra teoria konfliktu i rodzaje kapitału według Bourdieu. Do przeczytania tekst Bourdieu z folderu na Dysku Google.',
      key_points: ['Stratyfikacja: dochód, wykształcenie, prestiż, władza', 'Ruchliwość pionowa i pozioma, między- i wewnątrzpokoleniowa', 'Davis i Moore vs. Marks — skąd biorą się nierówności', 'Bourdieu: kapitał ekonomiczny, kulturowy, społeczny, symboliczny'],
      deadlines: [{ date: iso(12), time: '09:45', title: 'Kolokwium z socjologii (sala 105)' }], tags: ['prezentacja', 'stratyfikacja'],
    },
  },
  {
    mail: {
      from: '"Dziekanat Wydziału Nauk Społecznych" <dziekanat.wns@uczelnia.edu.pl>',
      subject: 'Zmiana sali - zjazd w najbliższy weekend',
      date: ago(0, 8),
      text: `Uprzejmie informujemy, że w najbliższy weekend zajęcia z Metodologii badań społecznych odbędą się w sali 3.12 (budynek B) zamiast w sali 105.

Pozostałe zajęcia bez zmian. Aktualny plan: https://usosweb.uczelnia.edu.pl/plan

Dziekanat WNS`,
    },
    analysis: {
      verdict: 'study', verdict_reason: 'Informacja z dziekanatu o zmianie sali.', kind: 'schedule', course: 'Metodologia badań społecznych',
      title: 'Zmiana sali: metodologia w sali 3.12 (bud. B)',
      summary: 'W najbliższy weekend zajęcia z metodologii badań odbędą się w sali 3.12 w budynku B zamiast w sali 105. Pozostałe zajęcia bez zmian.',
      key_points: ['Metodologia: sala 3.12, budynek B', 'Reszta planu bez zmian'], deadlines: [], tags: ['plan zajęć'],
    },
  },
  {
    mail: {
      from: '"prof. Marek Nowicki" <m.nowicki@uczelnia.edu.pl>',
      subject: 'Kolokwium - zakres materiału',
      date: ago(6, 11),
      html: `<p>Szanowni Państwo,</p><p>kolokwium z <b>Metodologii badań społecznych</b> odbędzie się <b>${plDate(5)}</b> o godz. 11:30.</p>
<p>Zakres:</p><ul><li>rodzaje zmiennych i ich operacjonalizacja,</li><li>dobór próby (losowy i nielosowy),</li><li>trafność i rzetelność narzędzi,</li><li>wywiad i ankieta — zalety i wady.</li></ul>
<p>Pytania przykładowe: <a href="https://docs.google.com/document/d/1xYzPrzykladowePytania/edit">Przykładowe pytania (Google Docs)</a></p><p>MN</p>`,
    },
    analysis: {
      verdict: 'study', verdict_reason: 'Termin i zakres kolokwium.', kind: 'exam', course: 'Metodologia badań społecznych',
      title: 'Kolokwium z metodologii — zakres materiału',
      summary: 'Kolokwium z metodologii badań społecznych obejmie zmienne i operacjonalizację, dobór próby, trafność i rzetelność narzędzi oraz wywiad i ankietę. Prowadzący udostępnił przykładowe pytania w Google Docs.',
      key_points: ['Zmienne i operacjonalizacja', 'Dobór próby losowy i nielosowy', 'Trafność vs. rzetelność', 'Wywiad i ankieta: zalety i wady'],
      deadlines: [{ date: iso(5), time: '11:30', title: 'Kolokwium z metodologii badań' }], tags: ['kolokwium'],
    },
  },
  {
    mail: {
      from: '"dr hab. Ewa Wiśniewska" <e.wisniewska@uczelnia.edu.pl>',
      subject: 'Pedagogika ogólna - mapa myśli do powtórki',
      date: ago(8, 16),
      text: `Dzień dobry,
zgodnie z obietnicą przesyłam interaktywną mapę myśli o nurtach pedagogiki (plik HTML — wystarczy otworzyć w przeglądarce).
Pozdrawiam, E. Wiśniewska`,
      attachments: [file('mapa-mysli-pedagogika.html', 'text/html')],
    },
    analysis: {
      verdict: 'study', verdict_reason: 'Materiał do powtórki od prowadzącej.', kind: 'material', course: 'Pedagogika ogólna',
      title: 'Mapa myśli: nurty pedagogiki',
      summary: 'Interaktywna mapa myśli z czterema nurtami pedagogiki: naturalistycznym (Rousseau), nowym wychowaniem (Dewey, Montessori), pedagogiką kultury i pedagogiką krytyczną (Freire).',
      key_points: ['Rousseau — wychowanie zgodne z naturą', 'Dewey i Montessori — uczenie przez działanie', 'Pedagogika kultury — wprowadzanie w wartości', 'Freire — edukacja jako emancypacja'],
      deadlines: [], tags: ['powtórka', 'artefakt'],
    },
  },
  {
    mail: {
      from: '"Kasia (starościna roku)" <k.mazur@student.uczelnia.edu.pl>',
      subject: 'Ważne: zapisy na seminaria + integracja',
      date: ago(3, 20),
      text: `Hej wszystkim!
Zapisy na seminaria dyplomowe ruszają ${plDate(2)} o 10:00 w USOS — miejsca znikają szybko.
Formularz preferencji: https://forms.gle/AbCdEf123

Po zjeździe w sobotę idziemy razem na pizzę, kto chętny niech da znać :)
Kasia`,
    },
    analysis: {
      verdict: 'study', verdict_reason: 'Informacja od starościny o zapisach na seminaria.', kind: 'announcement', course: null,
      title: 'Zapisy na seminaria dyplomowe w USOS',
      summary: 'Zapisy na seminaria dyplomowe ruszają w USOS — miejsc jest mało, warto zapisać się od razu. Jest też formularz preferencji i zaproszenie na wspólne wyjście po zjeździe.',
      key_points: ['Zapisy w USOS o 10:00', 'Formularz preferencji seminariów'],
      deadlines: [{ date: iso(2), time: '10:00', title: 'Start zapisów na seminaria (USOS)' }], tags: ['seminarium', 'usos'],
    },
  },
  {
    mail: {
      from: '"Administrator poczty" <admin@uczelnia-poczta-weryfikacja.com>',
      subject: 'Twoja skrzynka jest pełna - zweryfikuj swoje konto',
      date: ago(1, 3),
      text: 'Twoja skrzynka jest pełna. Zweryfikuj swoje konto w ciągu 24h, inaczej konto zostanie zablokowane: http://uczelnia-poczta-weryfikacja.com/login',
      headers: { 'Authentication-Results': 'mx.uczelnia.edu.pl; spf=fail; dmarc=fail' },
    },
  },
  {
    mail: {
      from: '"Lucky Winner" <promo@mega-lottery-prize.biz>',
      subject: 'Gratulacje! Wygrałeś iPhone — odbierz nagrodę',
      date: ago(2, 4),
      text: 'Wygrałeś! Kliknij aby odebrać nagrodę, wystarczy opłacić przesyłkę 9,99 zł.',
      headers: { 'X-Spam-Flag': 'YES' },
    },
  },
  {
    mail: {
      from: '"Biblioteka Uniwersytecka" <newsletter@biblioteka-info.pl>',
      subject: 'Grudniowe nowości w bibliotece',
      date: ago(5, 12),
      text: 'Zapraszamy do zapoznania się z nowościami wydawniczymi w grudniu. Wypisz się: https://biblioteka-info.pl/unsubscribe',
      headers: { 'List-Unsubscribe': '<https://biblioteka-info.pl/unsubscribe>' },
    },
    analysis: {
      verdict: 'newsletter', verdict_reason: 'Wysyłka masowa z nowościami biblioteki.', kind: 'other', course: null,
      title: 'Nowości w bibliotece', summary: 'Newsletter biblioteki z nowościami wydawniczymi.', key_points: [], deadlines: [], tags: [],
    },
  },
  {
    mail: {
      from: '"Rafał Nowak" <rafal.nowak.metodologia@gmail.com>',
      subject: 'Quiz po zajęciach 6 - dobór próby',
      date: ago(2, 18),
      text: `Dzień dobry,

w załączniku quiz po dzisiejszych zajęciach (dobór próby). Proszę otworzyć plik w przeglądarce i rozwiązać przed kolokwium — pytania na kolokwium będą podobne.

Pozdrawiam
Rafał Nowak`,
      attachments: [file('quiz-metodologia-rafal.html', 'text/html')],
    },
    analysis: {
      verdict: 'study', verdict_reason: 'Quiz od prowadzącego zajęcia z metodologii.', kind: 'quiz', course: 'Metodologia badań społecznych',
      title: 'Quiz: dobór próby (zajęcia 6)',
      summary: 'Dr Rafał Nowak przesłał interaktywny quiz (5 pytań) o doborze próby: próba losowa prosta, dobór warstwowy, kwotowy i metoda kuli śnieżnej. Pytania na kolokwium mają być podobne.',
      key_points: ['Próba losowa prosta — równe szanse wylosowania', 'Dobór warstwowy — losowanie z jednorodnych warstw', 'Dobór kwotowy jest nielosowy', 'Kula śnieżna — grupy trudno dostępne', 'Operat losowania — wykaz elementów populacji'],
      deadlines: [], tags: ['quiz', 'dobór próby'],
    },
  },
  {
    mail: {
      from: '"Rafał Nowak" <rafal.nowak.metodologia@gmail.com>',
      subject: 'Powtórka przed kolokwium - zmienne i operacjonalizacja',
      date: ago(0, 8),
      text: `Dzień dobry,

przygotowałem krótką powtórkę w formie quizu — zmienne, wskaźniki i operacjonalizacja:
https://claude.ai/public/artifacts/8b2d0c71-powtorka-zmienne

Powodzenia na kolokwium!
R. Nowak`,
    },
    analysis: {
      verdict: 'study', verdict_reason: 'Quiz powtórkowy od prowadzącego.', kind: 'quiz', course: 'Metodologia badań społecznych',
      title: 'Quiz powtórkowy: zmienne i operacjonalizacja',
      summary: 'Link do quizu (artefakt Claude) powtarzającego rodzaje zmiennych, wskaźniki i operacjonalizację przed kolokwium z metodologii.',
      key_points: ['Rodzaje zmiennych', 'Wskaźniki', 'Operacjonalizacja'],
      deadlines: [], tags: ['quiz', 'powtórka'],
    },
  },
  {
    mail: {
      from: '"Sklep z obuwiem" <zamowienia@butyonline.pl>',
      subject: 'Twoje zamówienie nr 48211 zostało wysłane',
      date: ago(1, 13),
      text: 'Dzień dobry, Twoja paczka została nadana. Numer przesyłki: 6200 1234 5678. Dziękujemy za zakupy!',
    },
    analysis: {
      verdict: 'other', verdict_reason: 'Potwierdzenie wysyłki zamówienia — sprawa prywatna.', kind: 'other', course: null,
      title: 'Zamówienie 48211 wysłane', summary: 'Sklep potwierdza nadanie paczki z zamówieniem.', key_points: [], deadlines: [], tags: [],
    },
  },
  {
    mail: {
      from: '"Sklep Papierniczy" <oferty@sklep-papier.pl>',
      subject: '-30% na kalendarze 2027!',
      date: ago(7, 9),
      text: 'Tylko teraz rabat -30% na kalendarze i plannery. Kup teraz!',
      headers: { 'List-Unsubscribe': '<mailto:unsubscribe@sklep-papier.pl>', Precedence: 'bulk' },
    },
    analysis: {
      verdict: 'newsletter', verdict_reason: 'Reklama sklepu.', kind: 'other', course: null,
      title: 'Promocja na kalendarze', summary: 'Reklama sklepu papierniczego.', key_points: [], deadlines: [], tags: [],
    },
  },
];

const QUIZ = {
  title: 'Teorie przywiązania',
  questions: [
    { question: 'Co według Johna Bowlby’ego jest główną funkcją przywiązania?', options: ['Zaspokojenie głodu dziecka', 'Zapewnienie dziecku bezpieczeństwa i szans przetrwania', 'Nauka mowy przez naśladowanie', 'Rozwój samodzielności od pierwszych dni życia'], correct_index: 1, explanation: 'Bowlby traktował przywiązanie jako biologicznie uwarunkowany system, który utrzymuje bliskość opiekuna i zwiększa szanse przetrwania.', difficulty: 'łatwe' },
    { question: 'Na czym w „Obcej sytuacji” skupia się przede wszystkim obserwacja?', options: ['Na reakcji dziecka na zabawki', 'Na reakcji dziecka na powrót opiekuna', 'Na tym, jak długo dziecko płacze z obcą osobą', 'Na sposobie karmienia dziecka'], correct_index: 1, explanation: 'Kluczowe jest zachowanie dziecka przy ponownym spotkaniu z opiekunem — to ono najlepiej różnicuje style przywiązania.', difficulty: 'średnie' },
    { question: 'Który styl przywiązania jest najczęstszy?', options: ['Lękowo-unikający', 'Zdezorganizowany', 'Bezpieczny', 'Lękowo-ambiwalentny'], correct_index: 2, explanation: 'Styl bezpieczny dotyczy ok. 60–65% dzieci w badaniach Ainsworth.', difficulty: 'łatwe' },
    { question: 'Co pokazał eksperyment Harlowa z małpami rezusami?', options: ['Że przywiązanie wynika z karmienia', 'Że młode wybierają „matkę” dającą komfort dotyku, a nie pokarm', 'Że małpy nie tworzą więzi', 'Że styl przywiązania jest dziedziczny'], correct_index: 1, explanation: 'Młode wolały miękką „matkę” z materiału od drucianej z pokarmem — przywiązanie nie sprowadza się do karmienia.', difficulty: 'średnie' },
    { question: 'Kto opisał czwarty, zdezorganizowany styl przywiązania?', options: ['Hazan i Shaver', 'Main i Solomon', 'Bowlby i Robertson', 'Davis i Moore'], correct_index: 1, explanation: 'Styl zdezorganizowany opisały Mary Main i Judith Solomon (1990).', difficulty: 'trudne' },
  ],
  flashcards: [
    { front: 'Wewnętrzne modele operacyjne', back: 'Wyobrażenia o sobie i innych, które powstają z wczesnych relacji i wpływają na późniejsze związki.' },
    { front: 'Wrażliwość opiekuna', back: 'Trafne odczytywanie sygnałów dziecka i szybka, adekwatna reakcja — kluczowy czynnik bezpiecznego przywiązania.' },
    { front: 'Styl lękowo-ambiwalentny', back: 'Dziecko silnie przeżywa rozłąkę, a po powrocie opiekuna szuka kontaktu i jednocześnie się złości; trudno je uspokoić.' },
    { front: 'Hazan i Shaver (1987)', back: 'Pokazali, że style przywiązania widać także w romantycznych związkach dorosłych.' },
  ],
};

const useCanned = !aiConfigured() || process.argv.includes('--canned');
let added = 0;
for (const e of EMAILS) {
  const raw = await new MailComposer({ to: 'mama.studiuje@o2.pl', ...e.mail }).compile().build();
  const id = await ingestRawEmail(raw, { source: 'demo' });
  if (!id) continue;
  added++;
  if (useCanned && e.analysis) {
    applyAnalysis(id, e.analysis);
    db.prepare("UPDATE messages SET ai_status = 'done' WHERE id = ?").run(id);
    if (e.analysis.title.startsWith('Wykład 5')) {
      const m = db.prepare('SELECT course_id FROM messages WHERE id = ?').get(id);
      db.prepare('INSERT INTO quizzes (message_id, course_id, title, questions, flashcards) VALUES (?, ?, ?, ?, ?)').run(
        id, m.course_id, QUIZ.title, JSON.stringify(QUIZ.questions), JSON.stringify(QUIZ.flashcards),
      );
    }
  }
}
// Jeden materiał "w trakcie czytania", żeby było widać sekcję "Kontynuuj czytanie".
db.prepare("UPDATE messages SET read_at = datetime('now','-1 hour'), progress = 0.4 WHERE subject LIKE 'Socjologia%'").run();
db.prepare("UPDATE messages SET read_at = datetime('now','-2 day'), progress = 1 WHERE subject LIKE 'Pedagogika%'").run();

console.log(`Dodano maili: ${added}${useCanned ? ' (z gotowymi streszczeniami pokazowymi)' : ' (AI przeanalizuje je po starcie aplikacji)'}`);
process.exit(0);
