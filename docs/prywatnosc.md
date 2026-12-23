# Dane i prywatność

Z naszych serwerów korzystają osoby niepełnoletnie, więc bot zapisuje tylko to, bez czego nie zadziała. Tu jest napisane, co to jest, kto to widzi, jak długo leży i jak to usunąć.

> [!IMPORTANT]
> To opis działania programu, a nie porada prawna. Zanim z bota zaczną korzystać uczniowie, trzeba ustalić z nauczycielem albo dyrekcją, **kto odpowiada za te dane** i kto jest osobą do kontaktu. Zasada jest w [GOVERNANCE.md](https://github.com/Gorka-Dev-Szkola-im-ks-prof-Tischnera/.github/blob/HEAD/GOVERNANCE.md).

## Co bot zapisuje w swojej bazie

| Co | Po co | Jak długo |
|---|---|---|
| Ticket: numer, kategoria, ID autora, kto przejął i zamknął, daty, powód zamknięcia | żeby ticket działał po restarcie bota | 30 dni po usunięciu ticketu |
| Kto został dodany do ticketu i przez kogo | dostęp do kanału | razem z ticketem |
| Sprawa: numer, rodzaj kary, ID ukaranej osoby i moderatora, powód, daty | historia i odwołania | 180 dni. Ban zostaje, dopóki trwa |
| Blokada ticketów: ID osoby i moderatora, powód, data końca | żeby blokada działała | do końca blokady, najwyżej rok |
| Zablokowany kanał: który, kto go zablokował, poprzednie uprawnienia | żeby odblokowanie przywróciło stan sprzed blokady | do odblokowania albo usunięcia kanału |
| Lista wiadomości bota, które opisują osoby | żeby bot umiał je potem usunąć | tak długo, jak sama wiadomość |
| Potwierdzone konto szkolne: ID osoby, data i skrót ID konta w GorkaAPI | żeby jedno konto szkolne potwierdzało jedną osobę | rok, do wyjścia z serwera albo do cofnięcia przez `/weryfikacja` |
| Ustawienia serwera: ID kanałów i ról, treść powitania, kontakt | działanie bota | dopóki bot jest na serwerze |

Okresy może zmienić osoba z uprawnieniem „Zarządzanie serwerem” (`/ustawienia dane`), ale nie da się ustawić „na zawsze”. Gdy bot zostanie usunięty z serwera, po 7 dniach kasuje z bazy wszystko, co o nim wiedział. **Wiadomości na kanałach dziennika zostają wtedy na Discordzie**, więc przed usunięciem albo wyłączeniem bota skasuj te kanały ręcznie.

## Czego bot nie zapisuje

- treści wiadomości i odpowiedzi z formularza ticketu (odpowiedzi leżą w bazie tylko przez chwilę, dopóki nie powstanie kanał),
- nazw użytkowników, nicków i awatarów,
- załączników ani linków do nich,
- wiadomości, które ktoś usunął albo zmienił.

Tego samego nie ma w logach programu.

## Co bot wymienia z innymi projektami Górka Dev

- **GorkaAPI** (`/weryfikacja`): bot dowiaduje się tylko, że masz konto szkolne. Nie prosi o nazwisko, klasę ani mail, więc ich nie dostaje.
- **GórkaGuesser** (`/gra polacz`): bot przekazuje grze ID i nazwę twojego konta na Discordzie, a gra zapisuje je, gdy klikniesz zgodę na jej stronie. Bot nie zapisuje, jakie masz konto w grze. Połączenie usuniesz przez `/gra rozlacz`.

## Co bot wysyła na kanały dziennika

Te wiadomości leżą na Discordzie, w prywatnych kanałach. Bot pamięta każdą z nich i usuwa ją po terminie. Jeśli kanał dziennika widzą wszyscy, bot odmawia pisania na nim.

| Kanał | Co tam jest | Kto widzi | Jak długo |
|---|---|---|---|
| transkrypty | tekst rozmowy z usuniętego ticketu, z nazwami osób | obsługa ticketów | 30 dni |
| log-moderacji | kary z powodem | moderatorzy | 180 dni |
| log-zdarzen | zmiany na serwerze i ręczne działania moderatorów, bez treści wiadomości | moderatorzy | 30 dni |

AutoMod Discorda zatrzymuje wiadomości, ale nie kopiuje ich na żaden kanał.

Wejścia i wyjścia członków bot zapisuje dopiero, gdy administrator to włączy.

## Poufne sprawy

Kategoria „Sprawa prywatna” ma własną rolę („Osoba zaufana”). Moderatorzy i zwykła obsługa ticketów jej nie widzą, a z rozmowy nie powstaje transkrypt.

Jest jedna rzecz, której żaden bot nie zmieni: **administrator serwera na Discordzie widzi każdy kanał**. Formularz mówi o tym wprost i podaje kontakt poza Discordem, na wypadek gdyby sprawa dotyczyła właśnie administratora.

Bot nie jest numerem alarmowym. W zagrożeniu dzwoń pod **112**. Telefon zaufania dla dzieci i młodzieży to **116 111**, bezpłatny i całodobowy.

## Twoje dane

- `/moje-dane pokaz` pokazuje wszystko, co bot o tobie wie, i daje to w pliku.
- `/moje-dane usun` usuwa twoje zakończone tickety, ich transkrypty i wpisy o tobie w dzienniku zdarzeń.

Po usunięciu zostają: trwająca blokada, sprawy (kary) do końca ich terminu, tickety, których kanał jeszcze istnieje (otwarte i zamknięte), dodanie do cudzych ticketów razem z ich transkryptami, potwierdzenie konta szkolnego (cofniesz je przez `/weryfikacja`) i ślady pracy w obsłudze. Bot wypisze, co zostało i do kiedy. Jeśli uważasz, że kara jest niesłuszna albo chcesz usunięcia sprawy, napisz do osoby kontaktowej serwera.

Nie masz dostępu do serwera, bo cię zbanowano? Kontakt jest w wiadomości o banie. Administracja może pokazać i usunąć twoje dane po samym ID (`/dane`).

Usunięte dane mogą jeszcze zostać w kopiach zapasowych hostingu, dopóki nie zastąpi ich nowsza kopia. Opisuje to [wdrozenie.md](wdrozenie.md#kopie-zapasowe).

## Gdy dane wyciekły

Na przykład: token bota trafił do repo, transkrypty zobaczył ktoś obcy, ktoś pobrał bazę.

1. **Zatrzymaj wyciek.** Token: zresetuj go od razu ([instrukcja](wdrozenie.md#wyciekł-token)). Kanał: ukryj go.
2. **Zapisz, co się stało:** kiedy, jakie dane, ilu osób dotyczy. Nie kopiuj przy tym samych danych.
3. **Tego samego dnia** powiedz właścicielom organizacji i nauczycielowi albo dyrekcji. Szkoła może mieć tylko 72 godziny na zgłoszenie do urzędu (UODO), a decyduje o tym dorosły, nie my.
4. Nie opisuj wycieku w publicznym issue. Użyj zakładki **Security > Report a vulnerability**.

---

## English summary

The bot stores Discord IDs, ticket and case metadata, short staff-written reasons and server settings. It never stores message text, usernames or attachments, and keeps form answers only until the ticket channel is created. Tickets are kept for 30 days after deletion, moderation cases for 180 days, event log messages for 30 days, and an hourly job deletes both database rows and the bot's own log messages on Discord. Members can export and erase their data with `/moje-dane`. School verification stores the Discord ID, a date and a hash of the GorkaAPI account ID for up to a year, and never the name, class or email. Before real students use the bot, an adult at the school has to confirm who is responsible for the data.
