import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlagsBits as P } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { writeJournal, type JournalKind } from '../src/core/journal.js';
import { DAY, HOUR } from '../src/core/time.js';
import { card } from '../src/core/ui.js';
import { openDatabase } from '../src/db/open.js';
import { PERSONAL_COLUMNS } from '../src/features/privacy/tables.js';
import { Bindings, Retention } from '../src/settings/sections.js';
import { textOf, type FakeUser, type Outcome } from './support/fake-discord.js';
import { startScene, type Scene } from './support/scene.js';

// ---- wiersze w bazie --------------------------------------------------------

let serial = 1;

/** Dopisuje wiersz. Kolumny niepodane biorą wartości domyślne z migracji. */
function insert(t: Scene, table: string, values: Record<string, string | number | null>): number {
  const columns = Object.keys(values);
  return Number(t.ctx.db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...Object.values(values)).lastInsertRowid);
}

function addCategory(t: Scene, label: string, confidential = false): number {
  return insert(t, 'ticket_categories', { guild_id: t.guildId, key: `k${serial++}`, label, confidential: confidential ? 1 : 0, role_id: confidential ? t.roles.trusted.id : null });
}

function addTicket(t: Scene, categoryId: number, opener: FakeUser, values: Record<string, string | number | null> = {}): { id: number; number: number } {
  const number = serial++;
  const id = insert(t, 'tickets', { guild_id: t.guildId, number, category_id: categoryId, status: 'open', opener_id: opener.id, open_interaction_id: String(serial++), channel_id: `90000000000000${serial++}`, last_human_at: Date.now(), created_at: Date.now(), applied_rev: 1, ...values });
  return { id, number };
}

const closed = () => ({ status: 'closed', closed_at: Date.now(), close_cause: 'staff' });
const deleted = () => ({ ...closed(), status: 'deleted', deleted_at: Date.now(), delete_cause: 'staff' });

function addCase(t: Scene, target: FakeUser, values: Record<string, string | number | null> = {}): number {
  const number = serial++;
  insert(t, 'cases', { guild_id: t.guildId, number, type: 'warn', state: 'done', target_id: target.id, moderator_id: t.users.mod.id, reason: 'spam', created_at: Date.now(), ...values });
  return number;
}

function addBlock(t: Scene, user: FakeUser, days: number): void {
  insert(t, 'ticket_blocks', { guild_id: t.guildId, user_id: user.id, blocked_by: t.users.mod.id, reason: 'żarty', created_at: Date.now(), expires_at: Date.now() + days * DAY });
}

/** Prawdziwa wiadomość bota w dzienniku. Zwraca jej ID. */
async function post(t: Scene, kind: JournalKind, user: FakeUser, number?: number): Promise<string> {
  const guild = t.ctx.client.guilds.cache.get(t.guildId);
  if (!guild) throw new Error('Bota nie ma na serwerze');
  const result = await writeJournal(t.ctx, guild, kind, card({ body: `wpis ${kind}` }), { userId: user.id, ...(number !== undefined && { number }) });
  if (!result.ok) throw new Error(`Wpis nie wyszedł: ${result.reason}`);
  return result.message.id;
}

const numbers = (t: Scene, table: 'tickets' | 'cases') => t.ctx.db.prepare(`SELECT number FROM ${table} ORDER BY number`).pluck().all() as number[];
const postedIds = (t: Scene) => t.ctx.db.prepare('SELECT message_id FROM posted_messages ORDER BY message_id').pluck().all() as string[];
const isOnDiscord = (t: Scene, messageId: string) => [...t.discord.messages.values()].flat().some((message) => message.id === messageId);

function file(outcome: Outcome): Record<string, unknown> & { tickety: Record<string, unknown>[]; sprawy: Record<string, unknown>[]; wiadomosciBota: Record<string, unknown>[] } {
  return JSON.parse(outcome.last.attachments[0]?.text ?? '') as ReturnType<typeof file>;
}

/** Osoba z „Zarządzaniem serwerem”, ale bez „Administratora”. */
const addSecretary = (t: Scene) => t.discord.addMember('Sekretarz', [t.discord.addRole('Sekretariat', { permissions: P.ManageGuild, position: 35 })]);

// ---- testy ------------------------------------------------------------------

