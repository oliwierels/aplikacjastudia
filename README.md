# 📚 Studia: materiały ze skrzynki uczelnianej

Aplikacja co kilkanaście minut czyta skrzynkę uczelnianą i układa z niej materiały do nauki:

- **Filtr spamu**: reguły (nagłówki serwera, SPF/DMARC, typowe frazy phishingu, newslettery) plus ocena AI. Odfiltrowane maile da się przywrócić jednym kliknięciem.
- **Porządek**: AI rozpoznaje przedmiot, rodzaj (materiał, zadanie, egzamin, plan zajęć, ogłoszenie), robi streszczenie i wyciąga terminy do kalendarza.
- **Wygodne czytanie**: tryb jasny, sepia i ciemny, regulowana czcionka, zapamiętane miejsce czytania. Podgląd PDF, DOCX, PPTX, zdjęć i filmów bez pobierania.
- **Artefakty**: załączniki HTML (np. interaktywne mapy myśli) działają w bezpiecznej piaskownicy. Linki do artefaktów Claude, Google Docs, OneDrive, YouTube, Teams i USOS są rozpoznane i opisane.
- **Quizy i fiszki**: z jednego materiału albo z całego przedmiotu. Fiszki wracają do powtórki według systemu Leitnera.
- **Zapytaj AI**: pytania do konkretnego materiału, np. „wytłumacz prościej”, „jakie pytania mogą być na kolokwium?”.
- **Dodaj ręcznie**: pliki albo zapisane maile (.eml) można wrzucić przeciągnięciem.
- Działa na telefonie i można ją dodać do ekranu głównego jak aplikację.

## Wdrożenie na Railway

1. **New Project → Deploy from GitHub repo**: wybierz repozytorium `aplikacjastudia`. Railway sam wykryje `Dockerfile`.
2. **Volume**: kliknij serwis → *Attach Volume*, mount path `/data`. Bez wolumenu każde wdrożenie kasuje bazę. Aplikacja sama czyta ścieżkę z `RAILWAY_VOLUME_MOUNT_PATH`.
3. **Variables**: ustaw zmienne z tabeli poniżej.
4. **Settings → Networking → Generate Domain**: dostaniesz adres `…up.railway.app`.
5. Opcjonalnie **Healthcheck Path** = `/api/health`.

### Zmienne

| Zmienna | Wymagana | Opis |
|---|---|---|
| `ANTHROPIC_API_KEY` | tak* | Klucz z Claude Console (Settings → API keys). Klucz pokazuje się tylko raz. |
| `IMAP_HOST` | tak** | Serwer IMAP (patrz niżej) |
| `IMAP_USER` | tak** | Pełny adres e-mail |
| `IMAP_PASSWORD` | tak** | Hasło do skrzynki (dla Gmaila: hasło aplikacji) |
| `APP_PASSWORD` | zalecane | Hasło do aplikacji. **Bez niego aplikacja jest otwarta dla każdego, kto zna link.** Logowanie zapamiętuje się na rok. |
| `UNIVERSITY_DOMAINS` | zalecane | Domeny uczelni, np. `uw.edu.pl`. Poczta z nich nigdy nie trafia do spamu. |
| `STUDENT_NAME` | nie | Imię do powitania na pulpicie |
| `IMAP_PORT` / `IMAP_SECURE` | nie | Domyślnie `993` / `true` |
| `IMAP_FOLDERS` | nie | Foldery po przecinku, domyślnie `INBOX` |
| `SYNC_INTERVAL_MINUTES` | nie | Co ile minut sprawdzać pocztę (domyślnie 15, `0` = tylko ręcznie) |
| `SYNC_SINCE_DAYS` | nie | Jak daleko wstecz czytać przy pierwszej synchronizacji (domyślnie 120 dni) |
| `TRUSTED_SENDERS` | nie | Dodatkowi zaufani nadawcy: adresy lub domeny |
| `ANTHROPIC_MODEL` | nie | Model Claude (domyślnie `claude-opus-5-5`) |
| `AI_CONCURRENCY` | nie | Ile maili analizować równolegle (1–4, domyślnie 2) |

\* Bez klucza aplikacja działa (spam filtrowany regułami, czytanie, wyszukiwanie), ale bez streszczeń, przedmiotów, terminów, quizów i fiszek.
\*\* Bez skrzynki materiały można dodawać ręcznie (pliki i .eml).

### Skrzynka: jaki serwer?

- **Google (Gmail / Google Workspace)**: `IMAP_HOST=imap.gmail.com`. Konto musi mieć weryfikację dwuetapową. Hasło aplikacji tworzy się na myaccount.google.com/apppasswords. Na kontach uczelnianych administrator może hasła aplikacji wyłączyć.
- **Microsoft 365 / Outlook**: serwer to `outlook.office365.com`, ale Microsoft wymaga logowania OAuth2, więc **samo hasło nie zadziała**. Na teraz: przekierowanie poczty na skrzynkę IMAP albo ręczne wrzucanie maili. Docelowo: dodanie logowania przez Microsoft.
- **Własny serwer uczelni**: adres IMAP jest zwykle na stronie działu IT („konfiguracja programu pocztowego”).

Aplikacja tylko **czyta** pocztę (tryb read-only): niczego nie usuwa ani nie oznacza w skrzynce.

### Koszty AI

Rozliczenie za zużycie na koncie Claude API. Domyślny model to Claude Opus 5.5 ($4 za milion tokenów wejścia, $20 za milion wyjścia). Analiza maila korzysta z niskiego poziomu wysiłku i jest robiona raz na mail. Quizy i pytania tylko na żądanie. Zużycie z 30 dni widać w **Ustawieniach**. Taniej: `ANTHROPIC_MODEL=claude-sonnet-5-5` ($2 / $10).

Wywołania mają włączone serwerowe przełączanie modelu (`fallbacks: "default"`): jeśli model odmówi odpowiedzi, API spróbuje innym. Można to wyłączyć w `src/ai.js`.

## Lokalnie

```bash
npm install
npm run demo -- --canned     # baza demo z przykładowymi mailami
APP_PASSWORD=demo npm run dev   # http://localhost:3000
npm test
```

Demo zapisuje dane w `./data`. Plik `.env.example` zawiera listę zmiennych.
