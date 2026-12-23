<p align="center">
  <img src="docs/images/logo.svg" width="120" alt="Logo gorkaadmin: ciemna tarcza z biletem na błękitnym tle">
</p>

<h1 align="center">gorkaadmin</h1>

<p align="center">Bot na Discorda dla Górka Dev: tickety, moderacja i administracja serwerem w jednym miejscu.</p>

<p align="center">
  <a href="https://github.com/Gorka-Dev-Szkola-im-ks-prof-Tischnera/.github/blob/HEAD/PROJEKTY.md"><img src="https://raw.githubusercontent.com/Gorka-Dev-Szkola-im-ks-prof-Tischnera/.github/main/profile/assets/status/w-budowie.svg" alt="Status: w budowie" height="24"></a>
</p>

<p align="center">
  <a href=".nvmrc"><img src="https://img.shields.io/badge/Node.js_22-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 22"></a>
  <a href="tsconfig.json"><img src="https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript"></a>
  <a href="https://discord.js.org"><img src="https://img.shields.io/badge/discord.js-5865F2?style=flat-square&logo=discorddotjs&logoColor=white" alt="discord.js"></a>
  <a href="src/db/migrations"><img src="https://img.shields.io/badge/SQLite-003B57?style=flat-square&logo=sqlite&logoColor=white" alt="SQLite"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licencja-MIT-blue?style=flat-square" alt="Licencja MIT"></a>
  <a href="https://github.com/Gorka-Dev-Szkola-im-ks-prof-Tischnera/gorkaadmin/actions/workflows/ci.yml"><img src="https://github.com/Gorka-Dev-Szkola-im-ks-prof-Tischnera/gorkaadmin/actions/workflows/ci.yml/badge.svg" alt="Stan CI"></a>
</p>

<p align="center">
  <a href="#uruchomienie-lokalne"><b>Uruchom u siebie</b></a> ·
  <a href="#polecenia"><b>Polecenia</b></a> ·
  <a href="docs/prywatnosc.md"><b>Dane i prywatność</b></a> ·
  <a href="docs/wdrozenie.md"><b>Wdrożenie</b></a> ·
  <a href="CONTRIBUTING.md"><b>Jak pomóc</b></a>
</p>

*English summary at the bottom.*

> [!WARNING]
> Bot jest gotowy do pierwszych testów, ale **nie działał jeszcze na prawdziwym serwerze**. Testy uruchamiają go na atrapie Discorda, która pilnuje uprawnień i limitów. Zacznij od serwera testowego.

## Co robi

**Tickety**

- Wybierasz kategorię na panelu, odpowiadasz na kilka pytań i dostajesz prywatny kanał z obsługą.
- Obsługa przejmuje ticket, dodaje osoby, zamyka z powodem i otwiera ponownie. Po usunięciu zostaje transkrypt.
- Kategoria poufna omija moderatorów i nie zostawia transkryptu. Przydaje się, gdy skarga dotyczy moderatora.
- Ticket, w którym autor nie odpisuje, dostaje przypomnienie, a potem zamyka się sam.

**Moderacja**

- Ostrzeżenia, przerwy, wyrzucenia i bany są numerowanymi sprawami z historią. Ukarana osoba dostaje powód i kontakt do odwołania.
- Bot nie pozwala ominąć hierarchii ról: nie ukarzesz nikogo, kogo nie możesz ukarać ręcznie.
- Czyszczenie wiadomości z filtrami, tryb powolny, blokowanie kanału, które po odblokowaniu przywraca dokładnie te uprawnienia, które były.

**Administracja**

- `/konfiguracja start` zakłada brakujące role i kanały, a wcześniej pokazuje plan. Możesz użyć go drugi raz, niczego nie zdubluje.
- `/konfiguracja sprawdz` wypisuje, co jest źle ustawione i jak to naprawić.
- Panele ról, rola startowa, powitania, ogłoszenia, dziennik zdarzeń i gotowe reguły AutoMod Discorda.

**Projekty Górka Dev**