describe('spis kolumn z ID osób', () => {
  /** Kolumny kończące się jak ID osoby, które nią nie są. Nową dopisz tu tylko wtedy, gdy to naprawdę nie jest osoba. */
  const NOT_PEOPLE = ['guild_id', 'message_id', 'channel_id', 'category_id', 'role_id', 'ticket_id', 'panel_id', 'open_interaction_id', 'control_message_id', 'last_message_id'];

  it('obejmuje każdą kolumnę z bazy', () => {
    const db = openDatabase(':memory:');
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").pluck().all() as string[];
    const people = tables.flatMap((table) =>
      (db.pragma(`table_info(${table})`) as { name: string }[]).filter(({ name }) => /(_id|_by)$/.test(name) && !NOT_PEOPLE.includes(name)).map(({ name }) => `${table}.${name}`),
    );
    expect(people).toContain('tickets.opener_id');
    expect([...new Set(PERSONAL_COLUMNS.map(({ table, column }) => `${table}.${column}`))].sort()).toEqual(people.sort());
  });

  it('mówi prawdę o usuwaniu na życzenie i o tym, że nic nie zostaje na zawsze', async () => {
    const t = await startScene();
    const { ala, olek } = t.users;
    const category = addCategory(t, 'Pomoc');
    addTicket(t, category, ala, deleted());
    const other = addTicket(t, category, olek, { ...deleted(), claimed_by: ala.id, closed_by: ala.id });
    insert(t, 'ticket_members', { ticket_id: other.id, user_id: ala.id, added_by: t.users.mod.id, added_at: Date.now() });
    insert(t, 'ticket_members', { ticket_id: other.id, user_id: t.users.admin.id, added_by: ala.id, added_at: Date.now() });
    addBlock(t, ala, 30);
    insert(t, 'ticket_blocks', { guild_id: t.guildId, user_id: olek.id, blocked_by: ala.id, reason: 'x', created_at: Date.now(), expires_at: Date.now() + DAY });
    const own = addCase(t, ala);
    addCase(t, olek, { moderator_id: ala.id, revoked_at: Date.now(), revoked_by: ala.id });
    insert(t, 'channel_locks', { channel_id: '900000000000000001', guild_id: t.guildId, locked_by: ala.id, locked_at: Date.now(), snapshot: '[]' });
    insert(t, 'verifications', { guild_id: t.guildId, user_id: ala.id, account_hash: 'x', verified_at: Date.now() });
    await post(t, 'event', ala);
    await post(t, 'case', ala, own);
    const left = () =>
      PERSONAL_COLUMNS.filter(({ table, column, where = '1' }) => (t.ctx.db.prepare(`SELECT count(*) FROM ${table} WHERE ${column} = ? AND ${where}`).pluck().get(ala.id) as number) > 0);
    expect(left()).toEqual(PERSONAL_COLUMNS);

    const preview = await t.run(t.discord.command(ala.id, 'moje-dane usun'));
    await t.run(t.discord.click(ala.id, preview.last, 'Usuń dane'));
    expect(left()).toEqual(PERSONAL_COLUMNS.filter((item) => !item.erasable));

    t.advance(400 * DAY);
    await t.job('retencja');
    expect(left()).toEqual([]);
  });
});

