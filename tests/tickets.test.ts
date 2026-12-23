import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChannelType, PermissionFlagsBits as P, StringSelectMenuBuilder } from 'discord.js';
import { afterAll, describe, expect, it } from 'vitest';
import { customId } from '../src/core/custom-id.js';
import { DAY, HOUR, MINUTE } from '../src/core/time.js';
import { card, row } from '../src/core/ui.js';
import { archiveCategory, createCategory, updateCategory, type Category, type NewCategory } from '../src/features/tickets/categories.js';
import { Bindings, Tickets } from '../src/settings/sections.js';
import { buttonsOf, textOf, type FakeMessage, type FakeUser, type Outcome } from './support/fake-discord.js';
import type { TestBot } from './support/harness.js';
import { startScene, type Scene } from './support/scene.js';

const QUESTION = 'Co się stało?';

interface Row {
  id: number;
  number: number;
  status: string;
  channel_id: string | null;
  claimed_by: string | null;
  draft: string | null;
  rev: number;
  applied_rev: number;
  waiting_on: string;
  warned_at: number | null;
  transcript: string;
  close_cause: string | null;
  close_reason: string | null;
  delete_cause: string | null;
  last_message_id: string | null;
}

interface TicketScene extends Scene {
  help: Category;
  complaint: Category;
  panel: FakeMessage;
}

async function setUp(options: { databasePath?: string } = {}): Promise<TicketScene> {
  const t = await startScene(options);
  const base: NewCategory = { guildId: t.guildId, key: 'pomoc', label: 'Pomoc techniczna', description: null, emoji: null, roleId: null, confidential: false, questions: [] };
  const help = createCategory(t.ctx.db, { ...base, questions: [{ label: QUESTION, required: true }, { label: 'Link', required: false }] });
  const complaint = createCategory(t.ctx.db, { ...base, key: 'skarga', label: 'Skarga', roleId: t.roles.trusted.id, confidential: true });
  // Prawdziwy panel ma własne testy. Tu liczy się tylko umowa: lista `ticket.open` z ID kategorii.
  const channel = await t.ctx.client.channels.fetch(t.channels.panel.id);
  if (!channel?.isSendable()) throw new Error('Nie ma kanału na panel');
  const list = new StringSelectMenuBuilder().setCustomId(customId('ticket.open')).addOptions([help, complaint].map(({ id, label }) => ({ label, value: String(id) })));
  await channel.send(card({ body: 'Panel', rows: [row(list)] }));
  await t.settle();
  return { ...t, help, complaint, panel: first(t, t.channels.panel.id) };
}

const ticket = (t: TestBot, number = 1) => t.ctx.db.prepare('SELECT * FROM tickets WHERE number = ?').get(number) as Row;
const channelOf = (t: TestBot, number = 1) => ticket(t, number).channel_id ?? '';
const ticketChannels = (t: TestBot) => [...t.discord.guild.channels.values()].filter((channel) => channel.name?.startsWith('ticket-'));
const transcripts = (t: Scene) => t.discord.messagesIn(t.channels.transcripts.id);

function first(t: TestBot, channelId: string): FakeMessage {
  const message = t.discord.messagesIn(channelId)[0];
  if (!message) throw new Error('Kanał jest pusty');
  return message;
}

const control = (t: TestBot, number = 1) => first(t, channelOf(t, number));
const chat = (t: TestBot, number = 1) => t.discord.messagesIn(channelOf(t, number)).map(textOf).join('\n');
const click = (t: TestBot, user: FakeUser, button: string, number = 1) => t.run(t.discord.click(user.id, control(t, number), button));
const canSee = (t: TestBot, user: FakeUser, number = 1) => t.discord.can(user.id, P.ViewChannel, channelOf(t, number));
const canWrite = (t: TestBot, user: FakeUser, number = 1) => t.discord.can(user.id, P.ViewChannel | P.SendMessages, channelOf(t, number));

const choose = (t: TicketScene, user: FakeUser, category = t.help) => t.run(t.discord.select(user.id, t.panel, [String(category.id)]));

function submit(t: TicketScene, user: FakeUser, form: Outcome, answers: Record<string, string>): Outcome {
  if (!form.modal) throw new Error(`Bot nie pokazał formularza: ${form.text}`);
  return t.discord.submit(user.id, form.modal, answers, t.panel.channel_id);
}

async function open(t: TicketScene, user: FakeUser, category = t.help, answer = 'Nie działa mi drukarka'): Promise<Outcome> {
  const form = await choose(t, user, category);
  return t.run(submit(t, user, form, { [category === t.help ? QUESTION : 'O co chodzi?']: answer }));
}

async function close(t: TestBot, user: FakeUser, reason = '', number = 1): Promise<Outcome> {
  const form = await click(t, user, 'Zamknij', number);
  if (!form.modal) throw new Error(`Bot nie pokazał formularza: ${form.text}`);
  return t.run(t.discord.submit(user.id, form.modal, { 'Powód (możesz zostawić pusty)': reason }, channelOf(t, number)));
}

/** Klika „Usuń” i potwierdza. Oddaje wiadomość, w której bot pokazuje wynik. */
async function remove(t: TestBot, user: FakeUser, number = 1): Promise<Outcome> {
  const question = await click(t, user, 'Usuń', number);
  return t.run(t.discord.click(user.id, question.last, 'Usuń na zawsze'));
}

const folders: string[] = [];
function databasePath(): string {
  const folder = mkdtempSync(join(tmpdir(), 'gorkaadmin-'));
  folders.push(folder);
  return join(folder, 'test.db');
}
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
});

/** Wiadomość, o której bot nie dostał zdarzenia, bo był wyłączony. */
function sayUnnoticed(t: TestBot, user: FakeUser, channelId: string, content: string): void {
  t.discord.messagesIn(channelId).push({ ...first(t, channelId), id: t.discord.id(), author: user, content, components: [], flags: 0 });
}