- `/gra`: ranking i profil z [GórkaGuessera](https://gorkaguesser.pl), łączenie konta, a na wybranym kanale odliczanie, premiera i codzienna układanka.
- `/weryfikacja`: uczeń potwierdza konto szkolne przez [GorkaAPI](https://gorkaapi.pl) i dostaje rolę. Bot nie poznaje nazwiska, klasy ani maila.

**Prywatność**

- Każdy może zobaczyć i usunąć swoje dane przez `/moje-dane`.
- W bazie nie ma treści wiadomości ani nazw użytkowników, a dane osób znikają po terminie albo gdy przestają być potrzebne. Szczegóły: [docs/prywatnosc.md](docs/prywatnosc.md).

## Uruchomienie lokalne

Potrzebujesz Node.js 22 (`.nvmrc`) i **własnego** bota testowego na **własnym** serwerze.

1. Na [discord.com/developers/applications](https://discord.com/developers/applications) załóż aplikację, wejdź w *Bot* i skopiuj token.
2. Na tej samej stronie włącz **Server Members Intent** i **Message Content Intent**.
3. Zaproś bota na serwer testowy ([link niżej](#zaproszenie-bota)).
4. Uruchom projekt:

```bash
git clone https://github.com/Gorka-Dev-Szkola-im-ks-prof-Tischnera/gorkaadmin.git
cd gorkaadmin
npm install
cp .env.example .env   # wpisz token i ID swojego serwera
npm run dev
```

5. Na serwerze użyj `/ustawienia kontakt`, a potem `/konfiguracja start`.

Bazy nie trzeba stawiać: to jeden plik SQLite, który bot sam zakłada w `data/`. Polecenia też rejestrują się same.

### Zaproszenie bota

Podmień `ID_APLIKACJI` na *Application ID* z Developer Portal:

```
https://discord.com/oauth2/authorize?client_id=ID_APLIKACJI&scope=bot%20applications.commands&permissions=1477737442486
```

Link daje dokładnie te uprawnienia, których bot potrzebuje. Nie ma wśród nich *Administratora* i nie dawaj go botowi.

## Polecenia

Uprawnienie w tabeli to najmniejsze, jakie musi mieć osoba, która używa polecenia. Bot sprawdza je za każdym razem sam.

| Polecenie | Co robi | Kto może |
|---|---|---|
| `/pomoc`, `/info` | co potrafi bot, informacje o serwerze, osobie i bocie | każdy |
| `/moje-dane pokaz`, `usun` | co bot o tobie wie i jak to usunąć | każdy |
| `/gra info`, `ranking`, `profil`, `polacz`, `rozlacz` | GórkaGuesser na Discordzie | każdy |
| `/weryfikacja` | potwierdza konto szkolne i daje rolę | każdy |
| `/ticket dodaj`, `odejmij`, `zamknij` | praca w kanale ticketu | obsługa ticketu, a `zamknij` także autor |
| `/tickety panel`, `kategorie`, `dodaj`, `edytuj`, `usun`, `pytania` | panel, kategorie i formularze | Zarządzanie serwerem |
| `/blokada-ticketow dodaj`, `zdejmij`, `lista` | kto przez jakiś czas nie może otwierać ticketów | Wysyłanie członków na przerwę |
| `/warn`, `/timeout`, `/untimeout` | ostrzeżenie, przerwa i jej koniec | Wysyłanie członków na przerwę |
| `/kick` | wyrzucenie | Wyrzucanie członków |
| `/ban`, `/unban` | ban, także osoby spoza serwera, i jego zdjęcie | Banowanie członków |
| `/sprawa pokaz`, `historia`, `powod`, `uchyl` | historia kar, poprawianie powodu, uchylanie ostrzeżeń | Wysyłanie członków na przerwę |
| `/wyczysc` | usuwa do 100 ostatnich wiadomości, z filtrami | Zarządzanie wiadomościami w tym kanale |
| `/kanal zablokuj`, `odblokuj`, `powolny` | blokada pisania i tryb powolny | Zarządzanie kanałami w tym kanale |
| `/konfiguracja start`, `sprawdz` | zakłada role i kanały, sprawdza ustawienia | Administrator |
| `/ustawienia` | role, kanały, kontakt, weryfikacja, wpisy o grze, terminy usuwania danych | Zarządzanie serwerem |
| `/panel-rol` | wiadomość, z której członkowie sami wybierają role | Zarządzanie rolami |
| `/autorola ustaw`, `wylacz`, `sprawdz` | rola dla nowych osób | Zarządzanie rolami |
| `/powitanie ustaw`, `podglad`, `wylacz` | wiadomość dla nowych osób | Zarządzanie serwerem |
| `/automod status`, `wlacz`, `wylacz` | gotowe reguły AutoMod: spam, wzmianki, wulgaryzmy, zaproszenia | Zarządzanie serwerem |
| `/ogloszenie` | ogłoszenie z podglądem przed wysłaniem | Zarządzanie serwerem |
| `/dane pokaz`, `usun` | dane wskazanej osoby, także takiej, której nie ma już na serwerze | Zarządzanie serwerem |

## Zmienne środowiskowe

Te same zmienne z opisem są w `.env.example`. Pliku `.env` nigdy nie wrzucamy do repo.

| Zmienna | Wymagana | Domyślnie | Do czego |
|---|---|---|---|
| `DISCORD_TOKEN` | tak | brak | token bota z Discord Developer Portal |
| `DISCORD_GUILD_IDS` | tak | brak | ID serwerów, na których bot działa, po przecinku. Inne serwery ignoruje |
| `DATABASE_PATH` | nie | `./data/gorkaadmin.db` | plik bazy SQLite |
| `LOG_LEVEL` | nie | `info` | poziom logów: od `trace` do `fatal` albo `silent` |
| `GORKAGUESSER_BOT_TOKEN` | nie | brak | token do API gry, ten sam co `BOT_API_TOKEN` w GórkaGuesserze. Bez niego `/gra` nie pokaże wyników |
| `GORKAGUESSER_URL` | nie | `https://gorkaguesser.pl` | adres gry |
| `GORKAAPI_CLIENT_ID`, `GORKAAPI_CLIENT_SECRET` | nie | brak | apka z [gorkaapi.pl/dev/apps](https://gorkaapi.pl/dev/apps). Bez nich `/weryfikacja` jest wyłączona |
| `GORKAAPI_REDIRECT_URI` | nie | strona z folderu `site/` | adres, na który GorkaAPI odsyła z kodem |
| `GORKAAPI_URL` | nie | `https://gorkaapi.pl` | adres GorkaAPI |
| `DISCORD_API_URL` | nie | brak | inny adres API Discorda, tylko do testów |

## Komendy npm

| Komenda | Co robi |
|---|---|
| `npm run dev` | bot z przeładowaniem po każdej zmianie |
| `npm test` | testy na atrapie Discorda, bez tokenu i bez internetu |
| `npm run check` | typy, lint, testy i build, czyli to samo co CI |
| `npm run build` | kompilacja do `dist/` |
| `npm start` | bot z `dist/` |

## Stack

| Część | Co |
|---|---|
| Język | TypeScript (strict, ESM), Node.js 22 |
| Discord | discord.js 14, wiadomości na Components V2 |
| Baza | SQLite przez better-sqlite3, migracje pisane ręcznie |
| Walidacja | zod |
| Logi | pino, bez danych użytkowników |
| Testy | Vitest i własna atrapa Discorda |
| Hosting | IceHost.pl, serwer Node.js. Opis w [docs/wdrozenie.md](docs/wdrozenie.md) |

## Struktura projektu

```
src/
  core/        router interakcji, wygląd wiadomości, uprawnienia, dziennik, czas i tekst
  db/          otwieranie bazy i migracje
  settings/    ustawienia serwera
  features/    tickets, moderation, setup, community, privacy
tests/         testy, a w support/ atrapa Discorda
docs/          wdrożenie i prywatność
```

## Status projektu

**W budowie** od grudnia 2026. Aktualny status jest w [PROJEKTY.md](https://github.com/Gorka-Dev-Szkola-im-ks-prof-Tischnera/.github/blob/HEAD/PROJEKTY.md). Co dalej, widać w [Issues](https://github.com/Gorka-Dev-Szkola-im-ks-prof-Tischnera/gorkaadmin/issues).

Projekt należy do [Górka Dev](https://github.com/Gorka-Dev-Szkola-im-ks-prof-Tischnera), a nie do jednej osoby. Kończysz szkołę? Przekaż dostęp do rzeczy z [docs/wdrozenie.md](docs/wdrozenie.md) następcy i dopisz go niżej.

Opiekunowie: [@ReimaginedPixel](https://github.com/ReimaginedPixel) i [@daniel-kub](https://github.com/daniel-kub) (od 2026)

## Jak pomóc

1. Błąd albo konkretny pomysł zgłoś w [Issues](https://github.com/Gorka-Dev-Szkola-im-ks-prof-Tischnera/gorkaadmin/issues), a pytania zadawaj w [Dyskusjach](https://github.com/orgs/Gorka-Dev-Szkola-im-ks-prof-Tischnera/discussions).
2. Zrób forka, gałąź `fix/krotki-opis` i pull request do `main`.
3. Przygotowanie i zasady w kodzie opisuje [CONTRIBUTING.md](CONTRIBUTING.md).

Duża część kodu powstała z pomocą AI. Dlatego tak ważne są testy i review: jeśli czegoś w kodzie nie rozumiesz, to dobry powód, żeby otworzyć issue.

> [!CAUTION]
> Dziury w zabezpieczeniach zgłaszaj prywatnie: zakładka **Security > Report a vulnerability**. Szczegóły w [SECURITY.md](https://github.com/Gorka-Dev-Szkola-im-ks-prof-Tischnera/.github/blob/HEAD/SECURITY.md).

## Licencja

Kod: MIT, zobacz [LICENSE](LICENSE).

---

## English summary

gorkaadmin is a Discord bot by Górka Dev, a student group at a technical high school in Rabka-Zdrój, Poland. It handles support tickets, moderation with numbered cases, and server setup. The bot speaks Polish. It has an automated test suite that runs against a fake Discord server, but it has not been used on a real server yet. To run it you need Node.js 22 and your own Discord application: copy `.env.example` to `.env`, then `npm install` and `npm run dev`. Issues and pull requests in English are welcome.