describe('/moje-dane pokaz', () => {
  it('daje plik ze wszystkim o tej osobie i nie zdradza, kto wystawił sprawę', async () => {
    const t = await startScene();
    const { ala, olek, mod } = t.users;
    const category = addCategory(t, 'Pomoc z apką');
    const ticket = addTicket(t, category, ala, { ...closed(), closed_by: mod.id, claimed_by: mod.id, close_reason: 'Naprawione' });
    const foreign = addTicket(t, category, olek);
    insert(t, 'ticket_members', { ticket_id: foreign.id, user_id: ala.id, added_by: mod.id, added_at: Date.now() });
    const warn = addCase(t, ala, { reason: 'Spam na ogólnym', revoked_at: Date.now(), revoked_by: mod.id, revoke_reason: 'Pomyłka' });
    addCase(t, olek, { reason: 'Cudza sprawa' });
    // Ten sam człowiek na innym serwerze: ten bot nie ma prawa tego pokazać tutaj.
    addCase(t, ala, { guild_id: '111111111111111111', reason: 'Inny serwer' });
    addBlock(t, ala, 10);
    const messageId = await post(t, 'case', ala, warn);

    const shown = await t.run(t.discord.command(ala.id, 'moje-dane pokaz'));
    expect(shown.isPrivate).toBe(true);
    expect(shown.text).toContain('Tickety: 1, w tym z istniejącym kanałem: 1');
    expect(shown.text).toContain('Sprawy moderacyjne: 1');
    expect(shown.text).toContain('sekretariat, parter');
    expect(shown.text).not.toContain('Praca w obsłudze');

    const data = file(shown);
    expect(data.tickety).toEqual([expect.objectContaining({ numer: ticket.number, kategoria: 'Pomoc z apką', stan: 'zamknięty', ktoZamknal: 'obsługa', powodZamkniecia: 'Naprawione' })]);
    expect(data.dodanieDoCudzychTicketow).toEqual([expect.objectContaining({ numer: foreign.number })]);
    expect(data.sprawy).toEqual([expect.objectContaining({ numer: warn, rodzaj: 'ostrzeżenie', wystawil: 'zespół moderacji', powod: 'Spam na ogólnym', powodUchylenia: 'Pomyłka', znika: new Date(Date.now() + 180 * DAY).toISOString() })]);
    expect(data.blokadaTicketow).toMatchObject({ powod: 'żarty' });
    expect(data.wiadomosciBota).toEqual([expect.objectContaining({ rodzaj: 'wpis o sprawie', numer: warn, link: `https://discord.com/channels/${t.guildId}/${t.channels.caseLog.id}/${messageId}` })]);
    const raw = JSON.stringify(data);
    for (const secret of [mod.id, olek.id, 'Cudza sprawa', 'Inny serwer']) expect(raw).not.toContain(secret);
  });

  it('moderatorowi podaje tylko liczbę jego spraw', async () => {
    const t = await startScene();
    addCase(t, t.users.ala, { reason: 'Cudza sprawa' });
    addCase(t, t.users.olek);
    const shown = await t.run(t.discord.command(t.users.mod.id, 'moje-dane pokaz'));
    expect(shown.text).toContain('Wystawione sprawy: 2');
    expect(file(shown)).toMatchObject({ sprawy: [], pracaWObsludze: { 'Wystawione sprawy': 2 } });
    expect(JSON.stringify(file(shown))).not.toContain(t.users.ala.id);
    expect(JSON.stringify(file(shown))).not.toContain('Cudza sprawa');
  });

  it('ban bez końca nie ma daty zniknięcia, a zdjęty liczy się od końca', async () => {
    const t = await startScene();
    addCase(t, t.users.ala, { type: 'ban' });
    addCase(t, t.users.ala, { type: 'ban', ended_at: Date.now() + DAY });
    const { sprawy } = file(await t.run(t.discord.command(t.users.ala.id, 'moje-dane pokaz')));
    expect(sprawy.map((item) => item.znika)).toEqual([null, new Date(Date.now() + 181 * DAY).toISOString()]);
  });
});

