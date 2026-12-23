# Jak pomóc w gorkaadmin

Zasady wspólne dla wszystkich repo (gałęzie, commity, review, kod z AI) są w [CONTRIBUTING organizacji](https://github.com/Gorka-Dev-Szkola-im-ks-prof-Tischnera/.github/blob/HEAD/CONTRIBUTING.md). Tutaj jest tylko to, co dotyczy tego projektu.

## Przygotowanie

Potrzebujesz Node.js 22. Do pisania kodu i testów **nie potrzebujesz konta bota**: testy działają na atrapie Discorda.

```bash
npm install
npm run check
```

Jeśli chcesz zobaczyć zmianę na żywo, załóż własnego bota na własnym serwerze testowym. Instrukcja jest w [README](README.md#uruchomienie-lokalne). Nie testuj na serwerze, z którego korzystają uczniowie.

## Gdzie co zmieniać

| Chcesz zmienić | Zajrzyj do |
|---|---|
| tickety, panel, kategorie | `src/features/tickets/` |
| kary, historię spraw, czyszczenie i blokowanie kanałów | `src/features/moderation/` |
| konfigurację serwera, ustawienia, pomoc | `src/features/setup/` |
| powitania, role, ogłoszenia, dziennik zdarzeń, AutoMod | `src/features/community/` |
| dane osobowe i ich usuwanie | `src/features/privacy/` |
| wygląd wiadomości bota | `src/core/ui.ts` |
| tabele w bazie | nowy plik w `src/db/migrations/` |

## Zasady w kodzie

Są w [AGENTS.md](AGENTS.md). Obowiązują tak samo ludzi i narzędzia AI, a najważniejsze to: najpierw baza, potem Discord, każde polecenie samo sprawdza uprawnienia, a tekst od użytkownika przechodzi przez `safe()`.

## Zanim otworzysz Pull Request

1. `npm run check` przechodzi.
2. Nowe zachowanie ma test, który klika tak jak użytkownik. Najprościej zacząć od skopiowania podobnego testu z `tests/`.
3. Jeśli zmieniasz uprawnienia, dane uczniów albo migracje, napisz to w opisie PR-a. Te zmiany czytamy najuważniej.
4. Zrzuty ekranu rób na serwerze testowym, ze zmyślonymi nickami.
