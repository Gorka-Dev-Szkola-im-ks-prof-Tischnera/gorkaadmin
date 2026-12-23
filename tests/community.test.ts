/** Dziennik zdarzeń, powitania i rola startowa. */
import { AuditLogEvent, ChannelType, PermissionFlagsBits as P } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { DAY, HOUR, MINUTE } from '../src/core/time.js';
import { createCategory } from '../src/features/tickets/categories.js';
import { Bindings, EventLog, Welcome } from '../src/settings/sections.js';
import { textOf, type FakeMessage } from './support/fake-discord.js';
import { startScene, type Scene } from './support/scene.js';

/** Karty, które trafiły do dziennika zdarzeń, razem z tymi, które jeszcze czekały na wysłanie. */
async function eventCards(t: Scene): Promise<string[]> {
  await t.settle();
  await t.job('event-log');
  return t.discord.messagesIn(t.channels.eventLog.id).map(textOf);
}

const postedSubjects = (t: Scene) => t.ctx.db.prepare("SELECT subject_user_id FROM posted_messages WHERE kind = 'event' ORDER BY message_id").pluck().all();

describe('dziennik zdarzeń', () => {
  it('opisuje ręczne kary i zapisuje, kogo dotyczą', async () => {
    const t = await startScene();
    const { ala, mod, olek } = t.users;
    t.discord.auditBy(mod.id, AuditLogEvent.MemberKick, ala.id);
    t.discord.auditBy(mod.id, AuditLogEvent.MemberUpdate, ala.id, { changes: [{ key: 'communication_disabled_until', new_value: '2027-01-11T12:00:00.000Z' }] });
    t.discord.auditBy(mod.id, AuditLogEvent.MemberUpdate, ala.id, { changes: [{ key: 'communication_disabled_until', old_value: '2027-01-11T12:00:00.000Z' }] });
    t.discord.auditBy(mod.id, AuditLogEvent.MemberBanAdd, olek.id);
    t.discord.auditBy(mod.id, AuditLogEvent.MemberBanRemove, olek.id);
    const cards = await eventCards(t);
    expect(cards).toEqual([
      [
        `Wyrzucenie: <@${ala.id}>, przez <@${mod.id}>`,
        `Przerwa do <t:${Date.parse('2027-01-11T12:00:00.000Z') / 1000}:f>: <@${ala.id}>, przez <@${mod.id}>`,
        `Koniec przerwy: <@${ala.id}>, przez <@${mod.id}>`,
      ].join('\n'),
      `Ban: <@${olek.id}>, przez <@${mod.id}>\nZdjęcie bana: <@${olek.id}>, przez <@${mod.id}>`,
    ]);
    expect(postedSubjects(t)).toEqual([ala.id, olek.id]);
  });

  it('zmiana pseudonimu to nie kara', async () => {
    const t = await startScene();
    t.discord.auditBy(t.users.mod.id, AuditLogEvent.MemberUpdate, t.users.ala.id, { changes: [{ key: 'nick', new_value: 'Alicja' }] });
    expect(await eventCards(t)).toEqual([]);
  });

  it('przy usuniętych wiadomościach podaje autora, kanał i liczbę, a nigdy treść', async () => {
    const t = await startScene();
    const { ala, mod } = t.users;
    const general = t.channels.general.id;
    t.discord.say(ala.id, general, 'KANAREK');
    t.discord.auditBy(mod.id, AuditLogEvent.MessageDelete, ala.id, { options: { channel_id: general, count: '3' } });
    t.discord.auditBy(mod.id, AuditLogEvent.MessageBulkDelete, general, { options: { count: '20' } });
    const cards = await eventCards(t);
    expect(cards).toEqual([
      `Usunięte wiadomości: 3, autor <@${ala.id}>, kanał <#${general}>, przez <@${mod.id}>`,
      `Usunięte zbiorczo wiadomości: 20, kanał <#${general}>, przez <@${mod.id}>`,
    ]);
    expect(t.logs.join('\n')).not.toContain('KANAREK');
  });

  it('opisuje zmiany kanałów, ról, webhooków, integracji i serwera', async () => {
    const t = await startScene();
    const { admin } = t.users;
    const general = t.channels.general.id;
    const role = t.discord.addRole('Szachy');
    const by = `przez <@${admin.id}>`;
    t.discord.auditBy(admin.id, AuditLogEvent.ChannelOverwriteUpdate, general, { options: { type: '0', id: role.id, role_name: 'Szachy' } });
    t.discord.auditBy(admin.id, AuditLogEvent.ChannelDelete, t.discord.id(), { changes: [{ key: 'name', old_value: 'stary*kanał' }] });
    t.discord.auditBy(admin.id, AuditLogEvent.RoleUpdate, role.id, { changes: [{ key: 'permissions', old_value: '0', new_value: '8' }] });
    t.discord.auditBy(admin.id, AuditLogEvent.WebhookCreate, t.discord.id(), { changes: [{ key: 'name', new_value: 'GitHub' }, { key: 'channel_id', new_value: general }] });
    t.discord.auditBy(admin.id, AuditLogEvent.IntegrationDelete, t.discord.id(), { changes: [{ key: 'name', old_value: 'Twitch' }] });
    t.discord.auditBy(admin.id, AuditLogEvent.GuildUpdate, t.guildId, { changes: [{ key: 'verification_level', new_value: 2 }] });
    t.discord.auditBy(admin.id, AuditLogEvent.EmojiCreate, t.discord.id());
    expect(await eventCards(t)).toEqual([
      [
        `Zmienione uprawnienia w kanale <#${general}>, ${by}`,
        `Usunięty kanał „stary\\*kanał”, ${by}`,
        `Zmieniona rola <@&${role.id}>, ${by}`,
        `Nowy webhook „GitHub”, ${by}`,
        `Usunięta integracja „Twitch”, ${by}`,
        `Zmienione ustawienia serwera, ${by}`,
      ].join('\n'),
    ]);
  });

  it('pomija to, co zrobił sam bot', async () => {
    const t = await startScene();
    const guild = t.ctx.client.guilds.cache.get(t.guildId);
    await guild?.members.kick(t.users.ala.id, 'test');
    await guild?.channels.create({ name: 'nowy', type: ChannelType.GuildText });
    expect(await eventCards(t)).toEqual([]);
  });

  it('milczy o dziennikach i ticketach, także już usuniętych', async () => {
    const t = await startScene();
    const { admin, ala } = t.users;
    const category = createCategory(t.ctx.db, { guildId: t.guildId, key: 'skarga', label: 'Skarga', description: null, emoji: null, roleId: t.roles.trusted.id, confidential: true, questions: [] });
    const complaint = t.discord.addChannel('skarga-0001');
    t.ctx.db
      .prepare(
        `INSERT INTO tickets (guild_id, number, category_id, status, opener_id, open_interaction_id, channel_id, last_human_at, created_at, deleted_at, delete_cause)
         VALUES (?, 1, ?, 'deleted', ?, '1', ?, 1, 1, 2, 'channel_gone')`,
      )
      .run(t.guildId, category.id, ala.id, complaint.id);
    const inParent = t.discord.addChannel('ticket-0002', { parentId: t.channels.ticketParent.id });

    t.discord.auditBy(admin.id, AuditLogEvent.ChannelUpdate, t.channels.caseLog.id);
    t.discord.auditBy(admin.id, AuditLogEvent.ChannelOverwriteCreate, complaint.id, { options: { type: '1', id: ala.id } });
    t.discord.auditBy(admin.id, AuditLogEvent.MessageDelete, ala.id, { options: { channel_id: complaint.id, count: '1' } });
    t.discord.auditBy(admin.id, AuditLogEvent.MessageDelete, ala.id, { options: { channel_id: inParent.id, count: '1' } });
    t.discord.auditBy(admin.id, AuditLogEvent.WebhookCreate, t.discord.id(), { changes: [{ key: 'channel_id', new_value: complaint.id }] });
    t.discord.deleteChannel(complaint.id);
    t.discord.auditBy(admin.id, AuditLogEvent.ChannelDelete, complaint.id, { changes: [{ key: 'name', old_value: 'skarga-0001' }] });
    expect(await eventCards(t)).toEqual([]);
  });

  it('słucha ustawień: członków domyślnie nie opisuje, resztę da się wyłączyć', async () => {
    const t = await startScene();
    t.discord.addMember('Nowa');
    expect(await eventCards(t)).toEqual([]);

    t.ctx.settings.update(t.guildId, EventLog, { members: true, moderation: false, server: false });
    const fresh = t.discord.addMember('Swieza', [], { createdAt: Date.now() - 6 * DAY });
    const old = t.discord.addMember('Dawna', [], { createdAt: Date.now() - 8 * DAY });
    t.discord.removeMember(old.id);
    t.discord.auditBy(t.users.mod.id, AuditLogEvent.MemberKick, old.id);
    t.discord.auditBy(t.users.admin.id, AuditLogEvent.GuildUpdate, t.guildId);
    expect(await eventCards(t)).toEqual([`Dołączenie: <@${fresh.id}>, nowe konto, młodsze niż 7 dni`, `Dołączenie: <@${old.id}>\nWyjście: <@${old.id}>`]);
  });

  it('dzieli długą listę na karty po 10 wpisów i liczy to, czego nie zmieścił', async () => {
    const t = await startScene();
    const { admin } = t.users;
    for (let i = 0; i < 53; i++) t.discord.auditBy(admin.id, AuditLogEvent.ChannelUpdate, t.channels.general.id);
    const cards = await eventCards(t);
    expect(cards.map((card) => card.split('\n').length)).toEqual([10, 10, 10, 10, 10, 1]);
    expect(cards.at(-1)).toBe('Pominięto 3 zdarzenia.');
    // Bez osoby: inaczej ktoś z obsługi skasowałby przez /moje-dane ślad po własnych działaniach.
    expect(postedSubjects(t)).toEqual(Array(6).fill(null));
  });

  it('odrzucona karta nie zabiera ze sobą pozostałych', async () => {
    const t = await startScene();
    const { mod, ala, olek } = t.users;
    for (const user of [ala, olek]) t.discord.auditBy(mod.id, AuditLogEvent.MemberKick, user.id);
    await t.settle();
    t.discord.failNext('POST', /\/messages$/, 50_035, { status: 400 });
    const cards = await eventCards(t);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toContain(olek.id);
  });

  it('nie wysyła niczego, gdy kanał dziennika widzą wszyscy albo go nie ma', async () => {
    const t = await startScene();
    const publicChannel = t.discord.addChannel('publiczny');
    t.ctx.settings.update(t.guildId, Bindings, { eventLogChannelId: publicChannel.id });
    t.discord.auditBy(t.users.mod.id, AuditLogEvent.MemberKick, t.users.ala.id);
    expect(await eventCards(t)).toEqual([]);
    expect(t.discord.messagesIn(publicChannel.id)).toEqual([]);
    t.ctx.settings.update(t.guildId, Bindings, { eventLogChannelId: null });
    t.discord.auditBy(t.users.mod.id, AuditLogEvent.MemberKick, t.users.ala.id);
    expect(await eventCards(t)).toEqual([]);
  });
});