describe('/moje-dane usun', () => {
  it('pokazuje, co zniknie i co zostanie, a potem robi dokładnie to', async () => {
    const t = await startScene();
    const { ala, olek } = t.users;
    const [help, bugs, join] = [addCategory(t, 'Pomoc'), addCategory(t, 'Błędy'), addCategory(t, 'Dołączenie')];
    const done = addTicket(t, help, ala, deleted());
    const open = addTicket(t, bugs, ala, { channel_id: t.channels.general.id });
    const shut = addTicket(t, join, ala, { ...closed(), channel_id: t.channels.panel.id });
    const foreign = addTicket(t, help, olek, deleted());
    const warn = addCase(t, ala);
    const ban = addCase(t, ala, { type: 'ban' });
    addBlock(t, ala, 10);
    const transcript = await post(t, 'transcript', ala, done.number);
    const event = await post(t, 'event', ala);
    const caseEntry = await post(t, 'case', ala, warn);
    const foreignEvent = await post(t, 'event', olek);

    const preview = await t.run(t.discord.command(ala.id, 'moje-dane usun'));
    expect(preview.isPrivate).toBe(true);
    for (const text of ['1 ticket z usuniętym już kanałem', '1 transkrypt ticketu', '1 wpis w dzienniku zdarzeń']) expect(preview.text).toContain(text);
    for (const text of [`Otwarte tickety (1): <#${t.channels.general.id}>`, `Zamknięte tickety (1): <#${t.channels.panel.id}>`, 'Sprawy moderacyjne (1)', 'na przykład ban (1)', 'Blokada ticketów: do']) expect(preview.text).toContain(text);
    expect(postedIds(t)).toHaveLength(4);

    const result = await t.run(t.discord.click(ala.id, preview.last, 'Usuń dane'));
    expect(result.text).toContain('Dane usunięte');
    expect(result.text).toContain('Usunięto: 1 ticket i 2 wiadomości bota.');
    expect(result.text).toContain('Zostaje');
    expect(result.text).not.toContain('[Usuń dane]');
    expect(numbers(t, 'tickets')).toEqual([open.number, shut.number, foreign.number]);
    expect(numbers(t, 'cases')).toEqual([warn, ban]);
    expect(postedIds(t)).toEqual([caseEntry, foreignEvent]);
    expect([transcript, event, caseEntry, foreignEvent].map((id) => isOnDiscord(t, id))).toEqual([false, false, true, true]);
    expect(t.ctx.db.prepare('SELECT count(*) FROM ticket_blocks').pluck().get()).toBe(1);
  });

  it('nie daje przycisku, gdy nie ma czego usunąć', async () => {
    const t = await startScene();
    const preview = await t.run(t.discord.command(t.users.ala.id, 'moje-dane usun'));
    expect(preview.text).toContain('Nie ma teraz czego usuwać');
    expect(preview.text).not.toContain('[Usuń dane]');
  });

  it('mówi wprost, czego nie udało się usunąć, a resztę dokańcza sprzątanie', async () => {
    const t = await startScene();
    const stubborn = await post(t, 'event', t.users.ala);
    const easy = await post(t, 'event', t.users.ala);
    const preview = await t.run(t.discord.command(t.users.ala.id, 'moje-dane usun'));
    t.discord.failNext('DELETE', new RegExp(`/messages/${stubborn}$`), 50_001);
    const result = await t.run(t.discord.click(t.users.ala.id, preview.last, 'Usuń dane'));
    expect(result.text).toContain('Nie wszystko udało się usunąć od razu');
    expect(result.text).toContain('Nie udało się usunąć: 1 wiadomość');
    expect(postedIds(t)).toEqual([stubborn]);
    expect(isOnDiscord(t, easy)).toBe(false);

    await t.job('retencja');
    expect(postedIds(t)).toEqual([]);
    expect(isOnDiscord(t, stubborn)).toBe(false);
  });

  it('wiadomość albo kanał, których już nie ma, liczą się jako usunięte', async () => {
    const t = await startScene();
    const removed = await post(t, 'event', t.users.ala);
    await post(t, 'transcript', t.users.ala);
    const log = t.discord.messagesIn(t.channels.eventLog.id);
    log.splice(log.findIndex((message) => message.id === removed), 1);
    t.discord.deleteChannel(t.channels.transcripts.id);
    const preview = await t.run(t.discord.command(t.users.ala.id, 'moje-dane usun'));
    const result = await t.run(t.discord.click(t.users.ala.id, preview.last, 'Usuń dane'));
    expect(result.text).toContain('Dane usunięte');
    expect(postedIds(t)).toEqual([]);
  });

  it('liczy wszystko od nowa po kliknięciu i nie gubi kanału, którego bot jeszcze nie usunął', async () => {
    const t = await startScene();
    const { ala } = t.users;
    const category = addCategory(t, 'Pomoc');
    addTicket(t, category, ala, deleted());
    const later = addTicket(t, category, ala, closed());
    const halfway = addTicket(t, addCategory(t, 'Błędy'), ala, { ...deleted(), rev: 2 });
    const preview = await t.run(t.discord.command(ala.id, 'moje-dane usun'));
    expect(preview.text).toContain('1 ticket z usuniętym już kanałem');
    expect(preview.text).toContain('1 ticket w trakcie otwierania albo usuwania');
    t.ctx.db.prepare("UPDATE tickets SET status = 'deleted', deleted_at = ?, delete_cause = 'expired' WHERE number = ?").run(Date.now(), later.number);

    const result = await t.run(t.discord.click(ala.id, preview.last, 'Usuń dane'));
    expect(result.text).toContain('Usunięto: 2 tickety');
    expect(numbers(t, 'tickets')).toEqual([halfway.number]);
  });

  it('podwójne kliknięcie niczego nie psuje', async () => {
    const t = await startScene();
    await post(t, 'event', t.users.ala);
    const preview = await t.run(t.discord.command(t.users.ala.id, 'moje-dane usun'));
    const first = t.discord.click(t.users.ala.id, preview.last, 'Usuń dane');
    const second = t.discord.click(t.users.ala.id, preview.last, 'Usuń dane');
    await t.settle();
    expect(first.text).toContain('Dane usunięte');
    expect(second.text).toContain('Dane usunięte');
    expect(t.discord.requests.filter((request) => request.method === 'DELETE')).toHaveLength(1);
  });

  it('przycisk działa tylko dla osoby, która go dostała, także podrobiony', async () => {
    const t = await startScene();
    const { ala, olek } = t.users;
    await post(t, 'event', ala);
    const channel = t.channels.general.id;
    const stolen = await t.run(t.discord.forgeClick(olek.id, `ga1:privacy.erase:${ala.id}:${ala.id}`, channel));
    expect(stolen.text).toContain('tylko dla osoby, która wpisała polecenie');
    const forged = await t.run(t.discord.forgeClick(olek.id, `ga1:privacy.erase:${olek.id}:${ala.id}`, channel));
    expect(forged.text).toContain('„Zarządzanie serwerem”');
    const broken = await t.run(t.discord.forgeClick(olek.id, `ga1:privacy.erase:${olek.id}`, channel));
    expect(broken.isPrivate).toBe(true);
    expect(postedIds(t)).toHaveLength(1);
  });
});

