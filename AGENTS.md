# Zasady pracy w tym repo

Dla ludzi i dla narzędzi AI. Zasady całej organizacji: [CONTRIBUTING.md](https://github.com/Gorka-Dev-Szkola-im-ks-prof-Tischnera/.github/blob/HEAD/CONTRIBUTING.md).

## Komendy

| Komenda | Co robi |
|---|---|
| `npm run check` | typy, lint, testy i build. Puść przed każdym PR-em, CI robi to samo |
| `npx vitest run tests/tickets.test.ts` | jeden plik testów |
| `npm run dev` | bot z przeładowaniem, potrzebuje `.env` |

## Układ

| Gdzie | Co |
|---|---|
| `src/core/` | wspólne klocki: router interakcji, karty (`ui.ts`), uprawnienia, dziennik, DM-y, tekst, czas |
| `src/db/migrations/` | SQL uruchamiany przy starcie, po kolei |
| `src/settings/` | ustawienia serwera, każda sekcja ma schemat zod |
| `src/features/<nazwa>/` | funkcje bota. `index.ts` oddaje obiekt `Feature` z poleceniami, przyciskami i zadaniami |
| `tests/support/` | atrapa Discorda i gotowy serwer testowy (`scene.ts`) |

## Zasady, których nie widać w kodzie

- **Najpierw baza, potem Discord.** Zapisz zamiar, wykonaj akcję, zapisz wynik. Bot może paść w każdej linijce i po restarcie ma wiedzieć, co dokończyć.
- **Każde polecenie sprawdza uprawnienia samo.** `setDefaultMemberPermissions` tylko chowa polecenie w menu, administrator serwera może to zmienić. Do uprawnień na serwerze używaj `requirePermission`, a do kanału `requireChannelPermission` z kanałem, **którego dotyczy akcja**. Nigdy `interaction.memberPermissions`.
- **Bot nie pozwala na więcej, niż człowiek może sam.** Kary przechodzą przez `assertCanPunish`, rozdawane role przez `whyRoleIsUnsafe`, i to przy każdym nadaniu, a nie tylko przy ustawianiu.
- **custom_id to dane od klienta.** Buduj je przez `customId()`, a po kliknięciu znajdź wiersz po `guild_id` i `id` i sprawdź uprawnienia od nowa.
- **Tekst od użytkownika** wstawiaj przez `safe()` albo `safeLine()`, a przed zapisem czyść `clean()`.
- **Pingi** są wyłączone w całym kliencie. Jeśli ktoś ma dostać powiadomienie, podaj konkretne ID w `allowedMentions`.
- **Odpowiedź w 3 sekundy.** Zanim dotkniesz API Discorda, wywołaj `deferPrivate()`. Wyjątek: formularz musi być pierwszą odpowiedzią, więc przed nim sprawdzaj tylko bazę.
- **Nie zmieniaj nazw kanałów** po utworzeniu. Discord pozwala na około 2 zmiany na 10 minut, a discord.js po cichu czeka.
- **ID Discorda to zawsze tekst.** Jako liczba traci ostatnie cyfry.
- **Migracji z `main` się nie edytuje.** Dopisz kolejny plik.

## Dane uczniów

Z serwera korzystają osoby niepełnoletnie. Do bazy i logów nie trafiają treści wiadomości, odpowiedzi z formularzy ani nazwy użytkowników. Nowa kolumna z ID osoby potrzebuje wpisu w `src/features/privacy/tables.ts`: jak ją pokazać w `/moje-dane` i kiedy usunąć. Wiadomości bota, które opisują konkretne osoby, wysyłaj przez `writeJournal()`, bo tylko wtedy bot umie je potem usunąć.

## Styl

- Kod i identyfikatory po angielsku, komentarze i teksty dla ludzi po polsku. Do użytkownika mówimy na „ty”, prosto, bez pauz (—).
- Komentarz mówi *dlaczego*, a nie *co*. Oczywistych rzeczy nie komentujemy.
- Błąd, który ma zobaczyć użytkownik, to `UserError` z pełnym zdaniem: co się stało i co z tym zrobić.
- Każda wiadomość bota to `card()` z `core/ui.ts`.

## Testy

Testy uruchamiają prawdziwego bota na atrapie Discorda, która pilnuje uprawnień, hierarchii ról i limitów. Klikaj tak jak użytkownik (`t.discord.command`, `click`, `submit`) i sprawdzaj, co zobaczył i co zmieniło się na serwerze. Jeśli atrapa nie zna trasy API, dopisz ją tak, żeby zachowywała się jak Discord, łącznie z błędami.
