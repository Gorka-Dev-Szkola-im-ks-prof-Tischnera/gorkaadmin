import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MessageFlags, PermissionFlagsBits as P } from 'discord.js';
import { expect, it, describe, onTestFinished } from 'vitest';
import { DAY, HOUR, MINUTE } from '../src/core/time.js';
import { Bindings, General } from '../src/settings/sections.js';
import { buttonsOf, textOf, type FakeUser } from './support/fake-discord.js';
import { startScene, type Scene } from './support/scene.js';

const REASON = 'spam na kanale KANAREK';

type Options = Record<string, string | number | boolean>;
const punish = (t: Scene, name: string, target: FakeUser, options: Options = {}, by = t.users.mod) =>
  t.run(t.discord.command(by.id, name, { osoba: target.id, powod: REASON, ...options }));
const run = (t: Scene, path: string, options: Options, by = t.users.mod) => t.run(t.discord.command(by.id, path, options));
const cases = (t: Scene) => t.ctx.db.prepare('SELECT * FROM cases ORDER BY id').all() as Record<string, unknown>[];
const caseLog = (t: Scene) => t.discord.messagesIn(t.channels.caseLog.id).map(textOf);
const dms = (t: Scene, user: FakeUser) => t.discord.dmsTo(user.id).map(textOf);
/** Żądania, które coś zmieniają na serwerze, bez odpowiedzi na interakcje i DM-ów. */
const changes = (t: Scene) => t.discord.requests.filter((item) => item.method !== 'GET' && /^\/guilds\/\d+\/(members|bans)/.test(item.path));