describe('/dane', () => {
  it('działa dla osoby, która wyszła z serwera, i zostawia ślad bez jej danych', async () => {
    const t = await startScene();
    const { ala, admin } = t.users;
    const ticket = addTicket(t, addCategory(t, 'Pomoc'), ala, deleted());
    const transcript = await post(t, 'transcript', ala, ticket.number);
    t.discord.removeMember(ala.id);
    await t.settle();

    const shown = await t.run(t.discord.command(admin.id, 'dane pokaz', { 'osoba-id': ala.id }));
    expect(shown.isPrivate).toBe(true);
    expect(file(shown).tickety).toHaveLength(1);
    const preview = await t.run(t.discord.command(admin.id, 'dane usun', { 'osoba-id': ` ${ala.id} ` }));
    const result = await t.run(t.discord.click(admin.id, preview.last, 'Usuń dane'));
    expect(result.text).toContain('Usunięto: 1 ticket i 1 wiadomość bota.');
    expect(isOnDiscord(t, transcript)).toBe(false);

    const log = t.discord.messagesIn(t.channels.eventLog.id).map(textOf);
    expect(log).toEqual([`<@${admin.id}> ogląda dane jednej osoby przez \`/dane\`.`, `<@${admin.id}> usuwa dane jednej osoby przez \`/dane\`.`]);

    // Administrator nie może wymazać śladu po sobie.
    const own = await t.run(t.discord.command(admin.id, 'moje-dane usun'));
    expect(own.text).toContain('Nie ma teraz czego usuwać');
  });

  it('sprawdza uprawnienie na serwerze i format ID', async () => {
    const t = await startScene();
    const { ala, mod, admin } = t.users;
    const refused = await t.run(t.discord.command(mod.id, 'dane pokaz', { 'osoba-id': ala.id }, { force: true }));
    expect(refused.text).toContain('„Zarządzanie serwerem”');
    expect(refused.last.attachments).toEqual([]);
    for (const wrong of ['Ala', '123', `${ala.id}; DROP`]) {
      const answer = await t.run(t.discord.command(admin.id, 'dane usun', { 'osoba-id': wrong }));
      expect(answer.text).toContain('To nie jest ID osoby');
    }
    expect(t.discord.messagesIn(t.channels.eventLog.id)).toEqual([]);
  });

  it('odbiera prawo do usunięcia komuś, kto w międzyczasie stracił uprawnienie', async () => {
    const t = await startScene();
    const secretary = addSecretary(t);
    await post(t, 'event', t.users.ala);
    const preview = await t.run(t.discord.command(secretary.id, 'dane usun', { 'osoba-id': t.users.ala.id }));
    t.discord.setRoles(secretary.id, []);
    const result = await t.run(t.discord.click(secretary.id, preview.last, 'Usuń dane'));
    expect(result.text).toContain('„Zarządzanie serwerem”');
    expect(postedIds(t)).toHaveLength(1);
  });

  it('nie zdradza poufnych ticketów nikomu poza administratorem i autorem', async () => {
    const t = await startScene();
    const { ala, admin } = t.users;
    const secretary = addSecretary(t);
    const secret = addTicket(t, addCategory(t, 'Skarga', true), ala, { ...deleted(), closed_by: ala.id, close_cause: 'opener' });
    const query = { 'osoba-id': ala.id };

    const outsider = await t.run(t.discord.command(secretary.id, 'dane pokaz', query));
    expect(outsider.text).toContain('Tickety: 0');
    expect(outsider.text).toContain('Poufnych ticketów tu nie liczę');
    expect(file(outsider)).toMatchObject({ tickety: [], pracaWObsludze: {} });
    expect(file(await t.run(t.discord.command(admin.id, 'dane pokaz', query))).tickety).toHaveLength(1);
    expect(file(await t.run(t.discord.command(ala.id, 'moje-dane pokaz'))).tickety).toEqual([expect.objectContaining({ numer: secret.number, kategoria: 'Skarga' })]);

    // Usuwa też poufne, ale nie podaje ich liczby. Dla osoby bez takiego ticketu odpowiedź wygląda tak samo.
    const answers: string[] = [];
    for (const person of [ala, t.users.olek]) {
      const preview = await t.run(t.discord.command(secretary.id, 'dane usun', { 'osoba-id': person.id }));
      const before = preview.text.replaceAll(person.id, 'ID');
      const result = await t.run(t.discord.click(secretary.id, preview.last, 'Usuń dane'));
      answers.push(`${before}\n${result.text}`);
    }
    expect(answers[0]).toBe(answers[1]);
    expect(numbers(t, 'tickets')).toEqual([]);
  });

  it('działa bez dziennika zdarzeń i mówi, że śladu nie ma', async () => {
    const t = await startScene();
    const query = { 'osoba-id': t.users.ala.id };
    t.discord.failNext('POST', new RegExp(`/channels/${t.channels.eventLog.id}/messages$`), 50_035, { status: 400 });
    const broken = await t.run(t.discord.command(t.users.admin.id, 'dane pokaz', query));
    expect(broken.text).toContain('Wpis o tym nie trafił do dziennika zdarzeń');
    expect(broken.last.attachments).toHaveLength(1);
    t.ctx.settings.update(t.guildId, Bindings, { eventLogChannelId: null });
    const unset = await t.run(t.discord.command(t.users.admin.id, 'dane pokaz', query));
    expect(unset.text).toContain('Nie ustawiono kanału dziennika');
  });
});

