# Wdrożenie gorkaadmin

Dla opiekunów projektu. Do pracy na własnym komputerze wystarczy [README](../README.md).

> [!CAUTION]
> Nie wpisuj tu haseł, tokenów ani kluczy. Piszemy tylko, **gdzie** coś leży i **kto** ma do tego dostęp.

> [!NOTE]
> Bot nie jest jeszcze nigdzie wdrożony. Miejsca „do uzupełnienia” wypełnia osoba, która robi pierwsze wdrożenie.

## W skrócie

| Co | Gdzie |
|---|---|
| Hosting | Railway (plan), projekt i usługa: do uzupełnienia |
| Baza | plik SQLite na wolumenie: `/data/gorkaadmin.db` |
| Domena i poczta | brak, bot nie ma strony www |
| Źródło | gałąź `main` tego repo, obraz z `Dockerfile` |
| Liczba kopii bota | zawsze 1. Dwie odpowiadałyby podwójnie |

Każdy inny hosting też się nada, jeśli umie uruchomić obraz Dockera i daje trwały dysk pod `/data`.

## Kto ma dostęp

| Usługa | Do czego | Kto |
|---|---|---|
| Railway | wdrożenia, zmienne, logi, kopie zapasowe | do uzupełnienia |
| Discord Developer Portal, aplikacja gorkaadmin | token, intenty, zaproszenie bota | do uzupełnienia |
| GitHub, to repo | kod i CI | [@ReimaginedPixel](https://github.com/ReimaginedPixel), [@daniel-kub](https://github.com/daniel-kub) |

Aplikacja na Discordzie powinna należeć do zespołu (*Developer Portal > Teams*), a nie do prywatnego konta jednej osoby. Każdy w zespole musi mieć 2FA. Przeniesienia do zespołu nie da się cofnąć.

Kto płaci za hosting: do uzupełnienia.

## Pierwsze wdrożenie

1. Załóż aplikację w [Developer Portal](https://discord.com/developers/applications). To ma być **osobna** aplikacja, nie ta od innego bota.
2. W zakładce *Bot* włącz **Server Members Intent** i **Message Content Intent**, a wyłącz *Public Bot*, żeby nikt obcy nie dodał bota do siebie.
3. W Railway: nowy projekt, usługa z repo `gorkaadmin`, gałąź `main`. Właściciel organizacji musi wcześniej dać aplikacji Railway dostęp do tego repo (*GitHub Apps > Railway App > Configure*).
4. Dodaj wolumen z punktem montowania `/data`.
5. Ustaw zmienne:

   | Zmienna | Wartość |
   |---|---|
   | `DISCORD_TOKEN` | token z Developer Portal. Trzymaj go tylko tutaj |
   | `DISCORD_GUILD_IDS` | ID serwerów, po przecinku |
   | `RAILWAY_RUN_UID` | `0`, bo Railway montuje wolumen jako root i zwykły użytkownik nie zapisze bazy |

6. W zakładce *Backups* włącz **tylko codzienne** kopie. Domyślnie żadne nie działają, a tygodniowe i miesięczne trzymają usunięte dane przez 27 i 89 dni.
7. Zaproś bota linkiem z [README](../README.md#zaproszenie-bota). Nie dawaj mu uprawnienia *Administrator*, nie potrzebuje go.
8. W *Ustawienia serwera > Role* przesuń rolę bota nad role, którymi ma zarządzać.
9. Na serwerze użyj `/ustawienia kontakt`, a potem `/konfiguracja start` i `/konfiguracja sprawdz`. Ta ostatnia wypisze, czego jeszcze brakuje.

## Jak wdrożyć zmianę

1. Zmerguj PR do `main`. Railway sam zbuduje i uruchomi nową wersję.
2. Bot zniknie na chwilę: przy wolumenie Railway zatrzymuje starą wersję, zanim uruchomi nową.
3. Migracje bazy i lista poleceń na Discordzie aktualizują się same przy starcie.
4. Zajrzyj do logów i użyj `/konfiguracja sprawdz`.

## Jak cofnąć zmianę

1. W Railway przy poprzednim wdrożeniu kliknij menu z trzema kropkami i **Rollback**.
2. Sprawdź zmienne. Rollback przywraca też ich stare wartości, więc jeśli token był w międzyczasie wymieniony, wpisz nowy.
3. Baza się nie cofa. Złą migrację naprawia się kolejną migracją, a starego pliku nie zmieniamy.
4. Cofnij też kod przez PR (`git revert`). Inaczej następne wdrożenie przywróci błąd.

## Logi

Railway: usługa, zakładka *Deployments*, bieżące wdrożenie, *View logs*. W logach nie ma treści wiadomości, odpowiedzi z formularzy ani tokenu i tak ma zostać. Pilnuje tego test `tests/logs.test.ts`.

Gdy użytkownik widzi komunikat z kodem błędu, ten sam kod jest w logach.

## Kopie zapasowe

- Railway, usługa, zakładka *Backups*. Kopie codzienne są trzymane 6 dni, tygodniowe 27, miesięczne 89.
- Dane usunięte przez bota zostają w kopiach, dopóki one nie wygasną. Pamiętaj o tym, gdy ktoś prosi o usunięcie swoich danych.
- Nie kopiuj samego pliku `.db`, gdy bot działa: część danych siedzi w pliku `-wal` obok. Najpierw zatrzymaj bota albo użyj `VACUUM INTO`.
- Przywracając kopię do nowej usługi, nie uruchamiaj tam drugiego bota z tym samym tokenem.

## Wyciekł token

1. Developer Portal, zakładka *Bot*, **Reset Token**. Stary przestaje działać od razu.
2. Wpisz nowy w `DISCORD_TOKEN` na Railway i wdróż.
3. Przejrzyj dziennik zdarzeń serwera i cofnij to, czego nie zrobił nasz bot.
4. Pamiętaj, że z tokenem można było czytać kanały, które widzi bot, w tym tickety. Napisz do właścicieli organizacji i dalej idź według [prywatnosc.md](prywatnosc.md#gdy-dane-wyciekły).

## Co się zwykle psuje

| Objaw | Przyczyna i naprawa |
|---|---|
| bot nie wstaje, log mówi o intentach | w Developer Portal są wyłączone intenty z punktu 2 |
| błąd zapisu bazy po wdrożeniu | brak `RAILWAY_RUN_UID=0` |
| po wdrożeniu zniknęły ustawienia i sprawy | brak wolumenu (trwałego dysku) pod `/data` |
| bot działa, ale nie widać poleceń | brakuje ID serwera w `DISCORD_GUILD_IDS` albo bota zaproszono bez `applications.commands` |
| bot nie może ukarać albo nadać roli | jego rola stoi za nisko, zobacz `/konfiguracja sprawdz` |
| polecenia moderacji nie działają mimo uprawnień | serwer wymaga 2FA do moderacji, a właściciel aplikacji bota go nie ma |

Dopisuj tu każdą awarię, która zajęła ci więcej niż kwadrans.

## Wyłączenie bota na stałe

1. Skasuj kanały dziennika (transkrypty, log-moderacji, log-zdarzen). Bez bota nikt nie usunie z nich wiadomości po terminie.
2. Usuń bota z serwera, usługę i wolumen na Railway razem z kopiami, a na końcu aplikację w Developer Portal.

## Przekazanie projektu

- [ ] następca jest w `.github/CODEOWNERS` i ma rolę *Maintain* w repo
- [ ] następca ma dostęp do Railway i jest w zespole w Developer Portal
- [ ] zmieniona jest osoba, która płaci za hosting
- [ ] tabela „Kto ma dostęp” jest aktualna
- [ ] odchodząca osoba nie ma już dostępu do tokenu, a token jest wymieniony

Terminy są w [GOVERNANCE.md](https://github.com/Gorka-Dev-Szkola-im-ks-prof-Tischnera/.github/blob/HEAD/GOVERNANCE.md#przekazanie-projektów-przed-maturą).