describe('/powitanie', () => {
  /** Ustawia powitanie tak jak administrator: polecenie, a potem formularz. */
  async function setWelcome(t: Scene, text: string) {
    const { admin } = t.users;
    const { modal } = await t.run(t.discord.command(admin.id, 'powitanie ustaw', { kanal: t.channels.general.id }));
    if (!modal) throw new Error('Bot nie pokazał formularza');
    return t.run(t.discord.submit(admin.id, modal, { 'Treść powitania': text }, t.channels.general.id));
  }
  const greetings = (t: Scene): FakeMessage[] => t.discord.messagesIn(t.channels.general.id);

  it('wita nową osobę na kanale i pinguje tylko ją', async () => {
    const t = await startScene();
    const saved = await setWelcome(t, '**Cześć** {osoba}! Jest nas {liczba} na {serwer}.');
    expect(saved.isPrivate).toBe(true);
    expect(saved.text).toContain('Powitanie zapisane');

    const nowa = t.discord.addMember('Nowa');
    t.discord.addMember('InnyBot', [], { bot: true });
    await t.settle();
    expect(greetings(t).map(textOf)).toEqual([`**Cześć** <@${nowa.id}>! Jest nas ${t.discord.guild.members.size - 1} na Serwer testowy.`]);
    expect(greetings(t)[0]?.allowed_mentions?.users).toEqual([nowa.id]);
    expect(greetings(t)[0]?.allowed_mentions?.parse ?? []).toEqual([]);
    expect(t.discord.dmsTo(nowa.id)).toEqual([]);
  });

  it('formularz pokazuje obecną treść, a podgląd działa także przy wyłączonych powitaniach', async () => {
    const t = await startScene();
    const { admin } = t.users;
    const form = await t.run(t.discord.command(admin.id, 'powitanie ustaw', { kanal: t.channels.general.id }));
    expect(form.modal?.components[0]?.component?.value).toBe('Cześć {osoba}! Miło, że jesteś na {serwer}.');
    const off = await t.run(t.discord.command(admin.id, 'powitanie podglad'));
    expect(off.isPrivate).toBe(true);
    expect(off.text).toContain(`Cześć <@${admin.id}>!`);
    expect(off.text).toContain('wyłączone');

    await setWelcome(t, 'Hej {osoba}');
    expect((await t.run(t.discord.command(admin.id, 'powitanie podglad'))).text).toContain(`<#${t.channels.general.id}>`);
    await t.run(t.discord.command(admin.id, 'powitanie wylacz'));
    t.discord.addMember('Nowa');
    await t.settle();
    expect(greetings(t)).toEqual([]);
    expect(t.ctx.settings.get(t.guildId, Welcome)).toMatchObject({ channelId: null, text: 'Hej {osoba}' });
  });

  it('odrzuca nieznaną wstawkę i niczego nie zapisuje', async () => {
    const t = await startScene();
    const outcome = await setWelcome(t, 'Cześć {imie}');
    expect(outcome.text).toContain('Nie znam wstawki {imie}');
    expect(outcome.text).toContain('{osoba}, {serwer}, {liczba}');
    expect(t.ctx.settings.get(t.guildId, Welcome).channelId).toBeNull();
  });

  it('odmawia bez uprawnień: na serwerze, na kanale i po stronie bota', async () => {
    const t = await startScene();
    const { ala } = t.users;
    const general = t.channels.general.id;
    for (const path of ['powitanie podglad', 'powitanie wylacz']) {
      expect((await t.run(t.discord.command(ala.id, path, {}, { force: true }))).text).toContain('Zarządzanie serwerem');
    }
    const refused = await t.run(t.discord.command(ala.id, 'powitanie ustaw', { kanal: general }, { force: true }));
    expect(refused.modal).toBeUndefined();
    expect(refused.text).toContain('Zarządzanie serwerem');

    const manager = t.discord.addMember('Zarzad', [t.discord.addRole('Zarząd', { permissions: P.ManageGuild, position: 35 })]);
    const hidden = await t.run(t.discord.command(manager.id, 'powitanie ustaw', { kanal: t.channels.transcripts.id }));
    expect(hidden.text).toContain('Nie masz w kanale');

    const silent = t.discord.addChannel('cisza', { overwrites: [{ id: t.discord.bot.id, type: 1, allow: '0', deny: P.SendMessages.toString() }] });
    expect((await t.run(t.discord.command(t.users.admin.id, 'powitanie ustaw', { kanal: silent.id }))).text).toContain('Botowi brakuje w kanale');
  });

  it('sprawdza uprawnienia jeszcze raz przy wysłaniu formularza', async () => {
    const t = await startScene();
    const role = t.discord.addRole('Zarząd', { permissions: P.ManageGuild, position: 35 });
    const manager = t.discord.addMember('Zarzad', [role]);
    const { modal } = await t.run(t.discord.command(manager.id, 'powitanie ustaw', { kanal: t.channels.general.id }));
    t.discord.setRoles(manager.id, []);
    if (!modal) throw new Error('Bot nie pokazał formularza');
    const outcome = await t.run(t.discord.submit(manager.id, modal, { 'Treść powitania': 'Hej' }, t.channels.general.id));
    expect(outcome.text).toContain('Zarządzanie serwerem');
    expect(t.ctx.settings.get(t.guildId, Welcome).channelId).toBeNull();
  });

  it('przy najeździe przestaje witać osobno i pisze najwyżej raz na minutę', async () => {
    const t = await startScene();
    await setWelcome(t, 'Hej {osoba}');
    for (let i = 0; i < 15; i++) t.discord.addMember(`Nowa${i}`);
    await t.settle();
    expect(greetings(t)).toHaveLength(11);
    expect(textOf(greetings(t)[10] as FakeMessage)).toContain('witamy wszystkich razem');

    t.advance(30_000);
    t.discord.addMember('Spozniona');
    await t.settle();
    expect(greetings(t)).toHaveLength(11);

    t.advance(2 * MINUTE);
    const calm = t.discord.addMember('Spokojna');
    await t.settle();
    expect(textOf(greetings(t).at(-1) as FakeMessage)).toBe(`Hej <@${calm.id}>`);
  });

  it('błąd wysyłki nie zostawia treści powitania w logach', async () => {
    const t = await startScene();
    await setWelcome(t, 'KANAREK {osoba}');
    t.discord.failNext('POST', /\/messages$/, 50_013);
    t.discord.addMember('Nowa');
    await t.settle();
    expect(t.logs.join('\n')).toContain('50013');
    expect(t.logs.join('\n')).not.toContain('KANAREK');
  });
});