describe('zadanie retencja', () => {
  it('usuwa zakończone tickety po terminie razem z transkryptem, a resztę zostawia', async () => {
    const t = await startScene();
    const { ala, olek } = t.users;
    const category = addCategory(t, 'Pomoc');
    const old = addTicket(t, category, ala, deleted());
    const halfway = addTicket(t, category, ala, { ...deleted(), rev: 2 });
    const open = addTicket(t, category, ala);
    t.advance(20 * DAY);
    const recent = addTicket(t, category, olek, deleted());
    // Transkrypt nowszy niż ticket: bez cofnięcia terminu przeżyłby go o 20 dni.
    const transcript = await post(t, 'transcript', ala, old.number);
    const recentTranscript = await post(t, 'transcript', olek, recent.number);
    t.advance(10 * DAY);
    await t.job('retencja');
    expect(numbers(t, 'tickets')).toEqual([halfway.number, open.number, recent.number]);
    expect(postedIds(t)).toEqual([recentTranscript]);
    expect(isOnDiscord(t, transcript)).toBe(false);
  });

  it('usuwa sprawy z wpisami, ale nie trwający ban ani akcję w toku', async () => {
    const t = await startScene();
    const { ala, olek, mod } = t.users;
    const warn = addCase(t, ala);
    const failedBan = addCase(t, ala, { type: 'ban', state: 'failed' });
    const ban = addCase(t, ala, { type: 'ban' });
    t.discord.guild.bans.set(ala.id, { user: ala, reason: null });
    const pending = addCase(t, olek, { type: 'kick', state: 'pending' });
    const entry = await post(t, 'case', ala, warn);
    t.advance(100 * DAY);
    const lifted = addCase(t, mod, { type: 'ban', created_at: Date.now() - 100 * DAY, ended_at: Date.now() });
    t.advance(80 * DAY);
    await t.job('retencja');
    expect(numbers(t, 'cases')).toEqual([ban, pending, lifted]);
    expect(numbers(t, 'cases')).not.toContain(failedBan);
    expect(isOnDiscord(t, entry)).toBe(false);

    t.advance(100 * DAY);
    t.ctx.db.prepare('UPDATE cases SET ended_at = ? WHERE number = ?').run(Date.now(), ban);
    await t.job('retencja');
    expect(numbers(t, 'cases')).toEqual([ban, pending]);
    t.advance(180 * DAY);
    await t.job('retencja');
    expect(numbers(t, 'cases')).toEqual([pending]);
  });

  it('zauważa bana zdjętego, gdy bot był wyłączony, ale nie zgaduje podczas błędu', async () => {
    const t = await startScene();
    const { ala } = t.users;
    const ban = addCase(t, ala, { type: 'ban' });
    const endedAt = () => t.ctx.db.prepare('SELECT ended_at FROM cases WHERE number = ?').pluck().get(ban);
    t.advance(180 * DAY);
    t.discord.failNext('GET', new RegExp(`/bans/${ala.id}$`), 50_013);
    await t.job('retencja');
    expect(endedAt()).toBeNull();
    await t.job('retencja');
    expect(endedAt()).toBe(Date.now());
    t.advance(180 * DAY);
    await t.job('retencja');
    expect(numbers(t, 'cases')).toEqual([]);
  });

  it('po zmianie terminów ani wiersz, ani wiadomość nie zostaje sierotą', async () => {
    const t = await startScene();
    const { ala } = t.users;
    const warn = addCase(t, ala);
    const entry = await post(t, 'case', ala, warn);
    const event = await post(t, 'event', ala);
    t.advance(35 * DAY - HOUR);
    const late = await post(t, 'event', ala);
    t.advance(HOUR);
    t.ctx.settings.update(t.guildId, Retention, { caseDays: 30, eventDays: 7 });
    await t.job('retencja');
    expect(numbers(t, 'cases')).toEqual([]);
    expect([entry, event, late].map((id) => isOnDiscord(t, id))).toEqual([false, false, true]);

    const longer = addCase(t, ala);
    const shortLived = await post(t, 'case', ala, longer);
    t.ctx.settings.update(t.guildId, Retention, { caseDays: 90 });
    t.advance(30 * DAY);
    await t.job('retencja');
    expect(isOnDiscord(t, shortLived)).toBe(false);
    expect(numbers(t, 'cases')).toEqual([longer]);
    t.advance(60 * DAY);
    await t.job('retencja');
    expect(numbers(t, 'cases')).toEqual([]);
  });

  it('usuwa po 100 wiadomości, a zepsuty kanał nie zatrzymuje reszty', async () => {
    const t = await startScene();
    for (let index = 0; index < 100; index++) {
      insert(t, 'posted_messages', { message_id: `8000000000000${1_000 + index}`, guild_id: t.guildId, channel_id: t.channels.transcripts.id, kind: 'transcript', created_at: Date.now() - DAY, delete_after: Date.now() - DAY });
    }
    const event = await post(t, 'event', t.users.ala);
    t.advance(31 * DAY);
    t.discord.failNext('DELETE', new RegExp(`/channels/${t.channels.transcripts.id}/`), 50_001, { times: 100 });
    // discord.js liczy 50 żądań na sekundę według zegara, który w testach stoi. Tu musi iść.
    const clock = setInterval(() => t.advance(100), 1);
    try {
      await t.job('retencja');
      expect(postedIds(t)).toHaveLength(101);
      expect(isOnDiscord(t, event)).toBe(true);
      await t.job('retencja');
      expect(isOnDiscord(t, event)).toBe(false);
      expect(postedIds(t)).toHaveLength(1);
    } finally {
      clearInterval(clock);
    }
  });

  it('po pięciu porażkach ostrzega raz dziennie i nie pisze, o kogo chodzi', async () => {
    const t = await startScene();
    await post(t, 'event', t.users.ala);
    t.advance(31 * DAY);
    t.discord.failNext('DELETE', /\/messages\//, 50_001, { times: 100 });
    const warnings = () => t.logs.filter((line) => line.includes('Nie mogę usunąć starych wiadomości')).length;
    for (let run = 0; run < 4; run++) await t.job('retencja');
    expect(warnings()).toBe(0);
    for (let run = 0; run < 3; run++) await t.job('retencja');
    expect(warnings()).toBe(1);
    t.advance(DAY);
    await t.job('retencja');
    expect(warnings()).toBe(2);
    expect(t.logs.join('')).toContain(t.channels.eventLog.id);
    expect(t.logs.join('')).not.toContain(t.users.ala.id);
    expect(postedIds(t)).toHaveLength(1);
  });

  it('usuwa wygasłe blokady ticketów i blokady kanałów, których już nie ma', async () => {
    const t = await startScene();
    addBlock(t, t.users.ala, 1);
    addBlock(t, t.users.olek, 5);
    const lock = (channelId: string) => insert(t, 'channel_locks', { channel_id: channelId, guild_id: t.guildId, locked_by: t.users.mod.id, locked_at: Date.now(), snapshot: '[]' });
    const unseen = '900000000000000002';
    lock(t.channels.general.id);
    lock('900000000000000001');
    lock(unseen);
    t.discord.failNext('GET', new RegExp(`/channels/${unseen}$`), 50_001);
    t.advance(2 * DAY);
    await t.job('retencja');
    expect(t.ctx.db.prepare('SELECT user_id FROM ticket_blocks').pluck().all()).toEqual([t.users.olek.id]);
    // Brak dostępu to nie dowód, że kanału nie ma.
    expect(t.ctx.db.prepare('SELECT channel_id FROM channel_locks ORDER BY channel_id').pluck().all()).toEqual([t.channels.general.id, unseen].sort());
  });

  it('nadrabia zaległości od razu po starcie i nie zostawia treści w plikach bazy', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'gorkaadmin-'));
    try {
      const databasePath = join(folder, 'test.db');
      const t = await startScene({ databasePath });
      addCase(t, t.users.ala, { reason: 'KANAREK' });
      t.advance(181 * DAY);
      const next = await t.restart();
      expect(next.ctx.db.prepare('SELECT count(*) FROM cases').pluck().get()).toBe(0);
      for (const suffix of ['', '-wal']) expect(readFileSync(databasePath + suffix).includes('KANAREK')).toBe(false);
      await next.bot.stop();
    } finally {
      rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});

describe('bot usunięty z serwera', () => {
  const rows = (t: Pick<Scene, 'ctx' | 'guildId'>) =>
    ['guild_settings', 'guild_counters', 'posted_messages', 'ticket_categories', 'tickets', 'ticket_members', 'ticket_blocks', 'cases', 'channel_locks', 'role_panels', 'role_panel_items'].filter(
      (table) => (t.ctx.db.prepare(`SELECT count(*) FROM ${table}`).pluck().get() as number) > 0,
    );
  const meta = (t: Pick<Scene, 'ctx'>) => t.ctx.db.prepare('SELECT key FROM meta').pluck().all() as string[];

  async function fill(t: Scene): Promise<void> {
    const ticket = addTicket(t, addCategory(t, 'Pomoc'), t.users.ala);
    insert(t, 'ticket_members', { ticket_id: ticket.id, user_id: t.users.olek.id, added_by: t.users.mod.id, added_at: Date.now() });
    insert(t, 'guild_counters', { guild_id: t.guildId, name: 'ticket', value: 1 });
    insert(t, 'channel_locks', { channel_id: t.channels.general.id, guild_id: t.guildId, locked_by: t.users.mod.id, locked_at: Date.now(), snapshot: '[]' });
    const panel = insert(t, 'role_panels', { guild_id: t.guildId, name: 'Gry' });
    insert(t, 'role_panel_items', { panel_id: panel, role_id: t.roles.tickets.id, label: 'x', position: 1 });
    addCase(t, t.users.ala, { type: 'ban' });
    addBlock(t, t.users.ala, 300);
    await post(t, 'case', t.users.ala);
  }

  it('po 7 dniach usuwa wszystkie dane tego serwera, ale nie innego', async () => {
    const t = await startScene();
    await fill(t);
    t.discord.kickBot();
    await t.settle();
    addCase(t, t.users.ala, { guild_id: '111111111111111111' });
    t.advance(7 * DAY - HOUR);
    await t.job('retencja');
    expect(rows(t)).toHaveLength(11);
    // Bez dostępu do serwera nie próbujemy nic na nim usuwać.
    expect(t.discord.requests.filter((request) => request.method === 'DELETE')).toEqual([]);
    t.advance(HOUR);
    await t.job('retencja');
    expect(rows(t)).toEqual(['cases']);
    expect(meta(t)).toEqual(['left:111111111111111111']);
  });

  it('powrót bota przerywa odliczanie', async () => {
    const t = await startScene();
    await fill(t);
    t.discord.kickBot();
    await t.settle();
    expect(meta(t)).toContain(`left:${t.guildId}`);
    t.advance(6 * DAY);
    t.discord.inviteBot();
    await t.settle();
    t.advance(2 * DAY);
    await t.job('retencja');
    expect(meta(t)).not.toContain(`left:${t.guildId}`);
    expect(rows(t)).toHaveLength(11);
  });

  it('awaria Discorda nie zaczyna odliczania ani nie nabija błędów', async () => {
    const t = await startScene();
    await fill(t);
    const event = await post(t, 'event', t.users.ala);
    t.discord.startOutage();
    await t.settle();
    t.advance(31 * DAY);
    await t.job('retencja');
    expect(meta(t)).not.toContain(`left:${t.guildId}`);
    expect(isOnDiscord(t, event)).toBe(true);
    expect(t.ctx.db.prepare('SELECT max(failures) FROM posted_messages').pluck().get()).toBe(0);
    t.discord.endOutage();
    await t.settle();
    await t.job('retencja');
    expect(isOnDiscord(t, event)).toBe(false);
  });

  it('zauważa wyrzucenie, które stało się, gdy bot był wyłączony', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'gorkaadmin-'));
    try {
      const t = await startScene({ databasePath: join(folder, 'test.db') });
      await fill(t);
      t.discord.guild.members.delete(t.discord.bot.id);
      const next = await t.restart();
      expect(meta(next)).toContain(`left:${t.guildId}`);
      expect(rows(next)).toHaveLength(11);
      next.advance(7 * DAY);
      await next.job('retencja');
      expect(rows(next)).toEqual([]);
      await next.bot.stop();
    } finally {
      rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
