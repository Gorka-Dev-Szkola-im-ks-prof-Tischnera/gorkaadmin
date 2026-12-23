/** Cała droga przez kilka modułów naraz, tak jak przejdzie ją nowy serwer. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlagsBits as P } from 'discord.js';
import { afterAll, describe, expect, it } from 'vitest';
import { writeJournal } from '../src/core/journal.js';
import { card } from '../src/core/ui.js';
import { EventLog } from '../src/settings/sections.js';
import { textOf } from './support/fake-discord.js';
import { startBot, type TestBot } from './support/harness.js';
import { startScene } from './support/scene.js';

it('od pustego serwera do ticketu, transkryptu i zmiany roli obsługi', async () => {
  const t = await startBot();
  const { discord } = t;
  const admin = discord.addMember('Adam', [discord.addRole('Administracja', { permissions: P.Administrator, position: 40 })]);
  const ala = discord.addMember('Ala');
  const general = discord.addChannel('ogolny');
  await t.settle();

  await t.run(discord.command(admin.id, 'ustawienia kontakt', { tekst: 'sekretariat' }, { channelId: general.id }));
  const plan = await t.run(discord.command(admin.id, 'konfiguracja start', {}, { channelId: general.id }));
  if (!plan.last) throw new Error('Nie ma planu');
  await t.run(discord.click(admin.id, plan.last, 'Zrób to'));

  const pomoc = discord.channelByName('pomoc');
  const staffRole = [...discord.guild.roles.values()].find((role) => role.name === 'Obsługa ticketów');
  const panel = pomoc && discord.messagesIn(pomoc.id)[0];
  if (!panel || !staffRole) throw new Error('Konfiguracja nie dokończyła serwera');
  const ola = discord.addMember('Ola', [staffRole]);
  await t.settle();

  const categoryId = String(t.ctx.db.prepare("SELECT id FROM ticket_categories WHERE label = 'Zgłoś błąd'").pluck().get());
  const form = await t.run(discord.select(ala.id, panel, [categoryId]));
  if (!form.modal) throw new Error(form.text);
  const labels = JSON.parse(String(t.ctx.db.prepare('SELECT questions FROM ticket_categories WHERE id = ?').pluck().get(categoryId))) as { label: string }[];
  await t.run(discord.submit(ala.id, form.modal, Object.fromEntries(labels.map(({ label }) => [label, 'Nie działa logowanie'])), pomoc.id, panel));

  const channel = discord.channelByName('ticket-0001');
  if (!channel) throw new Error('Nie ma kanału ticketu');
  expect(discord.can(ala.id, P.ViewChannel | P.SendMessages, channel.id)).toBe(true);
  expect(discord.can(ola.id, P.ViewChannel | P.SendMessages, channel.id)).toBe(true);
  expect(discord.messagesIn(channel.id).map(textOf).join('\n')).toContain('Nie działa logowanie');

  // Nowa rola obsługi dostaje istniejący ticket, a stara go traci.
  const newRole = discord.addRole('Nowa obsługa', { position: 5 });
  const nina = discord.addMember('Nina', [newRole]);
  await t.settle();
  await t.run(discord.command(admin.id, 'ustawienia rola', { rodzaj: 'obsluga-ticketow', rola: newRole.id }, { channelId: general.id }));
  await t.job('tickets.sync');
  expect(discord.can(nina.id, P.ViewChannel, channel.id)).toBe(true);
  expect(discord.can(ola.id, P.ViewChannel, channel.id)).toBe(false);
});

it('po ponownym zaproszeniu bota polecenia wracają', async () => {
  const t = await startBot();
  const registrations = () => t.discord.requests.filter(({ method, path }) => method === 'PUT' && path.endsWith('/commands')).length;
  expect(registrations()).toBe(1);
  t.discord.kickBot();
  await t.settle();
  t.discord.inviteBot();
  await t.settle();
  expect(registrations()).toBe(2);
});

it('karta z długimi polami mieści się w limicie Discorda', () => {
  const [container] = card({ title: 'Tytuł', footer: 'Stopka', body: 'x'.repeat(5_000), fields: [{ name: 'Pole', value: 'y'.repeat(5_000) }] }).components;
  const texts = JSON.stringify(container).match(/"content":"((?:[^"\\]|\\.)*)"/g)?.map((item) => (JSON.parse(`{${item}}`) as { content: string }).content) ?? [];
  expect(texts.join('').length).toBeLessThanOrEqual(4_000);
  expect(texts.at(-1)).toBe('-# Stopka');
});

describe('start bota', () => {
  const folder = mkdtempSync(join(tmpdir(), 'gorkaadmin-'));
  afterAll(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));

  it('usuwa wiadomość dziennika, której bot nie zdążył zapisać przed awarią', async () => {
    const t = await startScene({ databasePath: join(folder, 'dziennik.db') });
    const guild = t.ctx.client.guilds.cache.get(t.guildId);
    if (!guild) throw new Error('Nie ma serwera');
    await writeJournal(t.ctx, guild, 'transcript', card({ body: 'zapisana' }), { userId: t.users.ala.id });
    await writeJournal(t.ctx, guild, 'transcript', card({ body: 'zgubiona' }), { userId: t.users.ala.id });
    expect(t.ctx.db.prepare('SELECT count(*) FROM journal_intents').pluck().get()).toBe(0);
    // Tak wygląda baza, gdy proces padł zaraz po wysłaniu drugiej wiadomości.
    t.ctx.db.exec('DELETE FROM posted_messages WHERE message_id = (SELECT max(message_id) FROM posted_messages)');
    t.ctx.db.prepare('INSERT INTO journal_intents (guild_id, channel_id, created_at) VALUES (?, ?, ?)').run(t.guildId, t.channels.transcripts.id, Date.now());

    const after = await t.restart();
    expect(after.discord.messagesIn(t.channels.transcripts.id).map(textOf)).toEqual(['zapisana']);
    expect(after.ctx.db.prepare('SELECT count(*) FROM journal_intents').pluck().get()).toBe(0);
  });

  it('działa mimo odrzuconej listy poleceń i próbuje znowu przy następnym starcie', async () => {
    const t = await startScene({ databasePath: join(folder, 'polecenia.db') });
    t.ctx.db.exec("DELETE FROM meta WHERE key LIKE 'commands:%'");
    t.discord.failNext('PUT', /\/commands$/, 50_001);
    const after = await t.restart();
    const saved = (bot: TestBot) => bot.ctx.db.prepare("SELECT count(*) FROM meta WHERE key LIKE 'commands:%'").pluck().get();
    expect(saved(after)).toBe(0);
    expect(saved(await after.restart())).toBe(1);
  });

  it('po zaproszeniu na serwer zna osoby, które były tam wcześniej', async () => {
    const t = await startScene();
    t.ctx.settings.update(t.guildId, EventLog, { members: true });
    t.discord.kickBot();
    await t.settle();
    t.discord.inviteBot();
    await t.settle();
    t.discord.setBotPermissions(P.Administrator);
    t.discord.removeMember(t.users.olek.id);
    await t.settle();
    await t.job('event-log');
    expect(t.discord.messagesIn(t.channels.eventLog.id).map(textOf).join()).toContain(`Wyjście: <@${t.users.olek.id}>`);
  });
});
