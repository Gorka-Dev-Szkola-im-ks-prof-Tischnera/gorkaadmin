# Wdrożenie gorkaadmin

Dla opiekunów projektu. Do pracy na własnym komputerze wystarczy [README](../README.md).

> [!CAUTION]
> Nie wpisuj tu haseł, tokenów ani kluczy. Piszemy tylko, **gdzie** coś leży i **kto** ma do tego dostęp.

## W skrócie

| Co | Gdzie |
|---|---|
| Hosting | IceHost.pl, serwer Node.js 24 (pakiet Basic). Opłacony do 19 lutego 2027 |
| Baza | plik SQLite na serwerze: `/home/container/data/gorkaadmin.db` |
| Strona z kodem weryfikacji | GitHub Pages, gałąź `gh-pages`, źródło w `site/` |
| Domena i poczta | brak |
| Źródło | gałąź `main` tego repo, paczka z `npm run pack:icehost` |
| Liczba kopii bota | zawsze 1. Dwie odpowiadałyby podwójnie |

Zadziała też Railway (`railway.json`, wolumen pod `/data`, zmienna `RAILWAY_RUN_UID=0`). Każdy inny hosting też się nada, jeśli umie uruchomić obraz Dockera i daje trwały dysk pod `/data`.

## Kto ma dostęp

