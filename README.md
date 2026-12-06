# 📚 Studia: materiały do nauki prosto ze skrzynki

Aplikacja co kilkanaście minut czyta skrzynkę pocztową (np. prywatną na o2.pl) i układa z niej materiały do nauki:

- **Asystent nauki (czat)**: zna wszystkie materiały, quizy i terminy. Trzy tryby:
  - 💬 **Zapytaj**: krótkie odpowiedzi z odnośnikami do źródeł,
  - 🧑‍🏫 **Ucz mnie**: tłumaczy krok po kroku i sprawdza, czy rozumiesz,
  - 🎓 **Przepytaj mnie**: egzamin próbny, pytanie po pytaniu, z oceną i wyjaśnieniem.
  Sam przeszukuje i czyta materiały (także treść PDF, prezentacji i quizów z artefaktów). Rozmowy się zapisują. Można zawęzić rozmowę do jednego przedmiotu.
- **Quizy od prowadzących**: zakładka *Quizy → Od prowadzących* zbiera quizy przysłane mailem (artefakty Claude, pliki HTML z quizem, Quizlet, Kahoot itp.), pogrupowane według nadawcy. Quiz z pliku HTML rozwiązuje się w aplikacji, link otwiera się w nowej karcie. Zrobione quizy się odhacza. Gdy od jakiegoś nadawcy przyszedł już quiz, jego kolejne artefakty też trafiają do zakładki. Pomyłkę można poprawić w menu ⋯ („To jest / To nie jest quiz od prowadzącego”).
- **Filtr spamu**: reguły (nagłówki serwera, SPF/DMARC, typowe frazy phishingu, newslettery) plus ocena AI. Odfiltrowane maile da się przywrócić jednym kliknięciem.
- **Prywatna skrzynka**: aplikacja uczy się, kto przysyła materiały (prowadzący, starosta roku, dziekanat). Maile od nich zawsze trafiają do materiałów. Zakupy, bank czy prywatne wiadomości lądują w „Innych mailach”. Listę nadawców widać i poprawia się w *Ustawieniach*.
- **Porządek**: AI rozpoznaje przedmiot, rodzaj (materiał, zadanie, egzamin, quiz, plan zajęć, ogłoszenie), robi streszczenie i wyciąga terminy do kalendarza.
- **Wygodne czytanie**: tryb jasny, sepia i ciemny, regulowana czcionka, zapamiętane miejsce czytania. Podgląd PDF, DOCX, PPTX, zdjęć i filmów bez pobierania.
- **Artefakty**: załączniki HTML (np. interaktywne quizy czy mapy myśli) działają w bezpiecznej piaskownicy. Linki do artefaktów Claude, Google Docs, OneDrive, YouTube, Teams i USOS są rozpoznane i opisane.
- **Własne quizy i fiszki**: z jednego materiału albo z całego przedmiotu. Fiszki wracają do powtórki według systemu Leitnera.
- **Dodaj ręcznie**: pliki albo zapisane maile (.eml) można wrzucić przeciągnięciem.
- Działa na telefonie i laptopie. Na telefonie można ją dodać do ekranu głównego jak aplikację.

## Wdrożenie na Railway

1. **New Project → Deploy from GitHub repo**: wybierz repozytorium `aplikacjastudia`. Railway sam wykryje `Dockerfile`.
2. **Volume** (koniecznie): na planszy projektu kliknij prawym przyciskiem w puste miejsce (albo ⌘K / Ctrl+K) → utwórz wolumen (*Volume*) → wybierz usługę aplikacji → mount path `/data`. Jeśli u góry pojawi się przycisk *Deploy*, kliknij go. Bez wolumenu każde wdrożenie kasuje bazę i poczta jest pobierana od nowa (aplikacja pokazuje wtedy ostrzeżenie). Aplikacja sama czyta ścieżkę z `RAILWAY_VOLUME_MOUNT_PATH`.
3. **Variables**: ustaw zmienne z tabeli poniżej.
4. **Settings → Networking → Generate Domain**: dostaniesz adres `…up.railway.app`.
5. Opcjonalnie **Healthcheck Path** = `/api/health`.

### Zmienne