describe('kary', () => {
  it('ostrzeżenie: DM, wpis w dzienniku i licznik', async () => {
    const t = await startScene();
    const first = await punish(t, 'warn', t.users.ala);
    expect(first.isPrivate).toBe(true);
    expect(first.text).toContain('Sprawa #1: ostrzeżenie');
    expect(first.text).toContain('1 aktywne ostrzeżenie');
    expect(first.text).toContain('Dostarczona');
    expect((await punish(t, 'warn', t.users.ala)).text).toContain('2 aktywne ostrzeżenia');

    const [notice] = dms(t, t.users.ala);
    for (const part of ['Serwer testowy', 'KANAREK', '#1', 'sekretariat, parter']) expect(notice).toContain(part);
    // Ukarana osoba nie dowiaduje się, kto ją ukarał.
    expect(notice).not.toContain(t.users.mod.id);
    expect(notice).not.toContain('Marta');

    expect(caseLog(t)[0]).toContain(`<@${t.users.mod.id}>`);
    expect(cases(t)[0]).toMatchObject({ number: 1, type: 'warn', state: 'done', dm_state: 'sent', target_id: t.users.ala.id, moderator_id: t.users.mod.id });
    expect(t.ctx.db.prepare('SELECT kind, subject_user_id, ref_number FROM posted_messages').get()).toEqual({ kind: 'case', subject_user_id: t.users.ala.id, ref_number: 1 });
    expect(t.logs.join('')).not.toContain('KANAREK');
  });

  it('przerwa: czas po ludzku, koniec dla Discorda i powód bez treści w dzienniku zdarzeń', async () => {
    const t = await startScene();
    const outcome = await punish(t, 'timeout', t.users.ala, { czas: '1h 30m' });
    expect(outcome.text).toContain('Sprawa #1: przerwa');
    expect(outcome.text).toContain('1 godz. 30 min');
    const until = Date.now() + 90 * MINUTE;
    expect(Date.parse(t.discord.guild.members.get(t.users.ala.id)?.communication_disabled_until ?? '')).toBe(until);
    expect(dms(t, t.users.ala)[0]).toContain(`1 godz. 30 min, do <t:${until / 1000}:f>`);
    expect(changes(t)[0]?.reason).toBe(`Sprawa #1, moderator ${t.users.mod.id}`);
  });

  it('przerwa na równo 28 dni mieści się w limicie Discorda', async () => {
    const t = await startScene();
    expect((await punish(t, 'timeout', t.users.ala, { czas: '28d' })).text).toContain('Gotowe');
    const until = Date.parse(t.discord.guild.members.get(t.users.ala.id)?.communication_disabled_until ?? '');
    expect(until).toBeLessThan(Date.now() + 28 * DAY);
    expect(until).toBeGreaterThan(Date.now() + 28 * DAY - MINUTE);
  });

  it.each([['10', 'Nie rozumiem'], ['jutro', 'Nie rozumiem'], ['30s', 'od 1 minuty'], ['29d', 'do 28 dni']])('odrzuca czas %s', async (czas, expected) => {
    const t = await startScene();
    expect((await punish(t, 'timeout', t.users.ala, { czas })).text).toContain(expected);
    expect(cases(t)).toEqual([]);
  });

  it('podpowiada czas', async () => {
    const t = await startScene();
    const choices = async (typed: string) => (await t.run(t.discord.autocomplete(t.users.mod.id, 'timeout', 'czas', typed))).choices;
    expect(await choices('')).toContainEqual({ name: '1 godz.', value: '1h' });
    expect(await choices('45m')).toEqual([{ name: '45 min', value: '45m' }]);
    expect(await choices('1')).toEqual(['10m', '1h', '12h', '1d', '14d'].map((value) => expect.objectContaining({ value }) as unknown));
    expect(await choices('99d')).toEqual([]);
  });

  it('kończy przerwę, ale tylko gdy trwa', async () => {
    const t = await startScene();
    expect((await punish(t, 'untimeout', t.users.ala)).text).toContain('nie jest teraz na przerwie');
    await punish(t, 'timeout', t.users.ala, { czas: '1d' });
    expect((await punish(t, 'untimeout', t.users.ala)).text).toContain('Sprawa #2: koniec przerwy');
    expect(t.discord.guild.members.get(t.users.ala.id)?.communication_disabled_until).toBeNull();
  });

  it('wyrzucenie: DM idzie przed akcją', async () => {
    const t = await startScene();
    expect((await punish(t, 'kick', t.users.ala)).text).toContain('Dostarczona');
    expect(t.discord.guild.members.has(t.users.ala.id)).toBe(false);
    expect(dms(t, t.users.ala)[0]).toContain('Wyrzucenie z serwera');
  });

  it('zamknięte DM-y nie zatrzymują bana', async () => {
    const t = await startScene();
    t.discord.closedDms.add(t.users.ala.id);
    expect((await punish(t, 'ban', t.users.ala, { 'usun-wiadomosci': 3_600 })).text).toContain('nie przyjmuje wiadomości');
    expect(t.discord.guild.bans.has(t.users.ala.id)).toBe(true);
    expect(changes(t)[0]?.body).toEqual({ delete_message_seconds: 3_600 });
    expect(cases(t)[0]).toMatchObject({ state: 'done', dm_state: 'blocked' });
  });

  it('ban osoby spoza serwera, a drugi raz już nie', async () => {
    const t = await startScene();
    const stranger = t.discord.addUser('Obcy');
    const outcome = await punish(t, 'ban', stranger);
    expect(outcome.text).toContain('Sprawa #1: ban');
    expect(outcome.text).not.toContain('Wiadomość prywatna');
    expect(dms(t, stranger)).toEqual([]);
    expect((await punish(t, 'ban', stranger)).text).toContain('ma już bana');
    expect(cases(t)).toHaveLength(1);
  });

  it('bez kontaktu i bez dziennika kary dalej działają', async () => {
    const t = await startScene();
    t.ctx.settings.update(t.guildId, General, { contact: '' });
    t.ctx.settings.update(t.guildId, Bindings, { caseLogChannelId: null });
    const outcome = await punish(t, 'warn', t.users.ala);
    expect(outcome.text).toContain('Gotowe');
    expect(outcome.text).toContain('Nie ustawiono kanału dziennika');
    expect(dms(t, t.users.ala)[0]).toContain('administracja serwera');
  });

  it('awaria dziennika nie udaje, że kara się nie udała', async () => {
    const t = await startScene();
    t.discord.failNext('POST', new RegExp(`/channels/${t.channels.caseLog.id}/messages`), 0, { status: 500, times: 4 });
    const outcome = await punish(t, 'kick', t.users.ala);
    expect(outcome.text).toContain('Gotowe');
    expect(outcome.text).toContain('Nie udało się dodać wpisu');
  });

  it('powód jest pokazany dosłownie, bez pingów i formatowania', async () => {
    const t = await startScene();
    await punish(t, 'warn', t.users.ala, { powod: '@everyone [klik](https://evil.example)' });
    for (const text of [dms(t, t.users.ala)[0], caseLog(t)[0]]) expect(text).toContain('\\@everyone \\[klik\\]');
    expect(t.discord.messagesIn(t.channels.caseLog.id)[0]?.allowed_mentions).toEqual({ parse: [], replied_user: false });
  });
});