| Usługa | Do czego | Kto |
|---|---|---|
| IceHost | pliki, `.env`, konsola, kopie zapasowe | [@ReimaginedPixel](https://github.com/ReimaginedPixel) |
| Discord Developer Portal, aplikacja gorkaadmin | token, intenty, zaproszenie bota | do uzupełnienia |
| GitHub, to repo | kod i CI | [@ReimaginedPixel](https://github.com/ReimaginedPixel), [@daniel-kub](https://github.com/daniel-kub) |

Aplikacja na Discordzie powinna należeć do zespołu (*Developer Portal > Teams*), a nie do prywatnego konta jednej osoby. Każdy w zespole musi mieć 2FA. Przeniesienia do zespołu nie da się cofnąć.

Hosting opłaca [@ReimaginedPixel](https://github.com/ReimaginedPixel).

## Pierwsze wdrożenie

1. Załóż aplikację w [Developer Portal](https://discord.com/developers/applications). To ma być **osobna** aplikacja, nie ta od innego bota.
2. W zakładce *Bot* włącz **Server Members Intent** i **Message Content Intent**, a wyłącz *Public Bot*, żeby nikt obcy nie dodał bota do siebie.
3. Zbuduj paczkę: `npm run pack:icehost`. Powstanie `out/gorkaadmin.tar.gz`, bez pliku `.env`.
4. W panelu IceHost, zakładka *Pliki*: wyślij paczkę do `/home/container` i rozpakuj ją.
5. Utwórz tam plik `.env` według `.env.example`. Token wpisuj tylko tutaj.
6. *Parametry startowe*: obraz `nodejs_24`, plik startowy `index.js`. Panel sam robi `npm install` przed startem.
7. Zaproś bota linkiem z [README](../README.md#zaproszenie-bota). Nie dawaj mu uprawnienia *Administrator*, nie potrzebuje go.
8. W *Ustawienia serwera > Role* przesuń rolę bota nad role, którymi ma zarządzać.
9. Na serwerze użyj `/ustawienia kontakt`, a potem `/konfiguracja start` i `/konfiguracja sprawdz`. Ta ostatnia wypisze, czego jeszcze brakuje.

## Jak wdrożyć zmianę

1. Po zmergowaniu PR-a: `npm run pack:icehost`, zatrzymaj serwer w panelu, usuń stary folder `dist`, wyślij i rozpakuj nową paczkę, uruchom. Plików `.env` i `data/` nie ruszaj.
2. Bot zniknie na czas podmiany. Nigdy nie uruchamiaj drugiego obok.
3. Migracje bazy i lista poleceń na Discordzie aktualizują się same przy starcie.
4. Zajrzyj do logów i użyj `/konfiguracja sprawdz`.

## Jak cofnąć zmianę

1. Przełącz się na poprzedni commit, zrób `npm run pack:icehost` i wdróż tę paczkę tak jak zwykle.
2. Migracje bazy działają tylko w przód. Jeśli nowa wersja zmieniła bazę, przywróć też kopię `data/` sprzed wdrożenia.
3. Cofnij też kod przez PR (`git revert`). Inaczej następne wdrożenie przywróci błąd.

## Logi

IceHost: *Konsola*. W logach nie ma treści wiadomości, odpowiedzi z formularzy ani tokenu i tak ma zostać. Pilnuje tego test `tests/logs.test.ts`.

Gdy użytkownik widzi komunikat z kodem błędu, ten sam kod jest w logach.

## Kopie zapasowe

- IceHost: *Kopie zapasowe*. Pakiet ma miejsce na jedną, więc nowa zastępuje starą. Rób ją co najmniej raz w tygodniu, najlepiej przez *Harmonogram*, przy zatrzymanym bocie.
- Dane usunięte przez bota zostają w kopiach, dopóki one nie wygasną. Pamiętaj o tym, gdy ktoś prosi o usunięcie swoich danych.
- Nie kopiuj samego pliku `.db`, gdy bot działa: część danych siedzi w pliku `-wal` obok. Najpierw zatrzymaj bota albo użyj `VACUUM INTO`.
- Przywracając kopię do nowej usługi, nie uruchamiaj tam drugiego bota z tym samym tokenem.

## Wyciekł token

1. Developer Portal, zakładka *Bot*, **Reset Token**. Stary przestaje działać od razu.
2. Wpisz nowy w `.env` na IceHost i zrestartuj serwer.
3. Przejrzyj dziennik zdarzeń serwera i cofnij to, czego nie zrobił nasz bot.
4. Pamiętaj, że z tokenem można było czytać kanały, które widzi bot, w tym tickety. Napisz do właścicieli organizacji i dalej idź według [prywatnosc.md](prywatnosc.md#gdy-dane-wyciekły).

## Co się zwykle psuje

| Objaw | Przyczyna i naprawa |
|---|---|
| bot nie wstaje, log mówi o intentach | w Developer Portal są wyłączone intenty z punktu 2 |
| `/weryfikacja` zawsze kończy się błędem | adres przekierowania w GorkaAPI różni się od `GORKAAPI_REDIRECT_URI`, choćby ukośnikiem na końcu |
| po wdrożeniu zniknęły ustawienia i sprawy | ktoś usunął folder `data/`. Przywróć go z kopii |
| bot działa, ale nie widać poleceń | brakuje ID serwera w `DISCORD_GUILD_IDS` albo bota zaproszono bez `applications.commands` |
| bot nie może ukarać albo nadać roli | jego rola stoi za nisko, zobacz `/konfiguracja sprawdz` |
| polecenia moderacji nie działają mimo uprawnień | serwer wymaga 2FA do moderacji, a właściciel aplikacji bota go nie ma |

Dopisuj tu każdą awarię, która zajęła ci więcej niż kwadrans.

## Wyłączenie bota na stałe

1. Skasuj kanały dziennika (transkrypty, log-moderacji, log-zdarzen). Bez bota nikt nie usunie z nich wiadomości po terminie.
2. Usuń bota z serwera, pliki z IceHost razem z kopiami, a na końcu aplikację w Developer Portal.

## Przekazanie projektu

- [ ] następca jest w `.github/CODEOWNERS` i ma rolę *Maintain* w repo
- [ ] następca ma dostęp do IceHost i jest w zespole w Developer Portal
- [ ] zmieniona jest osoba, która płaci za hosting
- [ ] tabela „Kto ma dostęp” jest aktualna
- [ ] odchodząca osoba nie ma już dostępu do tokenu, a token jest wymieniony

Terminy są w [GOVERNANCE.md](https://github.com/Gorka-Dev-Szkola-im-ks-prof-Tischnera/.github/blob/HEAD/GOVERNANCE.md#przekazanie-projektów-przed-maturą).