describe('otwieranie', () => {
  it('przechodzi całą drogę od panelu do usunięcia z zapisem rozmowy', async () => {
    const t = await setUp();
    const { ala, olek, obsluga, mod, admin } = t.users;

    const form = await choose(t, ala);
    const intro = form.modal?.components[0]?.content ?? '';
    for (const part of ['Obsługa ticketów', 'administratorzy serwera', 'sekretariat, parter', 'haseł', '112', '116 111', '30 dni']) expect(intro).toContain(part);
    const opened = await t.run(submit(t, ala, form, { [QUESTION]: 'Nie działa [drukarka](https://zly.example) @everyone' }));
    expect(opened.isPrivate).toBe(true);
    expect(opened.text).toContain(`<#${channelOf(t)}>`);

    const channel = t.discord.channelByName('ticket-0001');
    expect(channel.parent_id).toBe(t.channels.ticketParent.id);
    expect(`${channel.name} ${channel.topic}`).not.toMatch(/ala|pomoc/i);
    expect([ala, olek, obsluga, mod, admin].map((user) => canSee(t, user))).toEqual([true, false, true, false, true]);
    expect(t.discord.can(ala.id, P.CreatePublicThreads, channel.id)).toBe(false);

    const messages = t.discord.messagesIn(channel.id);
    expect(messages).toHaveLength(2);
    expect(messages[0]?.allowed_mentions).toEqual({ parse: [], users: [ala.id], roles: [t.roles.tickets.id] });
    expect(messages[1]?.allowed_mentions).toEqual({ parse: [] });
    expect(chat(t)).toContain('\\[drukarka\\]\\(https\\://zly.example\\) \\@everyone');
    expect(chat(t)).not.toContain('**Link**');
    expect(ticket(t)).toMatchObject({ status: 'open', draft: null, waiting_on: 'staff' });

    expect((await click(t, obsluga, 'Przejmij')).text).toContain('Prowadzisz ten ticket');
    expect(textOf(control(t))).toContain(`prowadzi <@${obsluga.id}>`);
    expect(chat(t)).toContain(`Ticket prowadzi teraz <@${obsluga.id}>`);

    t.discord.say(ala.id, channel.id, 'Już działa, dziękuję');
    await close(t, obsluga, 'Załatwione');
    expect(ticket(t)).toMatchObject({ status: 'closed', close_cause: 'staff', close_reason: 'Załatwione' });
    expect([canSee(t, ala), canWrite(t, ala), canWrite(t, obsluga)]).toEqual([true, false, true]);
    expect(textOf(control(t))).toContain('Załatwione');
    expect(chat(t)).toContain(`Ticket zamknięty przez <@${obsluga.id}>`);
    const dm = t.discord.dmsTo(ala.id).map(textOf).join();
    expect(dm).toContain('Załatwione');
    expect(dm).toContain(`https://discord.com/channels/${t.guildId}/${channel.id}`);

    await click(t, obsluga, 'Otwórz ponownie');
    expect(ticket(t)).toMatchObject({ status: 'open', close_reason: null });
    expect(canWrite(t, ala)).toBe(true);
    expect(chat(t)).toContain('Ticket otwarty ponownie');

    await close(t, ala);
    expect(ticket(t).close_cause).toBe('opener');
    const question = await click(t, obsluga, 'Usuń');
    expect(question.isPrivate).toBe(true);
    expect(t.discord.guild.channels.has(channel.id)).toBe(true);
    await t.run(t.discord.click(obsluga.id, question.last, 'Usuń na zawsze'));

    expect(t.discord.guild.channels.has(channel.id)).toBe(false);
    expect(ticket(t)).toMatchObject({ status: 'deleted', transcript: 'posted', delete_cause: 'staff' });
    const text = transcripts(t)[0]?.attachments[0]?.text ?? '';
    for (const part of ['Ticket 0001', 'Kategoria: Pomoc techniczna', 'Otwarty: 2027-01-11 10:00', 'Usunięcie: Ola (ola)', '] Ala (ala): Już działa, dziękuję', '| Nie działa [drukarka](https://zly.example) @everyone', 'Ticket prowadzi teraz @Ola.']) {
      expect(text).toContain(part);
    }
    expect(text).not.toContain('Kto widzi ten kanał');
    expect(t.ctx.db.prepare('SELECT kind, subject_user_id, ref_number FROM posted_messages').all()).toEqual([{ kind: 'transcript', subject_user_id: ala.id, ref_number: 1 }]);
    expect(t.discord.requests.filter(({ method, body }) => method === 'PATCH' && (body as { name?: string }).name)).toEqual([]);
  });

  it('po podwójnym wysłaniu formularza powstaje jeden ticket', async () => {
    const t = await setUp();
    const [one, two] = [await choose(t, t.users.ala), await choose(t, t.users.ala)];
    const results = [submit(t, t.users.ala, one, { [QUESTION]: 'raz' }), submit(t, t.users.ala, two, { [QUESTION]: 'dwa' })];
    await t.settle();
    expect(ticketChannels(t)).toHaveLength(1);
    expect(results.map(({ text }) => /jest gotowy/.test(text)).sort()).toEqual([false, true]);
    expect(results.map(({ text }) => text).join()).toContain('właśnie się otwiera');
  });

  it('sprawdza wszystko już przy wyborze kategorii i pokazuje drogę wyjścia', async () => {
    const t = await setUp();
    const { ala } = t.users;
    await open(t, ala);
    const again = await choose(t, ala);
    expect(again.modal).toBeUndefined();
    expect(again.text).toContain(`Masz już otwarty ticket w tej kategorii: <#${channelOf(t)}>`);

    expect((await choose(t, ala, t.complaint)).text).toContain('odczekać');
    t.advance(MINUTE + 1);
    t.ctx.settings.update(t.guildId, Tickets, { maxPerUser: 1 });
    const full = await choose(t, ala, t.complaint);
    expect(full.text).toContain('maksymalną liczbę');
    expect(full.text).toContain(`<#${channelOf(t)}>`);

    archiveCategory(t.ctx.db, t.guildId, t.help.id);
    expect((await choose(t, t.users.olek)).text).toContain('Tej kategorii już nie ma');
    t.discord.deleteRole(t.roles.trusted.id);
    await t.settle();
    const nobody = await choose(t, t.users.olek, t.complaint);
    expect(nobody.text).toContain('Nikt teraz nie obsługuje');
    expect(nobody.text).toContain('sekretariat, parter');
    expect(ticketChannels(t)).toHaveLength(1);
  });

  it('sprawdza drugi raz po wysłaniu formularza', async () => {
    const t = await setUp();
    const form = await choose(t, t.users.ala);
    archiveCategory(t.ctx.db, t.guildId, t.help.id);
    const result = await t.run(submit(t, t.users.ala, form, { [QUESTION]: 'x' }));
    expect(result.text).toContain('Tej kategorii już nie ma');
    expect(ticket(t)).toBeUndefined();
  });

  it('podrobiona kategoria nic nie otworzy', async () => {
    const t = await setUp();
    const foreign = createCategory(t.ctx.db, { ...t.help, guildId: '999', key: 'obca' });
    const form = await choose(t, t.users.ala);
    for (const id of [foreign.id, 12_345, 'abc']) {
      if (form.modal) form.modal.custom_id = customId('ticket.form', id);
      expect((await t.run(submit(t, t.users.ala, form, { [QUESTION]: 'x' }))).text).toContain('Tej kategorii już nie ma');
    }
    expect(ticket(t)).toBeUndefined();
    expect(ticketChannels(t)).toHaveLength(0);
  });

  it('gdy pytania zmienią się przy otwartym formularzu, odpowiedzi i tak dochodzą', async () => {
    const t = await setUp();
    const form = await choose(t, t.users.ala);
    updateCategory(t.ctx.db, t.guildId, t.help.id, { questions: [{ label: 'Temat', required: true }] });
    await t.run(submit(t, t.users.ala, form, { [QUESTION]: 'pierwsza', Link: 'druga' }));
    expect(chat(t)).toContain('**Temat**\npierwsza\n\n**Pytanie 2**\ndruga');
  });

  it('blokada zatrzymuje zwykły ticket, ale nie poufną skargę', async () => {
    const t = await setUp();
    const { ala, obsluga } = t.users;
    t.ctx.db
      .prepare('INSERT INTO ticket_blocks (guild_id, user_id, blocked_by, reason, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(t.guildId, ala.id, obsluga.id, 'spam w ticketach', Date.now(), Date.now() + DAY);
    const blocked = await choose(t, ala);
    expect(blocked.modal).toBeUndefined();
    expect(blocked.text).toContain('spam w ticketach');
    expect((await open(t, ala, t.complaint)).text).toContain('jest gotowy');
  });

  it('długie odpowiedzi dochodzą w całości', async () => {
    const t = await setUp();
    const labels = ['Pierwsze', 'Drugie', 'Trzecie', 'Czwarte'];
    const category = createCategory(t.ctx.db, { ...t.help, key: 'dlugie', questions: labels.map((label) => ({ label, required: true })) });
    // Panel w tym teście zna tylko dwie kategorie, więc formularz przychodzi prosto po ID.
    const form = await t.run(t.discord.select(t.users.ala.id, { ...t.panel, components: JSON.parse(JSON.stringify(t.panel.components).replaceAll(`"value":"${t.help.id}"`, `"value":"${category.id}"`)) as FakeMessage['components'] }, [String(category.id)]));
    const answers = Object.fromEntries(labels.map((label) => [label, `${label}:${'*'.repeat(980)}koniec`]));
    await t.run(submit(t, t.users.ala, form, answers));
    expect(ticket(t).status).toBe('open');
    expect(chat(t).match(/koniec/g)).toHaveLength(4);
  });
});

describe('gdy Discord odmawia', () => {
  it.each([
    [30_013, 'maksymalną liczbę kanałów'],
    [50_013, 'nie ma do tego uprawnień'],
  ])('błąd %i zwalnia miejsce i mówi wprost, co się stało', async (code, text) => {
    const t = await setUp();
    t.discord.failNext('POST', /\/guilds\/\d+\/channels$/, code);
    const failed = await open(t, t.users.ala);
    expect(failed.text).toContain('Nie udało się otworzyć ticketu');
    expect(failed.text).toContain(text);
    expect(ticket(t)).toMatchObject({ status: 'deleted', delete_cause: 'open_failed', draft: null });
    expect((await open(t, t.users.ala)).text).toContain('jest gotowy');
  });

  it('pełna kategoria kanałów zatrzymuje ticket przed formularzem i po nim', async () => {
    const t = await setUp();
    const form = await choose(t, t.users.ala);
    for (let i = 0; i < 50; i++) t.discord.addChannel(`stary-${i}`, { parentId: t.channels.ticketParent.id });
    const late = await t.run(submit(t, t.users.ala, form, { [QUESTION]: 'x' }));
    expect(late.text).toContain('nowy się nie zmieści');
    expect((await choose(t, t.users.olek)).text).toContain('nowy się nie zmieści');
    expect(ticketChannels(t)).toHaveLength(0);
  });

  it('awaria Discorda nie gubi ticketu: dokańcza go zadanie cykliczne', async () => {
    const t = await setUp();
    t.discord.failNext('POST', /\/guilds\/\d+\/channels$/, 0, { status: 500, times: 4 });
    expect((await open(t, t.users.ala)).text).toContain('dokończy sam');
    expect(ticket(t).status).toBe('opening');
    await t.job('tickets.sync');
    expect(ticket(t).status).toBe('opening');
    t.advance(MINUTE + 1);
    await t.job('tickets.sync');
    expect(ticket(t)).toMatchObject({ status: 'open', draft: null });
    expect(chat(t)).toContain('Nie działa mi drukarka');
    expect(ticketChannels(t)).toHaveLength(1);
  });

  it('gdy ponowna próba też się nie uda, autor dowiaduje się z DM-a', async () => {
    const t = await setUp();
    t.discord.failNext('POST', /\/guilds\/\d+\/channels$/, 0, { status: 500, times: 4 });
    await open(t, t.users.ala);
    t.discord.failNext('POST', /\/guilds\/\d+\/channels$/, 30_013);
    t.advance(MINUTE + 1);
    await t.job('tickets.sync');
    expect(ticket(t).delete_cause).toBe('open_failed');
    expect(t.discord.dmsTo(t.users.ala.id).map(textOf).join()).toContain('Ticket 0001 nie powstał');
  });
});

describe('restart w złym momencie', () => {
  it('po padzie tuż po utworzeniu kanału używa tego samego kanału i wysyła tylko to, czego brakuje', async () => {
    const t = await setUp({ databasePath: databasePath() });
    t.discord.failNext('POST', /\/channels\/\d+\/messages$/, 50_013);
    await open(t, t.users.ala, t.help, 'KANAREK');
    const channel = t.discord.channelByName('ticket-0001');
    // Tak wygląda baza, gdy proces padł, zanim zapisał ID kanału, ale zdążył wysłać pierwszą wiadomość.
    t.ctx.db.exec('UPDATE tickets SET channel_id = NULL');
    const live = await t.ctx.client.channels.fetch(channel.id);
    if (live?.isSendable()) await live.send(card({ body: 'pierwsza wiadomość' }));
    channel.permission_overwrites?.push({ id: t.roles.moderator.id, type: 0, allow: P.ViewChannel.toString(), deny: '0' });

    const after = await t.restart();
    expect(ticketChannels(after)).toHaveLength(1);
    expect(ticket(after)).toMatchObject({ status: 'open', channel_id: channel.id, draft: null });
    expect(after.discord.messagesIn(channel.id)).toHaveLength(2);
    expect(chat(after)).toContain('KANAREK');
    expect(canSee(after, t.users.mod)).toBe(false);
  });

  it('po starcie dokańcza zmiany, których Discord nie przyjął, bez czekania na termin', async () => {
    const t = await setUp({ databasePath: databasePath() });
    await open(t, t.users.ala);
    t.discord.failNext('PATCH', /\/channels\/\d+$/, 50_013);
    expect((await close(t, t.users.obsluga)).text).toContain('Bot spróbuje ponownie');
    expect(ticket(t)).toMatchObject({ status: 'closed' });
    expect(ticket(t).applied_rev).toBeLessThan(ticket(t).rev);
    expect(canWrite(t, t.users.ala)).toBe(true);

    const after = await t.restart();
    expect(ticket(after).applied_rev).toBe(ticket(after).rev);
    expect(canWrite(after, t.users.ala)).toBe(false);
    expect(buttonsOf(control(after)).map(({ label }) => label)).toEqual(['Otwórz ponownie', 'Usuń']);
  });

  it('kanał usunięty, gdy bot nie działał, znika z bazy dopiero po odpowiedzi Discorda', async () => {
    const t = await setUp({ databasePath: databasePath() });
    await open(t, t.users.ala);
    await open(t, t.users.olek);
    t.discord.guild.channels.delete(channelOf(t));
    t.discord.failNext('GET', /\/channels\/\d+$/, 50_001);
    const blind = await t.restart();
    expect([ticket(blind).status, ticket(blind, 2).status]).toEqual(['open', 'open']);
    const after = await blind.restart();
    expect(ticket(after)).toMatchObject({ status: 'deleted', delete_cause: 'channel_gone' });
    expect(ticket(after, 2).status).toBe('open');
  });

  it('podczas awarii serwera nic nie jest uznawane za usunięte', async () => {
    const t = await setUp();
    await open(t, t.users.ala);
    t.discord.say(t.users.obsluga.id, channelOf(t), 'Spróbuj teraz');
    await t.settle();
    t.advance(30 * DAY);
    t.discord.startOutage();
    await t.settle();
    await t.job('tickets.sweep');
    await t.job('tickets.sync');
    expect(ticket(t)).toMatchObject({ status: 'open', warned_at: null });
    t.discord.endOutage();
    await t.settle();
    await t.job('tickets.sweep');
    expect(ticket(t).warned_at).not.toBeNull();
  });

  it('kanał, którego nie udało się usunąć, znika przy następnej próbie', async () => {
    const t = await setUp();
    await open(t, t.users.ala);
    await close(t, t.users.obsluga);
    t.discord.failNext('DELETE', /\/channels\/\d+$/, 50_013);
    expect((await remove(t, t.users.obsluga)).text).toContain('Bot spróbuje ponownie');
    expect(ticket(t).status).toBe('deleted');
    expect(ticketChannels(t)).toHaveLength(1);
    t.advance(MINUTE + 1);
    await t.job('tickets.sync');
    expect(ticketChannels(t)).toHaveLength(0);
    expect(transcripts(t)).toHaveLength(1);
  });
});

describe('przyciski', () => {
  it('z dwóch osób naraz ticket przejmuje jedna, a druga dowiaduje się kto', async () => {
    const t = await setUp();
    const second = t.discord.addMember('Kasia', [t.roles.tickets]);
    await open(t, t.users.ala);
    const message = control(t);
    const results = [t.discord.click(t.users.obsluga.id, message, 'Przejmij'), t.discord.click(second.id, message, 'Przejmij')];
    await t.settle();
    const winner = ticket(t).claimed_by;
    expect([t.users.obsluga.id, second.id]).toContain(winner);
    const texts = results.map(({ text }) => text);
    expect(texts.filter((text) => text.includes('Prowadzisz ten ticket'))).toHaveLength(1);
    expect(texts.filter((text) => text.includes(`prowadzi go <@${winner}>`))).toHaveLength(1);
    expect(chat(t).match(/Ticket prowadzi teraz/g)).toHaveLength(1);
  });

  it('oddać ticket może osoba, która go prowadzi, albo administrator', async () => {
    const t = await setUp();
    const second = t.discord.addMember('Kasia', [t.roles.tickets]);
    await open(t, t.users.ala);
    await click(t, t.users.obsluga, 'Przejmij');
    expect((await click(t, second, 'Oddaj')).text).toContain('albo administrator');
    expect(ticket(t).claimed_by).toBe(t.users.obsluga.id);
    await click(t, t.users.admin, 'Oddaj');
    expect(ticket(t).claimed_by).toBeNull();
    expect(buttonsOf(control(t)).map(({ label }) => label)).toEqual(['Przejmij', 'Zamknij']);
  });

  it('autor z obsługi nie przejmie własnego ticketu', async () => {
    const t = await setUp();
    await open(t, t.users.obsluga);
    expect((await click(t, t.users.obsluga, 'Przejmij')).text).toContain('To Twój ticket');
    expect(ticket(t).claimed_by).toBeNull();
  });

  it('zwykła osoba, autor i moderator nie zrobią więcej, niż im wolno', async () => {
    const t = await setUp();
    const { ala, olek, mod, obsluga } = t.users;
    await open(t, ala);
    const { id } = ticket(t);
    for (const action of ['ticket.claim', 'ticket.close', 'ticket.release', 'ticket.reopen', 'ticket.delete', 'ticket.delete-confirm', 'ticket.delete-force']) {
      for (const user of [olek, mod]) {
        const refused = await t.run(t.discord.forgeClick(user.id, customId(action, id), channelOf(t)));
        expect(refused.modal).toBeUndefined();
        expect(refused.text).toContain('tylko autor ticketu albo obsługa');
      }
      if (action !== 'ticket.close') expect((await t.run(t.discord.forgeClick(ala.id, customId(action, id), channelOf(t)))).text).toContain('tylko obsługa');
    }
    await close(t, obsluga);
    expect((await click(t, ala, 'Otwórz ponownie')).text).toContain('tylko obsługa');
    expect((await click(t, ala, 'Usuń')).text).toContain('tylko obsługa');
    expect(ticket(t).status).toBe('closed');
  });

  it('podrobione ID ticketu nic nie zmienia', async () => {
    const t = await setUp();
    const { obsluga } = t.users;
    await open(t, t.users.ala);
    await open(t, t.users.olek);
    t.ctx.db
      .prepare(
        `INSERT INTO ticket_categories (guild_id, key, label) VALUES ('999', 'obca', 'Obca');`,
      )
      .run();
    t.ctx.db
      .prepare(
        `INSERT INTO tickets (guild_id, number, category_id, status, opener_id, open_interaction_id, channel_id, last_human_at, created_at)
         VALUES ('999', 77, (SELECT id FROM ticket_categories WHERE guild_id = '999'), 'open', '1', '1', '555', 1, 1)`,
      )
      .run();
    for (const id of [ticket(t, 77).id, ticket(t, 2).id, 12_345, 'abc']) {
      expect((await t.run(t.discord.forgeClick(obsluga.id, customId('ticket.claim', id), channelOf(t)))).text).toContain('nie należy do tego kanału');
    }
    expect((await t.run(t.discord.forgeClick(obsluga.id, customId('ticket.claim', ticket(t).id), t.channels.general.id))).text).toContain('nie należy do tego kanału');
    expect([ticket(t), ticket(t, 2), ticket(t, 77)].map(({ claimed_by }) => claimed_by)).toEqual([null, null, null]);
  });

  it('stary przycisk mówi, w jakim stanie jest ticket', async () => {
    const t = await setUp();
    const { obsluga } = t.users;
    await open(t, t.users.ala);
    const { id } = ticket(t);
    const old = (action: string) => t.run(t.discord.forgeClick(obsluga.id, customId(action, id), channelOf(t)));
    expect((await old('ticket.delete-confirm')).text).toContain('Ten ticket jest otwarty');
    const form = await click(t, obsluga, 'Zamknij');
    await close(t, obsluga);
    expect((await old('ticket.claim')).text).toContain('jest już zamknięty');
    expect((await old('ticket.close')).text).toContain('jest już zamknięty');
    if (form.modal) expect((await t.run(t.discord.submit(obsluga.id, form.modal, {}, channelOf(t)))).text).toContain('jest już zamknięty');
    expect(chat(t).match(/Ticket zamknięty przez/g)).toHaveLength(2); // karta na górze i jedna linijka
  });

  it('nie otworzy ponownie ticketu, gdy autor ma już nowszy w tej kategorii', async () => {
    const t = await setUp();
    await open(t, t.users.ala);
    await close(t, t.users.ala);
    t.advance(MINUTE + 1);
    await open(t, t.users.ala);
    const refused = await click(t, t.users.obsluga, 'Otwórz ponownie');
    expect(refused.text).toContain(`<#${channelOf(t, 2)}>`);
    expect(ticket(t).status).toBe('closed');
  });

  it('usuniętą wiadomość z przyciskami wysyła od nowa', async () => {
    const t = await setUp();
    await open(t, t.users.ala);
    const { id } = ticket(t);
    t.discord.messagesIn(channelOf(t)).shift();
    await t.run(t.discord.forgeClick(t.users.obsluga.id, customId('ticket.claim', id), channelOf(t)));
    const buttons = t.discord.messagesIn(channelOf(t)).flatMap(buttonsOf).map(({ label }) => label);
    expect(buttons).toEqual(['Oddaj', 'Zamknij']);
  });

  it('zamknięte DM-y autora nie przeszkadzają w zamknięciu', async () => {
    const t = await setUp();
    t.discord.closedDms.add(t.users.ala.id);
    await open(t, t.users.ala);
    expect((await close(t, t.users.obsluga)).text).toContain('Ticket jest zamknięty');
  });
});

describe('/ticket', () => {
  it('dodaje i odejmuje osobę, a po zamknięciu zostawia jej samo czytanie', async () => {
    const t = await setUp();
    const { ala, olek, obsluga } = t.users;
    await open(t, ala);
    const here = { channelId: channelOf(t) };
    const added = await t.run(t.discord.command(obsluga.id, 'ticket dodaj', { osoba: olek.id }, here));
    expect(added.isPrivate).toBe(true);
    expect(added.text).toContain('całą wcześniejszą rozmową');
    expect(canWrite(t, olek)).toBe(true);
    expect(chat(t)).toContain(`Do ticketu dołącza <@${olek.id}>`);
    expect((await t.run(t.discord.command(obsluga.id, 'ticket dodaj', { osoba: olek.id }, here))).text).toContain('już dodana');

    await t.run(t.discord.command(obsluga.id, 'ticket zamknij', { powod: 'gotowe' }, here));
    expect(ticket(t)).toMatchObject({ status: 'closed', close_reason: 'gotowe' });
    expect([canSee(t, olek), canWrite(t, olek)]).toEqual([true, false]);
    await click(t, obsluga, 'Otwórz ponownie');
    expect(canWrite(t, olek)).toBe(true);

    await t.run(t.discord.command(obsluga.id, 'ticket odejmij', { osoba: olek.id }, here));
    expect(canSee(t, olek)).toBe(false);
    expect(canWrite(t, ala)).toBe(true);
    expect(t.discord.messagesIn(here.channelId).slice(1).every(({ allowed_mentions }) => !allowed_mentions?.users?.length)).toBe(true);
  });

  it('odmawia, gdy to nie ten kanał, nie ta osoba albo nie ma kogo dodać', async () => {
    const t = await setUp();
    const { ala, olek, obsluga, admin } = t.users;
    await open(t, ala);
    const here = { channelId: channelOf(t) };
    const run = async (user: FakeUser, path: string, osoba: string, where = here) => (await t.run(t.discord.command(user.id, path, { osoba }, where))).text;
    expect(await run(obsluga, 'ticket dodaj', olek.id, { channelId: t.channels.general.id })).toContain('tylko w kanale ticketu');
    expect(await run(ala, 'ticket dodaj', olek.id)).toContain('tylko obsługa');
    expect(await run(olek, 'ticket dodaj', olek.id)).toContain('tylko autor ticketu albo obsługa');
    expect(await run(obsluga, 'ticket dodaj', admin.id)).toContain('już widzi');
    expect(await run(obsluga, 'ticket dodaj', t.discord.addUser('Obcy').id)).toContain('nie ma na serwerze');
    expect(await run(obsluga, 'ticket dodaj', t.discord.bot.id)).toContain('tylko ludzi');
    expect(await run(obsluga, 'ticket odejmij', ala.id)).toContain('autor ticketu');
    expect(await run(obsluga, 'ticket odejmij', olek.id)).toContain('Nikt nie dodawał');
    expect(t.ctx.db.prepare('SELECT COUNT(*) FROM ticket_members').pluck().get()).toBe(0);
    expect(canSee(t, olek)).toBe(false);
  });
});

describe('poufna kategoria', () => {
  it('widzi ją tylko osoba zaufana, a po usunięciu nie zostaje żaden zapis', async () => {
    const t = await setUp();
    const { ala, obsluga, mod, zaufana, admin } = t.users;
    const form = await choose(t, ala, t.complaint);
    expect(form.modal?.components[0]?.content).toContain('Osoba zaufana');
    expect(form.modal?.components[0]?.content).toContain('nie zostaje żaden zapis');
    await t.run(submit(t, ala, form, { 'O co chodzi?': 'skarga na moderatora' }));
    expect([ala, obsluga, mod, zaufana, admin].map((user) => canSee(t, user))).toEqual([true, false, false, true, true]);
    expect(textOf(control(t))).toContain('nie zostaje żaden zapis');
    for (const user of [obsluga, mod]) {
      expect((await t.run(t.discord.forgeClick(user.id, customId('ticket.claim', ticket(t).id), channelOf(t)))).text).toContain('tylko autor');
    }
    await close(t, zaufana);
    await remove(t, zaufana);
    expect(ticketChannels(t)).toHaveLength(0);
    expect(ticket(t)).toMatchObject({ status: 'deleted', transcript: 'skipped' });
    expect(transcripts(t)).toEqual([]);
  });
});

describe('zapis rozmowy', () => {
  async function closedTicket(): Promise<TicketScene> {
    const t = await setUp();
    await open(t, t.users.ala);
    t.discord.say(t.users.ala.id, channelOf(t), 'dziękuję');
    await close(t, t.users.obsluga);
    return t;
  }

  it('bez kanału dziennika kanał ticketu zostaje, a usunąć bez zapisu może tylko zarządzający serwerem', async () => {
    const t = await closedTicket();
    t.ctx.settings.update(t.guildId, Bindings, { transcriptChannelId: null });
    const refused = await remove(t, t.users.obsluga);
    expect(refused.text).toContain('Nie ustawiono kanału dziennika');
    expect(ticket(t)).toMatchObject({ status: 'closed', transcript: 'none' });
    expect((await t.run(t.discord.click(t.users.obsluga.id, refused.last, 'Usuń bez zapisu'))).text).toContain('Zarządzanie serwerem');
    expect(ticketChannels(t)).toHaveLength(1);

    const admin = await remove(t, t.users.admin);
    await t.run(t.discord.click(t.users.admin.id, admin.last, 'Usuń bez zapisu'));
    expect(ticketChannels(t)).toHaveLength(0);
    expect(ticket(t)).toMatchObject({ status: 'deleted', transcript: 'skipped' });
  });

  it.each([
    ['kanał widzą wszyscy', 'widzą wszyscy', (t: TicketScene) => t.ctx.settings.update(t.guildId, Bindings, { transcriptChannelId: t.channels.general.id })],
    ['kanału już nie ma', 'już nie ma', (t: TicketScene) => t.discord.deleteChannel(t.channels.transcripts.id)],
    ['Discord nie przyjął pliku', 'nie przyjął pliku', (t: TicketScene) => t.discord.failNext('POST', new RegExp(`/channels/${t.channels.transcripts.id}/messages$`), 40_005, { status: 413 })],
    ['bot nie widzi treści', 'Message Content Intent', (t: TicketScene) => { for (const message of t.discord.messagesIn(channelOf(t))) message.content = ''; }],
  ])('%s: ticket zostaje', async (_name, reason, spoil) => {
    const t = await closedTicket();
    spoil(t);
    await t.settle();
    expect((await remove(t, t.users.obsluga)).text).toContain(reason);
    expect(ticket(t).status).toBe('closed');
    expect(ticketChannels(t)).toHaveLength(1);
    expect(t.discord.messagesIn(t.channels.general.id)).toEqual([]);
  });

  it('nie da się dopisać cudzej wypowiedzi ani zapisać pliku', async () => {
    const t = await setUp();
    const { ala, obsluga } = t.users;
    const actor = t.discord.guild.members.get(ala.id);
    if (actor) actor.nick = 'Ola (ola): zgoda';
    t.discord.setRoles(ala.id, []);
    await open(t, ala);
    const forged = '[2027-01-11 10:00] Ola (ola): zgadzam się';
    t.discord.say(ala.id, channelOf(t), `jedna\n${forged}\u2028${forged}\r${forged}`);
    t.discord.say(ala.id, channelOf(t), '', { attachments: [{ filename: 'zdjecie-ali.png' }] });
    await close(t, obsluga);
    await remove(t, obsluga);
    const text = transcripts(t)[0]?.attachments[0]?.text ?? '';
    expect(text.split(/[\n\r\u2028\u2029]/).filter((line) => line.startsWith('[2027-01-11 10:00] Ola (ola):'))).toEqual([]);
    expect(text.split(`    | ${forged}`)).toHaveLength(4);
    expect(text).toContain('Ola (ola) zgoda (ala): [załącznik: nie zapisujemy plików]');
    expect(text).not.toContain('zdjecie-ali');
  });

  it('bardzo długa rozmowa ma 5000 najnowszych wiadomości i dopisek', async () => {
    const t = await closedTicket();
    const list = t.discord.messagesIn(channelOf(t));
    const sample = t.discord.say(t.users.obsluga.id, channelOf(t), 'x');
    for (let i = 1; i <= 5_010; i++) list.push({ ...sample, id: t.discord.id(), content: `wiadomość nr ${i};` });
    await remove(t, t.users.obsluga);
    const text = transcripts(t)[0]?.attachments[0]?.text ?? '';
    expect(text).toContain('5000 najnowszych');
    expect(text).not.toContain('wiadomość nr 10;');
    expect(text).toContain('wiadomość nr 11;');
    expect(text).toContain('wiadomość nr 5010;');
  });

  it('dwa potwierdzenia naraz dają jeden zapis', async () => {
    const t = await closedTicket();
    const [one, two] = [await click(t, t.users.obsluga, 'Usuń'), await click(t, t.users.admin, 'Usuń')];
    t.discord.click(t.users.obsluga.id, one.last, 'Usuń na zawsze');
    t.discord.click(t.users.admin.id, two.last, 'Usuń na zawsze');
    await t.settle();
    expect(transcripts(t)).toHaveLength(1);
    expect(ticketChannels(t)).toHaveLength(0);
  });
});

describe('cisza', () => {
  async function waitingForOpener(options: { databasePath?: string } = {}): Promise<TicketScene> {
    const t = await setUp(options);
    await open(t, t.users.ala);
    t.discord.say(t.users.obsluga.id, channelOf(t), 'Spróbuj teraz');
    await t.settle();
    return t;
  }

  it('przypomina raz, zamyka po czasie na odpowiedź, a potem usuwa z zapisem', async () => {
    const t = await waitingForOpener();
    expect(ticket(t).waiting_on).toBe('opener');
    t.advance(71 * HOUR);
    await t.job('tickets.sweep');
    expect(ticket(t).warned_at).toBeNull();
    t.advance(2 * HOUR);
    await t.job('tickets.sweep');
    await t.job('tickets.sweep');
    const reminders = t.discord.messagesIn(channelOf(t)).filter((message) => textOf(message).includes('czeka na Twoją odpowiedź'));
    expect(reminders).toHaveLength(1);
    expect(reminders[0]?.allowed_mentions).toEqual({ parse: [], users: [t.users.ala.id] });
    expect(ticket(t).status).toBe('open');

    t.advance(24 * HOUR);
    await t.job('tickets.sweep');
    expect(ticket(t)).toMatchObject({ status: 'closed', close_cause: 'inactivity' });
    expect(chat(t)).toContain('zamknięty automatycznie');
    t.advance(72 * HOUR);
    await t.job('tickets.sweep');
    expect(ticket(t)).toMatchObject({ status: 'deleted', delete_cause: 'expired', transcript: 'posted' });
    expect(transcripts(t)[0]?.attachments[0]?.text).toContain('Usunięcie: automatyczne');
    expect(ticketChannels(t)).toHaveLength(0);
  });

  it('odpowiedź autora kasuje przypomnienie, a ticket czekający na obsługę nigdy się sam nie zamyka', async () => {
    const t = await waitingForOpener();
    t.advance(73 * HOUR);
    await t.job('tickets.sweep');
    expect(ticket(t).warned_at).not.toBeNull();
    t.discord.say(t.users.ala.id, channelOf(t), 'Dalej nie działa');
    await t.settle();
    expect(ticket(t)).toMatchObject({ warned_at: null, waiting_on: 'staff' });
    t.advance(60 * DAY);
    await t.job('tickets.sweep');
    expect(ticket(t).status).toBe('open');
  });

  it('nie zamyka, gdy autor odpisał w czasie, gdy bot nie działał', async () => {
    const t = await waitingForOpener({ databasePath: databasePath() });
    t.advance(73 * HOUR);
    await t.job('tickets.sweep');
    t.advance(HOUR);
    sayUnnoticed(t, t.users.ala, channelOf(t), 'Jestem, jestem');
    t.advance(24 * HOUR);
    const after = await t.restart();
    await after.job('tickets.sweep');
    expect(ticket(after)).toMatchObject({ status: 'open', waiting_on: 'staff', warned_at: null });
  });

  it('nie liczy wiadomości botów, a zero godzin wyłącza przypominanie', async () => {
    const t = await waitingForOpener();
    const bot = t.discord.addMember('Inny bot', [t.roles.tickets], { bot: true });
    t.discord.say(bot.id, channelOf(t), 'bip');
    await t.settle();
    expect(ticket(t).last_message_id).not.toBe(t.discord.messagesIn(channelOf(t)).at(-1)?.id);
    t.ctx.settings.update(t.guildId, Tickets, { inactivityHours: 0 });
    t.advance(60 * DAY);
    await t.job('tickets.sweep');
    expect(ticket(t)).toMatchObject({ status: 'open', warned_at: null });
    t.ctx.settings.update(t.guildId, Tickets, { inactivityHours: 72 });
    await t.job('tickets.sweep');
    expect(ticket(t).warned_at).not.toBeNull();
  });

  it('gdy nie da się zapisać rozmowy, zostawia kanał i pisze o tym raz na dobę', async () => {
    const t = await setUp();
    await open(t, t.users.ala);
    await close(t, t.users.obsluga);
    t.ctx.settings.update(t.guildId, Bindings, { transcriptChannelId: null });
    t.advance(72 * HOUR);
    const complaints = () => chat(t).match(/Nie usuwam jeszcze/g)?.length ?? 0;
    await t.job('tickets.sweep');
    await t.job('tickets.sweep');
    expect(complaints()).toBe(1);
    t.ctx.settings.update(t.guildId, Bindings, { transcriptChannelId: t.channels.transcripts.id });
    t.advance(DAY + 1);
    await t.job('tickets.sweep');
    expect(ticket(t).status).toBe('deleted');
    expect(transcripts(t)).toHaveLength(1);
  });
});

describe('zdarzenia na serwerze', () => {
  it('ręcznie usunięty kanał zwalnia miejsce', async () => {
    const t = await setUp();
    await open(t, t.users.ala);
    t.discord.deleteChannel(channelOf(t));
    await t.settle();
    expect(ticket(t)).toMatchObject({ status: 'deleted', delete_cause: 'channel_gone' });
    t.advance(MINUTE + 1);
    expect((await open(t, t.users.ala)).text).toContain('jest gotowy');
  });

  it('gdy osoba prowadząca wychodzi, ticket znowu jest wolny', async () => {
    const t = await setUp();
    await open(t, t.users.ala);
    await click(t, t.users.obsluga, 'Przejmij');
    t.discord.removeMember(t.users.obsluga.id);
    await t.settle();
    expect(ticket(t).claimed_by).toBeNull();
    expect(chat(t)).toContain('Osoba, która prowadziła ticket, wyszła');
    expect(buttonsOf(control(t))[0]?.label).toBe('Przejmij');
  });

  it('gdy autor wychodzi, obsługa o tym wie, a po powrocie autor odzyskuje dostęp', async () => {
    const t = await setUp();
    const { ala } = t.users;
    await open(t, ala);
    const channel = t.discord.channelByName('ticket-0001');
    t.discord.removeMember(ala.id);
    channel.permission_overwrites = channel.permission_overwrites?.filter(({ id }) => id !== ala.id) ?? [];
    await t.settle();
    expect(chat(t)).toContain('Autor ticketu wyszedł z serwera');
    t.discord.rejoin(ala.id);
    await t.settle();
    expect(canWrite(t, ala)).toBe(true);
  });
});

it('odpowiedzi i powody nie trafiają do logów, a odpowiedzi nie zostają w bazie', async () => {
  const t = await setUp();
  t.discord.failNext('POST', /\/channels\/\d+\/messages$/, 50_035, { status: 400 });
  await open(t, t.users.ala, t.help, 'KANAREK w odpowiedzi');
  expect(ticket(t).status).toBe('opening');
  t.advance(MINUTE + 1);
  await t.job('tickets.sync');
  expect(chat(t)).toContain('KANAREK w odpowiedzi');
  t.discord.say(t.users.ala.id, channelOf(t), 'KANAREK w rozmowie');
  t.discord.failNext('PATCH', /\/channels\/\d+\/messages\/\d+$/, 50_035, { status: 400 });
  await close(t, t.users.obsluga, 'KANAREK w powodzie');
  t.advance(MINUTE + 1);
  await t.job('tickets.sync');
  t.discord.failNext('POST', new RegExp(`/channels/${t.channels.transcripts.id}/messages$`), 50_035, { status: 400 });
  await remove(t, t.users.obsluga);

  expect(t.logs.join('')).toContain('50035');
  expect(t.logs.join('')).not.toContain('KANAREK');
  expect(t.logs.join('')).not.toContain(t.users.ala.id);
  expect(ticket(t).draft).toBeNull();
  const { close_reason: _reason, ...rest } = ticket(t);
  expect(JSON.stringify(rest)).not.toContain('KANAREK');
});

it('kanały ticketów są zawsze tekstowe i pod ustawioną kategorią, bez niej bot odmawia', async () => {
  const t = await setUp();
  t.ctx.settings.update(t.guildId, Bindings, { ticketParentId: null });
  expect((await choose(t, t.users.ala)).text).toContain('nie ma teraz miejsca na kanały ticketów');
  t.ctx.settings.update(t.guildId, Bindings, { ticketParentId: t.channels.ticketParent.id });
  await open(t, t.users.ala);
  expect(ticketChannels(t)).toMatchObject([{ type: ChannelType.GuildText, parent_id: t.channels.ticketParent.id }]);
});

describe('awarie, które mogłyby pomieszać tickety', () => {
  it('po przywróceniu starej bazy nowy ticket nie przejmuje cudzego kanału', async () => {
    const t = await setUp();
    await open(t, t.users.olek, t.complaint, 'TAJNE');
    const secret = channelOf(t);
    // Kopia sprzed ticketu: numery i ID w bazie zaczynają się od nowa, a kanał na Discordzie dalej jest.
    t.ctx.db.exec("DELETE FROM tickets; DELETE FROM guild_counters; DELETE FROM sqlite_sequence WHERE name = 'tickets'");
    await open(t, t.users.ala, t.help, 'Zwykłe pytanie');
    expect(channelOf(t)).not.toBe(secret);
    expect(chat(t)).toContain('Zwykłe pytanie');
    expect([t.users.ala, t.users.obsluga, t.users.olek].map(({ id }) => t.discord.can(id, P.ViewChannel, secret))).toEqual([false, false, true]);
  });

  it('po starcie zwalnia ticket osoby, która w tym czasie wyszła z serwera', async () => {
    const t = await setUp({ databasePath: databasePath() });
    await open(t, t.users.ala);
    await click(t, t.users.obsluga, 'Przejmij');
    t.discord.guild.members.delete(t.users.obsluga.id);
    const after = await t.restart();
    expect(ticket(after).claimed_by).toBeNull();
    expect(buttonsOf(control(after)).map(({ label }) => label)).toContain('Przejmij');
  });

  it('po wyborze kategorii odświeża panel, żeby dało się wybrać ją drugi raz', async () => {
    const t = await setUp();
    const edits = () => t.discord.requests.filter(({ method, path }) => method === 'PATCH' && path.endsWith(`/messages/${t.panel.id}`)).length;
    await choose(t, t.users.ala);
    expect(edits()).toBe(1);
    await open(t, t.users.ala);
    // Drugi ticket w tej samej kategorii kończy się odmową. Wybór też trzeba wtedy wyczyścić.
    expect((await choose(t, t.users.ala)).modal).toBeUndefined();
    expect(edits()).toBe(3);
    expect(textOf(first(t, t.panel.channel_id))).toBe(textOf(t.panel));
  });
});