describe('odmowy', () => {
  it('sprawdza uprawnienia także wtedy, gdy serwer pokazał polecenie każdemu', async () => {
    const t = await startScene();
    for (const [path, options] of [
      ['warn', {}], ['timeout', { czas: '1h' }], ['untimeout', {}], ['kick', {}], ['ban', {}], ['unban', {}],
    ] as [string, Options][]) {
      const outcome = await t.run(t.discord.command(t.users.olek.id, path, { osoba: t.users.ala.id, powod: REASON, ...options }, { force: true }));
      expect(outcome.text, path).toContain('Potrzebujesz do tego uprawnienia');
    }
    for (const [path, options] of [
      ['sprawa pokaz', { numer: 1 }], ['sprawa historia', { osoba: t.users.ala.id }], ['sprawa powod', { numer: 1, tresc: 'nowy' }], ['sprawa uchyl', { numer: 1, powod: 'pomyłka' }],
    ] as [string, Options][]) {
      const outcome = await t.run(t.discord.command(t.users.olek.id, path, options, { force: true }));
      expect(outcome.text, path).toContain('Potrzebujesz do tego uprawnienia');
    }
    expect(cases(t)).toEqual([]);
    expect(changes(t)).toEqual([]);
  });

  it('pilnuje hierarchii: siebie, bota, właściciela, równych i wyższych', async () => {
    const t = await startScene();
    const equal = t.discord.addMember('Druga moderatorka', [t.roles.moderator]);
    const owner = t.discord.users.get(t.discord.guild.owner_id);
    const above = t.discord.addMember('Nad botem', [t.discord.addRole('Wysoka', { position: 60 })]);
    await t.settle();
    for (const [target, expected] of [
      [t.users.mod, 'sobie'], [t.discord.bot, 'Nie zrobię'], [owner, 'właściciel'], [equal, 'tak wysoko jak Twoja'], [t.users.admin, 'tak wysoko jak Twoja'],
    ] as [FakeUser, string][]) {
      for (const [name, options] of [['warn', {}], ['timeout', { czas: '1h' }], ['kick', {}], ['ban', {}]] as [string, Options][]) {
        expect((await punish(t, name, target, options)).text, `${name} ${target.username}`).toContain(expected);
      }
    }
    expect((await punish(t, 'kick', above, {}, owner)).text).toContain('Rola bota stoi za nisko');
    expect(cases(t)).toEqual([]);
    expect(changes(t)).toEqual([]);
  });

  it('bierze role z Discorda, a nie z pamięci', async () => {
    const t = await startScene();
    // Awans, o którym bot nie dostał jeszcze zdarzenia.
    const member = t.discord.guild.members.get(t.users.ala.id);
    if (member) member.roles = [t.roles.admin.id];
    expect((await punish(t, 'kick', t.users.ala)).text).toContain('tak wysoko jak Twoja');
  });

  it('nie działa na osobę, która wyszła, ani gdy nie da się sprawdzić jej ról', async () => {
    const t = await startScene();
    t.discord.removeMember(t.users.olek.id);
    expect((await punish(t, 'warn', t.users.olek)).text).toContain('nie ma na serwerze');
    t.discord.failNext('GET', /\/members\//, 0, { status: 500, times: 4 });
    expect((await punish(t, 'ban', t.users.ala)).text).toContain('Coś poszło nie tak');
    expect(t.discord.guild.bans.size).toBe(0);
    expect(cases(t)).toEqual([]);
  });

  it('mówi, czego brakuje botowi, zanim cokolwiek zapisze', async () => {
    const t = await startScene();
    t.discord.setBotPermissions(P.ViewChannel | P.SendMessages);
    await t.settle();
    expect((await punish(t, 'ban', t.users.ala)).text).toContain('Banowanie członków');
    expect(cases(t)).toEqual([]);
  });

  it('powód z samych spacji nie przechodzi', async () => {
    const t = await startScene();
    expect((await punish(t, 'warn', t.users.ala, { powod: '     ' })).text).toContain('co najmniej 3 znaki');
    expect(cases(t)).toEqual([]);
  });

  it('dwie kary naraz: druga odpada, a numeracja nie ma dziury', async () => {
    const t = await startScene();
    const both = [1, 2].map(() => t.discord.command(t.users.mod.id, 'kick', { osoba: t.users.ala.id, powod: REASON }));
    await t.settle();
    expect(both.filter((outcome) => outcome.text.includes('Gotowe'))).toHaveLength(1);
    expect(both.filter((outcome) => outcome.text.includes('właśnie trwa'))).toHaveLength(1);
    expect(changes(t)).toHaveLength(1);
    await punish(t, 'warn', t.users.olek);
    expect(cases(t).map((item) => item.number)).toEqual([1, 2]);
  });
});

describe('gdy Discord zawodzi', () => {
  it('odmowa: sprawa nieudana, sprostowanie w DM-ie, powód dla moderatora', async () => {
    const t = await startScene();
    t.discord.failNext('PUT', /\/bans\//, 50_013);
    const outcome = await punish(t, 'ban', t.users.ala);
    expect(outcome.text).toContain('Nie udało się');
    expect(outcome.text).toContain('Bot nie ma do tego uprawnień');
    expect(cases(t)[0]).toMatchObject({ state: 'failed' });
    expect(dms(t, t.users.ala)).toHaveLength(2);
    expect(dms(t, t.users.ala)[1]).toContain('Sprostowanie');
    expect(caseLog(t)).toEqual([]);
    expect((await run(t, 'sprawa historia', { osoba: t.users.ala.id })).text).toContain('nie ma żadnych spraw');
    expect((await run(t, 'sprawa pokaz', { numer: 1 })).text).toContain('nieudana');
    expect(t.logs.join('')).not.toContain('KANAREK');
  });

  it('odmowa przerwy: bez DM-a, bo miał iść dopiero po akcji', async () => {
    const t = await startScene();
    t.discord.failNext('PATCH', /\/members\//, 50_013);
    await punish(t, 'timeout', t.users.ala, { czas: '1h' });
    expect(dms(t, t.users.ala)).toEqual([]);
  });

  it('brak potwierdzenia: stan niepewny, bez sprostowania i z prośbą o sprawdzenie', async () => {
    const t = await startScene();
    t.discord.failNext('DELETE', /\/members\//, 0, { status: 502, times: 4 });
    expect((await punish(t, 'kick', t.users.ala)).text).toContain('nie potwierdził');
    expect(cases(t)[0]).toMatchObject({ state: 'unknown' });
    expect(dms(t, t.users.ala)).toHaveLength(1);
    expect(caseLog(t)[0]).toContain('Bot nie wie');
  });

  it('po awarii bota przerwana sprawa trafia do sprawdzenia i nie blokuje następnych', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gorkaadmin-'));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const t = await startScene({ databasePath: join(dir, 'test.db') });
    t.ctx.db
      .prepare("INSERT INTO cases (guild_id, number, type, state, target_id, moderator_id, reason, created_at) VALUES (?, 7, 'kick', 'pending', ?, ?, 'powód', ?)")
      .run(t.guildId, t.users.ala.id, t.users.mod.id, Date.now());
    t.ctx.db.prepare("INSERT INTO guild_counters (guild_id, name, value) VALUES (?, 'case', 7)").run(t.guildId);
    expect((await punish(t, 'warn', t.users.ala)).text).toContain('właśnie trwa');
    const after: Scene = { ...t, ...(await t.restart()) };
    expect(cases(after)[0]).toMatchObject({ number: 7, state: 'unknown' });
    expect(caseLog(after)[0]).toContain('Bot nie wie');
    expect((await punish(after, 'warn', t.users.ala)).text).toContain('Sprawa #8');
  });
});

describe('bany', () => {
  it('/unban z listy podpowiedzi zamyka sprawę bana', async () => {
    const t = await startScene();
    await punish(t, 'ban', t.users.ala);
    const hints = await t.run(t.discord.autocomplete(t.users.mod.id, 'unban', 'osoba', 'AL'));
    expect(hints.choices).toEqual([{ name: `ala (${t.users.ala.id})`, value: t.users.ala.id }]);
    t.advance(HOUR);
    expect((await punish(t, 'unban', t.users.ala)).text).toContain('Sprawa #2: zdjęcie bana');
    expect(t.discord.guild.bans.size).toBe(0);
    expect(cases(t)[0]).toMatchObject({ type: 'ban', ended_at: Date.now() });
    expect((await punish(t, 'unban', t.users.ala)).text).toContain('nie ma bana');
    expect(cases(t)).toHaveLength(2);
  });

  it('nie zdradza listy zbanowanych osobom bez uprawnienia', async () => {
    const t = await startScene();
    await punish(t, 'ban', t.users.ala);
    expect((await t.run(t.discord.autocomplete(t.users.olek.id, 'unban', 'osoba', ''))).choices).toEqual([]);
  });

  it('odrzuca ID, które nie jest ID', async () => {
    const t = await startScene();
    expect((await run(t, 'unban', { osoba: 'Ala', powod: REASON })).text).toContain('od 17 do 20 cyfr');
  });

  it('ręczne zdjęcie bana kończy tylko ostatni ban', async () => {
    const t = await startScene();
    await punish(t, 'ban', t.users.ala);
    await punish(t, 'unban', t.users.ala);
    const firstEnd = cases(t)[0]?.ended_at;
    t.advance(DAY);
    await punish(t, 'ban', t.users.ala);
    expect(cases(t)[2]).toMatchObject({ type: 'ban', ended_at: null });
    t.advance(DAY);
    t.discord.unban(t.users.ala.id);
    await t.settle();
    expect(cases(t).map((item) => item.ended_at)).toEqual([firstEnd, null, Date.now()]);
  });

  it('ban zdjęty, gdy bot nie działał, kończy się przy następnym banie', async () => {
    const t = await startScene();
    await punish(t, 'ban', t.users.ala);
    t.discord.guild.bans.delete(t.users.ala.id);
    await punish(t, 'ban', t.users.ala);
    expect(cases(t).map((item) => item.ended_at !== null)).toEqual([true, false]);
  });
});

describe('/sprawa', () => {
  it('historia: od najnowszej, po 10, z przyciskami dla uprawnionych', async () => {
    const t = await startScene();
    const insert = t.ctx.db.prepare(
      "INSERT INTO cases (guild_id, number, type, state, target_id, moderator_id, reason, created_at) VALUES (?, ?, 'warn', 'done', ?, ?, ?, ?)",
    );
    for (let i = 1; i <= 23; i++) insert.run(t.guildId, i, t.users.ala.id, t.users.mod.id, `powód numer ${i}`, Date.now());
    const outcome = await run(t, 'sprawa historia', { osoba: t.users.ala.id });
    expect(outcome.text).toContain('23 aktywne ostrzeżenia');
    expect(outcome.text.match(/\*\*#\d+/g)).toEqual(Array.from({ length: 10 }, (_, i) => `**#${23 - i}`));
    expect(buttonsOf(outcome.last).map((button) => button.label)).toEqual(['Starsze']);
    const second = await t.run(t.discord.click(t.users.mod.id, outcome.last, 'Starsze'));
    expect(second.text).toContain('Strona 2 z 3');
    const third = await t.run(t.discord.click(t.users.mod.id, second.last, 'Starsze'));
    expect(third.text).toMatch(/powód numer 1$/m);
    expect(buttonsOf(third.last).map((button) => button.label)).toEqual(['Nowsze']);

    const forged = await t.run(t.discord.forgeClick(t.users.olek.id, `ga1:case.history:${t.users.ala.id}:1`, t.channels.general.id));
    expect(forged.text).toContain('Potrzebujesz do tego uprawnienia');
    for (const page of ['999', '-5', 'x', '1.5']) {
      expect((await t.run(t.discord.forgeClick(t.users.mod.id, `ga1:case.history:${t.users.ala.id}:${page}`, t.channels.general.id))).text).toMatch(/Strona [13] z 3/);
    }
  });

  it('uchylenie zostaje w historii, ale nie liczy się do aktywnych', async () => {
    const t = await startScene();
    await punish(t, 'warn', t.users.ala);
    expect((await run(t, 'sprawa uchyl', { numer: 1, powod: 'pomyłka' })).text).toContain('uchylone');
    const history = (await run(t, 'sprawa historia', { osoba: t.users.ala.id })).text;
    expect(history).toContain('0 aktywnych ostrzeżeń');
    expect(history).toContain('(uchylone)');
    expect(caseLog(t)).toHaveLength(1);
    expect(caseLog(t)[0]).toContain('pomyłka');
    expect((await run(t, 'sprawa uchyl', { numer: 1, powod: 'jeszcze raz' })).text).toContain('już uchylone');
    expect((await run(t, 'sprawa pokaz', { numer: 1 })).text).toContain('pomyłka');
  });

  it('nie uchyla ostrzeżenia komuś o tej samej pozycji', async () => {
    const t = await startScene();
    const other = t.discord.addMember('Inna moderatorka', [t.roles.moderator]);
    await t.settle();
    await t.run(t.discord.command(t.users.admin.id, 'warn', { osoba: t.users.mod.id, powod: 'nadużycie' }));
    expect((await run(t, 'sprawa uchyl', { numer: 1, powod: 'koleżanka' }, other)).text).toContain('co najmniej tak wysoko');
    expect(cases(t)[0]).toMatchObject({ revoked_at: null });
  });

  it('uchylić można tylko ostrzeżenie', async () => {
    const t = await startScene();
    await punish(t, 'timeout', t.users.ala, { czas: '1h' });
    expect((await run(t, 'sprawa uchyl', { numer: 1, powod: 'pomyłka' })).text).toContain('/untimeout');
    expect(cases(t)[0]).toMatchObject({ revoked_at: null });
  });

  it('powód zmienia autor sprawy albo osoba zarządzająca serwerem', async () => {
    const t = await startScene();
    const other = t.discord.addMember('Inna moderatorka', [t.roles.moderator]);
    await t.settle();
    await punish(t, 'warn', t.users.ala);
    expect((await run(t, 'sprawa powod', { numer: 1, tresc: 'cudzy powód' }, other)).text).toContain('założyła sprawę');
    expect((await run(t, 'sprawa powod', { numer: 1, tresc: 'poprawiony' })).text).toContain('nowy powód');
    expect(caseLog(t)[0]).toContain('poprawiony');
    await run(t, 'sprawa powod', { numer: 1, tresc: 'od admina' }, t.users.admin);
    expect(cases(t)[0]).toMatchObject({ reason: 'od admina' });
    expect((await run(t, 'sprawa powod', { numer: 1, tresc: '   ' })).text).toContain('co najmniej 3 znaki');
  });

  it('usunięty wpis w dzienniku nie przeszkadza w poprawce', async () => {
    const t = await startScene();
    await punish(t, 'warn', t.users.ala);
    t.discord.messagesIn(t.channels.caseLog.id).length = 0;
    expect((await run(t, 'sprawa powod', { numer: 1, tresc: 'poprawiony' })).text).toContain('nowy powód');
    t.discord.deleteChannel(t.channels.caseLog.id);
    expect((await run(t, 'sprawa powod', { numer: 1, tresc: 'jeszcze raz' })).text).toContain('nowy powód');
  });

  it('nikt nie poprawia ani nie uchyla sprawy o sobie', async () => {
    const t = await startScene();
    await punish(t, 'warn', t.users.mod, {}, t.users.admin);
    expect((await run(t, 'sprawa uchyl', { numer: 1, powod: 'pomyłka' })).text).toContain('dotyczy Ciebie');
    expect((await run(t, 'sprawa powod', { numer: 1, tresc: 'nic takiego' })).text).toContain('dotyczy Ciebie');
    expect(cases(t)[0]).toMatchObject({ reason: REASON, revoked_at: null });
  });

  it('nie pokazuje spraw z innego serwera', async () => {
    const t = await startScene();
    t.ctx.db
      .prepare("INSERT INTO cases (guild_id, number, type, state, target_id, moderator_id, reason, created_at) VALUES ('999', 1, 'warn', 'done', ?, ?, 'obcy', 1)")
      .run(t.users.ala.id, t.users.mod.id);
    expect((await run(t, 'sprawa pokaz', { numer: 1 })).text).toContain('Nie ma sprawy #1');
    expect((await run(t, 'sprawa uchyl', { numer: 1, powod: 'pomyłka' })).text).toContain('Nie ma sprawy #1');
    expect((await run(t, 'sprawa historia', { osoba: t.users.ala.id })).text).toContain('nie ma żadnych spraw');
  });

  it('wszystkie odpowiedzi widzi tylko moderator', async () => {
    const t = await startScene();
    await punish(t, 'warn', t.users.ala);
    for (const outcome of [await run(t, 'sprawa pokaz', { numer: 1 }), await run(t, 'sprawa historia', { osoba: t.users.ala.id }), await run(t, 'sprawa powod', { numer: 1, tresc: 'nowy' })]) {
      expect(outcome.last.flags & MessageFlags.Ephemeral).toBeTruthy();
    }
    expect(t.discord.messagesIn(t.channels.general.id)).toEqual([]);
  });
});