describe('/autorola', () => {
  const rolesOf = (t: Scene, userId: string) => t.discord.guild.members.get(userId)?.roles;

  it('nadaje rolę nowym ludziom, a oczekującym dopiero po akceptacji regulaminu', async () => {
    const t = await startScene();
    const role = t.discord.addRole('Uczeń');
    const outcome = await t.run(t.discord.command(t.users.admin.id, 'autorola ustaw', { rola: role.id }));
    expect(outcome.isPrivate).toBe(true);
    expect(outcome.text).toContain(`<@&${role.id}>`);

    const nowa = t.discord.addMember('Nowa');
    const bot = t.discord.addMember('InnyBot', [], { bot: true });
    const waiting = t.discord.addMember('Czeka', [], { pending: true });
    await t.settle();
    expect(rolesOf(t, nowa.id)).toEqual([role.id]);
    expect(rolesOf(t, bot.id)).toEqual([]);
    expect(rolesOf(t, waiting.id)).toEqual([]);
    t.discord.acceptRules(waiting.id);
    await t.settle();
    expect(rolesOf(t, waiting.id)).toEqual([role.id]);

    await t.run(t.discord.command(t.users.admin.id, 'autorola wylacz'));
    const later = t.discord.addMember('Pozniej');
    await t.settle();
    expect(rolesOf(t, later.id)).toEqual([]);
  });

  it('po restarcie zauważa akceptację regulaminu przez osobę, której nie było w pamięci', async () => {
    const t = await startScene();
    const role = t.discord.addRole('Uczeń');
    await t.run(t.discord.command(t.users.admin.id, 'autorola ustaw', { rola: role.id }));
    const waiting = t.discord.addMember('Czeka', [], { pending: true });
    await t.settle();
    // Na dużym serwerze Discord przysyła przy połączeniu tylko część członków.
    const members = t.ctx.client.guilds.cache.get(t.guildId)?.members;
    members?.cache.delete(waiting.id);
    await t.bot.features.find((feature) => feature.name === 'community')?.onReady?.();
    expect(members?.cache.has(waiting.id)).toBe(true);
    t.discord.acceptRules(waiting.id);
    await t.settle();
    expect(rolesOf(t, waiting.id)).toEqual([role.id]);
  });

  it('odmawia bez uprawnień, przy roli ponad swoją i przy roli z uprawnieniami', async () => {
    const t = await startScene();
    const { ala, admin } = t.users;
    const role = t.discord.addRole('Uczeń');
    for (const [path, options] of [['autorola ustaw', { rola: role.id }], ['autorola wylacz', {}], ['autorola sprawdz', {}]] as const) {
      expect((await t.run(t.discord.command(ala.id, path, options, { force: true }))).text).toContain('Zarządzanie rolami');
    }
    const helper = t.discord.addMember('Pomocnik', [t.discord.addRole('Pomocnik', { permissions: P.ManageRoles, position: 10 })]);
    const high = t.discord.addRole('Wysoka', { position: 12 });
    expect((await t.run(t.discord.command(helper.id, 'autorola ustaw', { rola: high.id }))).text).toContain('co najmniej tak wysoko jak Twoja');

    const strong = t.discord.addRole('Silna', { permissions: P.ManageMessages });
    const aboveBot = t.discord.addRole('Ponad botem', { position: 60 });
    const opensLog = t.discord.addRole('Podglądacz');
    t.discord.addChannel('tajny', { overwrites: [{ id: opensLog.id, type: 0, allow: P.ManageChannels.toString(), deny: '0' }] });
    const refusals: [string, string][] = [
      [strong.id, 'Zarządzanie wiadomościami'],
      [t.roles.tickets.id, 'rola obsługi'],
      [t.guildId, '@everyone'],
      [opensLog.id, 'dodatkowe uprawnienia w kanale'],
    ];
    for (const [id, reason] of refusals) expect((await t.run(t.discord.command(admin.id, 'autorola ustaw', { rola: id }))).text).toContain(reason);
    expect((await t.run(t.discord.command(t.discord.guild.owner_id, 'autorola ustaw', { rola: aboveBot.id }))).text).toContain('nad rolą bota');
    expect(t.ctx.settings.get(t.guildId, Welcome).autoroleId).toBeNull();
  });

  it('przestaje nadawać rolę, która dostała uprawnienia, i ostrzega raz na godzinę', async () => {
    const t = await startScene();
    const role = t.discord.addRole('Uczeń');
    await t.run(t.discord.command(t.users.admin.id, 'autorola ustaw', { rola: role.id }));
    expect((await t.run(t.discord.command(t.users.admin.id, 'autorola sprawdz'))).text).toContain('Wszystko działa');

    t.discord.editRole(role.id, { permissions: P.BanMembers });
    const first = t.discord.addMember('Pierwsza');
    t.discord.addMember('Druga');
    expect(await eventCards(t)).toEqual([expect.stringContaining(`nie nadaje już roli <@&${role.id}>`)]);
    expect(rolesOf(t, first.id)).toEqual([]);
    const check = await t.run(t.discord.command(t.users.admin.id, 'autorola sprawdz'));
    expect(check.text).toContain('Banowanie członków');

    t.advance(HOUR + MINUTE);
    t.discord.addMember('Trzecia');
    expect(await eventCards(t)).toHaveLength(2);
  });

  it('sprawdz mówi, gdy roli nie ustawiono albo ją usunięto', async () => {
    const t = await startScene();
    const { admin } = t.users;
    expect((await t.run(t.discord.command(admin.id, 'autorola sprawdz'))).text).toContain('wyłączona');
    const role = t.discord.addRole('Uczeń');
    await t.run(t.discord.command(admin.id, 'autorola ustaw', { rola: role.id }));
    t.discord.deleteRole(role.id);
    expect((await t.run(t.discord.command(admin.id, 'autorola sprawdz'))).text).toContain('już nie ma na serwerze');
    t.discord.addMember('Nowa');
    await t.settle();
    expect(t.logs.join('\n')).not.toContain('Błąd w obsłudze zdarzenia');
  });

  it('nie zgłasza błędu, gdy ktoś od razu wyszedł', async () => {
    const t = await startScene();
    const role = t.discord.addRole('Uczeń');
    await t.run(t.discord.command(t.users.admin.id, 'autorola ustaw', { rola: role.id }));
    t.discord.failNext('PUT', /\/roles\/\d+$/, 10_007, { status: 404 });
    t.discord.addMember('Szybka');
    await t.settle();
    expect(t.logs.join('\n')).not.toContain('Błąd w obsłudze zdarzenia');
  });
});