| Zmienna | Wymagana | Opis |
|---|---|---|
| `ANTHROPIC_API_KEY` | tak* | Klucz z Claude Console (Settings → API keys). Klucz pokazuje się tylko raz. |
| `IMAP_HOST` | nie*** | Serwer IMAP. Dla adresów @o2.pl i @gmail.com dobierany sam (`poczta.o2.pl`, `imap.gmail.com`) |
| `IMAP_USER` | tak** | Pełny adres e-mail, np. `imie.nazwisko@o2.pl` |
| `IMAP_PASSWORD` | tak** | Hasło do skrzynki (przy logowaniu dwustopniowym: hasło do programu pocztowego) |
| `APP_PASSWORD` | zalecane | Hasło do aplikacji. **Bez niego aplikacja jest otwarta dla każdego, kto zna link.** Logowanie zapamiętuje się na rok. |
| `UNIVERSITY_DOMAINS` | nie | Domeny uczelni, np. `uw.edu.pl`, jeśli prowadzący piszą z uczelnianych adresów. Przy prywatnej skrzynce nie jest potrzebne: aplikacja sama uczy się nadawców. |
| `STUDENT_NAME` | nie | Imię do powitania na pulpicie |
| `IMAP_PORT` / `IMAP_SECURE` | nie | Domyślnie `993` / `true` |
| `IMAP_FOLDERS` | nie | Foldery po przecinku. Domyślnie wszystkie poza Wysłanymi, Kopiami roboczymi i Koszem, także Spam: z niego aplikacja bierze tylko maile o studiach |
| `SYNC_INTERVAL_MINUTES` | nie | Co ile minut sprawdzać pocztę (domyślnie 15, `0` = tylko ręcznie) |
| `SYNC_SINCE_DAYS` | nie | Jak daleko wstecz czytać przy pierwszej synchronizacji (domyślnie 120 dni) |
| `TEACHER_NAMES` | nie | Imiona lub nazwiska prowadzących, np. `Rafał, Agnieszka`. Maile od nich trafiają do materiałów. Listę można też zmienić w *Ustawieniach* aplikacji |
| `TRUSTED_SENDERS` | nie | Nadawcy materiałów ustawieni z góry: adresy lub domeny po przecinku (można też w *Ustawieniach*) |
| `ANTHROPIC_MODEL` | nie | Model Claude (domyślnie `claude-opus-5-5`) |
| `AI_CONCURRENCY` | nie | Ile maili analizować równolegle (1–4, domyślnie 2) |

\* Bez klucza aplikacja działa (spam filtrowany regułami, czytanie, wyszukiwanie, quizy od prowadzących), ale bez asystenta, streszczeń, przedmiotów, terminów, własnych quizów i fiszek.
\*\* Bez skrzynki materiały można dodawać ręcznie (pliki i .eml).
\*\*\* Dla innych dostawców trzeba go podać.

Poczta jest sprawdzana automatycznie co `SYNC_INTERVAL_MINUTES` minut (domyślnie 15) i zaraz po starcie. Jeśli czegoś brakuje albo logowanie się nie uda, pulpit aplikacji pokazuje, co poprawić.

### Skrzynka: jaki serwer?

- **o2.pl**: serwer `poczta.o2.pl`, port `993` z SSL. Aplikacja ustawia to sama dla adresu @o2.pl, więc wystarczą `IMAP_USER` i `IMAP_PASSWORD`. W poczcie o2 trzeba włączyć dostęp przez IMAP: *Ustawienia → Opcje → IMAP/POP*. Jeśli konto ma logowanie dwustopniowe, zwykłe hasło nie zadziała: trzeba utworzyć hasło do programu pocztowego (*Bezpieczeństwo → Logowanie dwustopniowe → Hasła do programów pocztowych*) i wpisać je jako `IMAP_PASSWORD`. Te ustawienia pochodzą z poradników konfiguracji programów pocztowych (BlueMail, Mailbird); oficjalnej strony pomocy o2 z nimi nie udało się potwierdzić, a nazwy menu w o2 mogą się zmieniać.
- **Google (Gmail / Google Workspace)**: `IMAP_HOST=imap.gmail.com`. Konto musi mieć weryfikację dwuetapową. Hasło aplikacji tworzy się na myaccount.google.com/apppasswords.
- **Microsoft 365 / Outlook**: serwer to `outlook.office365.com`, ale Microsoft wymaga logowania OAuth2, więc **samo hasło nie zadziała**. Wtedy: przekierowanie poczty na skrzynkę IMAP albo ręczne wrzucanie maili.
- **Inny serwer**: adres IMAP jest zwykle na stronie pomocy dostawcy („konfiguracja programu pocztowego”).

Aplikacja tylko **czyta** pocztę (tryb read-only): niczego nie usuwa ani nie oznacza w skrzynce.

### Koszty AI

Rozliczenie za zużycie na koncie Claude API. Domyślny model to Claude Opus 5.5 ($4 za milion tokenów wejścia, $20 za milion wyjścia). Taniej: `ANTHROPIC_MODEL=claude-sonnet-5-5` ($2 / $10). Zużycie z 30 dni (z podziałem na porządkowanie maili, quizy, pytania i asystenta) widać w **Ustawieniach**.

- **Porządkowanie maili**: raz na mail, niski poziom wysiłku. Newslettery, reklamy i maile od pomijanych nadawców AI w ogóle nie czyta, więc prywatna skrzynka nie nabija kosztów.
- **Asystent nauki**: do każdego pytania dołączany jest spis wszystkich materiałów (tytuły i streszczenia), a asystent doczytuje potrzebne fragmenty. Spis jest zapisywany w pamięci podręcznej API, więc kolejne pytania w krótkim odstępie są tańsze. Szacunkowo: przy kilkunastu materiałach pytanie kosztuje grosze, przy setkach materiałów nawet kilkadziesiąt centów. Rzeczywisty koszt widać w Ustawieniach.
- **Quizy i pytania do materiału**: tylko na żądanie.

Wywołania mają włączone serwerowe przełączanie modelu (`fallbacks: "default"`): jeśli model odmówi odpowiedzi, API spróbuje innym. Można to wyłączyć w `src/ai.js`.

## Lokalnie

```bash
npm install
npm run demo -- --canned     # baza demo z przykładowymi mailami
APP_PASSWORD=demo npm run dev   # http://localhost:3000
npm test
```

Demo zapisuje dane w `./data`. Plik `.env.example` zawiera listę zmiennych.
