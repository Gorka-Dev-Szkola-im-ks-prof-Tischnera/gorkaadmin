import { OverwriteType, PermissionFlagsBits as P, PermissionsBitField } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { REQUIRED_PERMISSIONS } from '../src/core/permissions.js';
import { createCategory, listCategories } from '../src/features/tickets/categories.js';
import { Bindings, EventLog, General, Retention, Tickets } from '../src/settings/sections.js';
import { buttonsOf, textOf, type FakeChannel, type FakeDiscord, type FakeUser } from './support/fake-discord.js';
import { startBot, type TestBot } from './support/harness.js';
import { startScene, type Scene } from './support/scene.js';

const hiddenFromEveryone = (discord: FakeDiscord) => ({ id: discord.guild.id, type: OverwriteType.Role, allow: '0', deny: P.ViewChannel.toString() });
const botMayWrite = (discord: FakeDiscord) => ({ id: discord.bot.id, type: OverwriteType.Member, allow: (P.ViewChannel | P.SendMessages | P.AttachFiles).toString(), deny: '0' });

/** Świeży serwer: tylko administratorka, uczeń i to, co przygotuje `before`. */
async function startEmpty(before: (discord: FakeDiscord) => void = () => undefined) {
  const users = {} as { admin: FakeUser; uczen: FakeUser };
  const t = await startBot({
    before(discord) {
      users.admin = discord.addMember('Ada', [discord.addRole('Szefowie', { permissions: P.Administrator, position: 40 })]);
      users.uczen = discord.addMember('Ala');
      discord.addChannel('ogolny');
      before(discord);
    },
  });
  return { ...t, ...users };
}

const bindings = (t: TestBot) => t.ctx.settings.get(t.guildId, Bindings);
const named = (t: TestBot, name: string) => [...t.discord.guild.channels.values()].filter((channel) => channel.name === name);
const roleNames = (t: TestBot) => [...t.discord.guild.roles.values()].map((role) => role.name);
const created = (t: TestBot) => t.discord.requests.filter(({ method, path, status }) => method === 'POST' && /\/(channels|roles)$/.test(path) && status === 200).length;

/** `/konfiguracja start` i kliknięcie „Zrób to”. Wynik zastępuje plan w tej samej wiadomości. */
async function runSetup(t: TestBot, userId: string): Promise<string> {
  const plan = await t.run(t.discord.command(userId, 'konfiguracja start'));
  await t.run(t.discord.click(userId, plan.last, 'Zrób to'));
  return textOf(plan.last);
}

describe('/konfiguracja start', () => {
  it('na pustym serwerze najpierw pokazuje plan, a po zgodzie zakłada role i kanały', async () => {
    const t = await startEmpty();
    const plan = await t.run(t.discord.command(t.admin.id, 'konfiguracja start'));
    expect(plan.isPrivate).toBe(true);
    expect(plan.text).toContain('Rola „Moderator”: **utworzę**');
    expect(plan.text.match(/\*\*utworzę\*\*/g)).toHaveLength(9);
    expect(created(t)).toBe(0);

    await t.run(t.discord.click(t.admin.id, plan.last, 'Zrób to'));
    const result = textOf(plan.last);
    expect(result).toContain('Serwer jest skonfigurowany');
    expect(result.match(/\*\*zrobione\*\*/g)).toHaveLength(9);
    expect(result).toContain('/ustawienia kontakt');
    expect(result).toContain('nie pozwala banować');
    expect(buttonsOf(plan.last)).toEqual([]);

    const role = (id: string | null) => t.discord.guild.roles.get(id ?? '');
    expect(role(bindings(t).moderatorRoleId)).toMatchObject({ name: 'Moderator', permissions: (P.ModerateMembers | P.KickMembers | P.ManageMessages).toString() });
    expect(role(bindings(t).ticketRoleId)).toMatchObject({ name: 'Obsługa ticketów', permissions: '0' });
    expect(role(bindings(t).trustedRoleId)).toMatchObject({ name: 'Osoba zaufana', permissions: '0' });
    expect(Object.entries(bindings(t)).filter(([, value]) => value === null)).toEqual([['verifiedRoleId', null]]);
  });

  it('prywatne kanały widzi tylko właściwa rola, a na kanale pomocy pisze tylko bot', async () => {
    const t = await startEmpty();
    await runSetup(t, t.admin.id);
    const { moderatorRoleId, ticketRoleId } = bindings(t);
    const moderator = t.discord.addMember('Marta', [t.discord.guild.roles.get(moderatorRoleId ?? '')!]);
    const obsluga = t.discord.addMember('Ola', [t.discord.guild.roles.get(ticketRoleId ?? '')!]);
    const viewers = (name: string) =>
      Object.entries({ uczen: t.uczen, moderator, obsluga }).filter(([, user]) => t.discord.can(user.id, P.ViewChannel, t.discord.channelByName(name).id)).map(([who]) => who);

    expect(viewers('log-moderacji')).toEqual(['moderator']);
    expect(viewers('log-zdarzen')).toEqual(['moderator']);
    expect(viewers('transkrypty')).toEqual(['obsluga']);
    expect(viewers('Tickety')).toEqual([]);
    expect(viewers('Administracja')).toEqual([]);
    expect(viewers('pomoc')).toEqual(['uczen', 'moderator', 'obsluga']);

    const canWrite = (user: { id: string }, name: string) => t.discord.can(user.id, P.SendMessages, t.discord.channelByName(name).id);
    expect(canWrite(moderator, 'log-moderacji')).toBe(false);
    expect(canWrite(t.uczen, 'pomoc')).toBe(false);
    for (const name of ['log-moderacji', 'log-zdarzen', 'transkrypty', 'pomoc']) expect(canWrite(t.discord.bot, name)).toBe(true);
    for (const name of ['log-moderacji', 'log-zdarzen', 'transkrypty']) expect(t.discord.channelByName(name).parent_id).toBe(t.discord.channelByName('Administracja').id);

    // Uprawnienia są już w żądaniu, które zakłada kanał, więc nie ma chwili, gdy dziennik jest publiczny.
    const requests = t.discord.requests.filter(({ method, path }) => method === 'POST' && path.endsWith('/channels'));
    expect(requests).toHaveLength(6);
    for (const { body } of requests) {
      const list = (body as FakeChannel).permission_overwrites ?? [];
      expect(list.map(({ id }) => id)).toEqual(expect.arrayContaining([t.guildId, t.discord.bot.id]));
      for (const { allow, deny } of list) expect((BigInt(allow) | BigInt(deny)) & P.ManageRoles).toBe(0n);
    }
    expect(t.discord.requests.some(({ path }) => path.includes('/permissions/'))).toBe(false);
  });

  it('drugi raz niczego nie zmienia, nawet po zmianie nazw', async () => {
    const t = await startEmpty();
    t.ctx.settings.update(t.guildId, General, { contact: 'sala 12' });
    await runSetup(t, t.admin.id);
    expect(t.discord.messagesIn(bindings(t).ticketPanelChannelId ?? '')).toHaveLength(1);
    expect(listCategories(t.ctx.db, t.guildId).some((category) => category.confidential)).toBe(true);
    t.discord.channelByName('log-moderacji').name = 'sprawy-kar';
    const before = { requests: t.discord.requests.filter(({ method }) => method !== 'GET').length, bindings: bindings(t) };

    const again = await t.run(t.discord.command(t.admin.id, 'konfiguracja start'));
    expect(again.text).toContain('Nie mam teraz nic do zrobienia');
    expect(again.text.match(/\*\*już jest\*\*/g)).toHaveLength(9);
    expect(buttonsOf(again.last)).toEqual([]);
    expect(bindings(t)).toEqual(before.bindings);
    // Tylko odroczenie i odpowiedź na polecenie.
    expect(t.discord.requests.filter(({ method }) => method !== 'GET')).toHaveLength(before.requests + 2);
  });

  it('usunięty ręcznie panel wysyła od nowa', async () => {
    const t = await startEmpty();
    t.ctx.settings.update(t.guildId, General, { contact: 'sala 12' });
    await runSetup(t, t.admin.id);
    const panelId = bindings(t).ticketPanelChannelId ?? '';
    t.discord.messagesIn(panelId).length = 0;
    expect(await runSetup(t, t.admin.id)).toContain('Panel ticketów: **zrobione**');
    expect(t.discord.messagesIn(panelId)).toHaveLength(1);
  });

  it('po błędzie w połowie robi resztę, a następnym razem dokańcza bez powtórek', async () => {
    const t = await startEmpty();
    t.ctx.settings.update(t.guildId, General, { contact: 'sala 12' });
    // Pierwszy zakładany kanał to kategoria „Tickety”.
    t.discord.failNext('POST', /\/guilds\/\d+\/channels$/, 30_013, { status: 400 });
    const first = await runSetup(t, t.admin.id);
    expect(first).toContain('Nie wszystko się udało');
    expect(first).toContain('Kategoria „Tickety”: **problem**. Serwer ma już maksymalną liczbę kanałów');
    expect(first).toContain('Panel ticketów: **problem**. Czeka na: Kategoria „Tickety”.');
    expect(first).toContain('Kanał „transkrypty”: **zrobione**');
    expect(bindings(t)).toMatchObject({ ticketParentId: null, transcriptChannelId: t.discord.channelByName('transkrypty').id });

    const before = created(t);
    const second = await runSetup(t, t.admin.id);
    expect(second).toContain('Serwer jest skonfigurowany');
    expect(created(t)).toBe(before + 1);
    for (const name of ['Tickety', 'pomoc', 'Administracja', 'log-moderacji', 'log-zdarzen', 'transkrypty']) expect(named(t, name)).toHaveLength(1);
  });

  it('gdy nie powstanie rola, nie zakłada dziennika, którego nikt by nie widział', async () => {
    const t = await startEmpty();
    t.discord.failNext('POST', /\/roles$/, 50_013);
    const result = await runSetup(t, t.admin.id);
    expect(result).toContain('Rola „Moderator”: **problem**');
    expect(result).toContain('Kanał „log-moderacji”: **problem**. Czeka na: Rola „Moderator”.');
    expect(named(t, 'log-moderacji')).toEqual([]);
    expect(named(t, 'transkrypty')).toHaveLength(1);
  });

  it('publicznego kanału o tej samej nazwie nie bierze na dziennik, a prywatny przejmuje', async () => {
    const t = await startEmpty((discord) => {
      discord.addChannel('log-moderacji');
      discord.addChannel('transkrypty', { overwrites: [hiddenFromEveryone(discord), botMayWrite(discord)] });
      discord.addChannel('pomoc');
    });
    const [open] = named(t, 'log-moderacji');
    const [own] = named(t, 'transkrypty');
    const [help] = named(t, 'pomoc');
    const plan = await t.run(t.discord.command(t.admin.id, 'konfiguracja start'));
    expect(plan.text).toContain('Kanał „log-moderacji”: **utworzę** (osobny');
    expect(plan.text).toContain(`Kanał „transkrypty”: **przejmę istniejący** (<#${own?.id}>`);
    expect(plan.text).toContain(`Kanał „pomoc”: **przejmę istniejący** (<#${help?.id}>`);

    await t.run(t.discord.click(t.admin.id, plan.last, 'Zrób to'));
    expect(named(t, 'log-moderacji')).toHaveLength(2);
    expect(bindings(t).caseLogChannelId).not.toBe(open?.id);
    expect(t.discord.can(t.uczen.id, P.ViewChannel, bindings(t).caseLogChannelId ?? '')).toBe(false);
    expect(bindings(t)).toMatchObject({ transcriptChannelId: own?.id, ticketPanelChannelId: help?.id });
    expect(own?.permission_overwrites).toHaveLength(2);
  });

  it('nie zgaduje, gdy pasują dwa kanały', async () => {
    const t = await startEmpty((discord) => {
      discord.addChannel('pomoc');
      discord.addChannel('pomoc');
    });
    const ids = named(t, 'pomoc').map((channel) => channel.id);
    await runSetup(t, t.admin.id);
    expect(ids).not.toContain(bindings(t).ticketPanelChannelId);
  });

  it('roli o tej samej nazwie nie przejmuje, dopóki administrator jej nie wskaże', async () => {
    const t = await startEmpty((discord) => {
      discord.addRole('moderator', { permissions: P.BanMembers, position: 10 });
    });
    const [existing] = [...t.discord.guild.roles.values()].filter((role) => role.name === 'moderator');
    const first = await runSetup(t, t.admin.id);
    expect(first).toContain('/ustawienia rola rodzaj:moderator');
    expect(first).toContain('Kanał „log-zdarzen”: **problem**. Czeka na: Rola „Moderator”.');
    expect(roleNames(t)).not.toContain('Moderator');
    expect(bindings(t).moderatorRoleId).toBeNull();

    const bound = await t.run(t.discord.command(t.admin.id, 'ustawienia rola', { rodzaj: 'moderator', rola: existing?.id ?? '' }));
    expect(bound.text).toContain('/konfiguracja start');
    expect(await runSetup(t, t.admin.id)).toContain('Serwer jest skonfigurowany');
    expect(existing?.permissions).toBe(P.BanMembers.toString());
    expect(t.discord.channelByName('log-moderacji').permission_overwrites?.map(({ id }) => id)).toContain(existing?.id);
  });

  it('kanału, którego bot nie widzi, nie uznaje za usunięty', async () => {
    const t = await startScene({
      before(discord) {
        discord.channelByName('log-moderacji').permission_overwrites = [hiddenFromEveryone(discord)];
        discord.addChannel('tajne', { overwrites: [hiddenFromEveryone(discord)] });
      },
    });
    const plan = await t.run(t.discord.command(t.users.admin.id, 'konfiguracja start'));
    expect(plan.text).toContain(`Kanał „log-moderacji”: **problem**. Kanał <#${t.channels.caseLog.id}> istnieje, ale bot go nie widzi`);
    expect(plan.text).toContain(`Bot nie widzi kanałów: <#${t.discord.channelByName('tajne').id}>.`);
    await t.run(t.discord.click(t.users.admin.id, plan.last, 'Zrób to'));
    expect(named(t, 'log-moderacji')).toHaveLength(1);
  });

  it('nie zaczyna, gdy botowi brakuje uprawnień', async () => {
    const t = await startEmpty((discord) => discord.setBotPermissions(P.ManageRoles | P.ManageChannels));
    const reply = await t.run(t.discord.command(t.admin.id, 'konfiguracja start'));
    expect(reply.text).toContain('Botowi brakuje uprawnień');
    expect(reply.text).toContain('„Banowanie członków”');
    expect(buttonsOf(reply.last)).toEqual([]);
  });

  it('odmawia osobie bez uprawnień administratora, także po podrobionym kliknięciu', async () => {
    const t = await startEmpty((discord) => discord.addRole('Zarząd', { permissions: P.ManageGuild | P.ManageRoles, position: 20 }));
    const zarzad = [...t.discord.guild.roles.values()].find((role) => role.name === 'Zarząd')!;
    t.discord.setRoles(t.uczen.id, [zarzad]);
    for (const path of ['konfiguracja start', 'konfiguracja sprawdz']) {
      const reply = await t.run(t.discord.command(t.uczen.id, path, {}, { force: true }));
      expect(reply.isPrivate).toBe(true);
      expect(reply.text).toContain('„Administrator”');
    }
    for (const id of ['ga1:setup.run', 'ga1:setup.cancel']) {
      const reply = await t.run(t.discord.forgeClick(t.uczen.id, id, t.discord.channelByName('ogolny').id));
      expect(reply.text).toContain('„Administrator”');
    }
    expect(created(t)).toBe(0);
  });

  it('przycisk sprawdza uprawnienia jeszcze raz i liczy plan od nowa', async () => {
    const t = await startEmpty();
    const szefowie = [...t.discord.guild.roles.values()].find((role) => role.name === 'Szefowie')!;
    const plan = await t.run(t.discord.command(t.admin.id, 'konfiguracja start'));
    t.discord.setRoles(t.admin.id, []);
    const refused = await t.run(t.discord.click(t.admin.id, plan.last, 'Zrób to'));
    expect(refused.text).toContain('„Administrator”');
    expect(created(t)).toBe(0);

    // Między planem a kliknięciem ktoś założył rolę ręcznie.
    t.discord.setRoles(t.admin.id, [szefowie]);
    t.discord.addRole('Osoba zaufana');
    await t.run(t.discord.click(t.admin.id, plan.last, 'Zrób to'));
    expect(textOf(plan.last)).toContain('Rola „Osoba zaufana”: **problem**');
    expect(roleNames(t).filter((name) => name === 'Osoba zaufana')).toHaveLength(1);
  });

  it('dwa kliknięcia naraz zakładają wszystko raz', async () => {
    const t = await startEmpty();
    const plan = await t.run(t.discord.command(t.admin.id, 'konfiguracja start'));
    t.discord.click(t.admin.id, plan.last, 'Zrób to');
    t.discord.click(t.admin.id, plan.last, 'Zrób to');
    await t.settle();
    expect(created(t)).toBe(9);
    expect(textOf(plan.last)).toContain('Serwer jest skonfigurowany');
  });

  it('„Anuluj” niczego nie zmienia', async () => {
    const t = await startEmpty();
    const plan = await t.run(t.discord.command(t.admin.id, 'konfiguracja start'));
    await t.run(t.discord.click(t.admin.id, plan.last, 'Anuluj'));
    expect(textOf(plan.last)).toBe('Anulowano. Niczego nie zmieniłem.');
    expect(created(t)).toBe(0);
  });
});

describe('/konfiguracja sprawdz', () => {
  const check = (t: Scene) => t.run(t.discord.command(t.users.admin.id, 'konfiguracja sprawdz'));

  it('na zdrowym serwerze nie ma nic do poprawienia', async () => {
    const t = await startScene();
    await runSetup(t, t.users.admin.id);
    const reply = await check(t);
    expect(reply.isPrivate).toBe(true);
    expect(reply.text).toContain('Wszystko działa');
    expect(reply.text).not.toMatch(/\*\*(błąd|uwaga)\*\*/);
    expect(buttonsOf(reply.last)[0]?.url).toContain(`client_id=${t.discord.bot.id}`);
  });

  it('wylicza, co jest zepsute i jak to naprawić', async () => {
    const t = await startScene({
      before(discord) {
        discord.mfaLevel = 1;
        discord.setBotPermissions(PermissionsBitField.resolve(REQUIRED_PERMISSIONS) & ~P.BanMembers);
        discord.channelByName('log-moderacji').permission_overwrites = [];
        discord.channelByName('log-zdarzen').permission_overwrites = [hiddenFromEveryone(discord)];
        discord.addMember('Szef', [discord.addRole('Ponad botem', { position: 60 })]);
        discord.addRole('Pusta rola nad botem', { position: 61 });
      },
    });
    const { db, settings } = t.ctx;
    settings.update(t.guildId, General, { contact: '' });
    settings.update(t.guildId, Bindings, { ticketPanelChannelId: null });
    t.discord.deleteRole(t.roles.tickets.id);
    t.discord.deleteChannel(t.channels.transcripts.id);
    await t.settle();
    const category = createCategory(db, { guildId: t.guildId, key: 'pomoc', label: 'Pomoc', description: null, emoji: null, roleId: null, confidential: false, questions: [] });
    const ticket = db.prepare(
      `INSERT INTO tickets (guild_id, number, category_id, status, opener_id, open_interaction_id, channel_id, rev, applied_rev, attempts, last_human_at, created_at)
       VALUES (?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, 1, 1)`,
    );
    ticket.run(t.guildId, 7, category.id, t.users.ala.id, 'i1', 'k1', 3, 2, 4);
    // Świeża zmiana, której bot jeszcze nie próbował wysłać, to nie kłopot.
    ticket.run(t.guildId, 8, category.id, t.users.olek.id, 'i2', 'k2', 3, 2, 0);
    const kase = db.prepare("INSERT INTO cases (guild_id, number, type, state, target_id, moderator_id, reason, created_at) VALUES (?, ?, 'kick', 'unknown', ?, ?, 'x', ?)");
    kase.run(t.guildId, 4, t.users.ala.id, t.users.mod.id, Date.now());
    kase.run('100000000000000000', 5, t.users.ala.id, t.users.mod.id, Date.now());
    // Po tygodniu bot już o niej nie przypomina.
    kase.run(t.guildId, 6, t.users.olek.id, t.users.mod.id, 1);

    const { text } = await check(t);
    const line = (part: string) => text.split('\n').find((item) => item.includes(part)) ?? `brak linii: ${part}`;
    expect(line('brakuje uprawnień')).toMatch(/błąd.*„Banowanie członków”/);
    expect(line('Nad rolą bota')).toContain('uwaga');
    expect(line('Nad rolą bota').match(/<@&/g)).toHaveLength(1);
    expect(line('dwuetapowej')).toContain('uwaga');
    expect(line('Ktoś usunął rolę')).toMatch(/błąd.*„Obsługa ticketów”.*rodzaj:obsluga-ticketow/);
    expect(line('Nie ustawiono miejsca „pomoc”')).toContain('/konfiguracja start');
    expect(line('„log-moderacji”')).toMatch(/błąd.*widzą wszyscy/);
    expect(line('„log-zdarzen”')).toMatch(/błąd.*nie może pisać/);
    expect(line('„transkrypty”')).toMatch(/błąd.*już nie ma/);
    expect(line('kontaktu')).toContain('/ustawienia kontakt');
    expect(text).not.toContain('Nie ma panelu');
    expect(line('Kategoria „Pomoc”')).toContain('/tickety edytuj');
    expect(line('zmiany w ticketach')).toContain('#7.');
    expect(line('w trakcie kary')).toContain('Sprawy: #4.');
  });

  it('gdy brakuje tylko panelu, podaje polecenie, które go wyśle', async () => {
    const t = await startScene();
    expect((await check(t)).text).toContain('**uwaga**: Nie ma panelu ticketów. Wyśle go `/konfiguracja start`.');
    await runSetup(t, t.users.admin.id);
    expect((await check(t)).text).toContain(`Panel ticketów jest na <#${t.channels.panel.id}>.`);
  });

  it('odradza uprawnienie administratora', async () => {
    const t = await startScene({ before: (discord) => discord.setBotPermissions(P.Administrator) });
    expect((await check(t)).text).toMatch(/\*\*uwaga\*\*: Bot ma uprawnienie „Administrator”/);
  });
});

describe('/ustawienia', () => {
  const set = (t: Scene, userId: string, name: string, options: Record<string, string | number | boolean> = {}) =>
    t.run(t.discord.command(userId, `ustawienia ${name}`, options, { force: true }));

  /** Osoba z „Zarządzaniem serwerem”, ale nie administrator. */
  async function startWithManager() {
    const t = await startScene();
    const manager = t.discord.addMember('Zosia', [t.discord.addRole('Zarząd', { permissions: P.ManageGuild, position: 28 })]);
    await t.settle();
    return { ...t, manager };
  }

  it('bez „Zarządzania serwerem” nie pokazuje ani nie zmienia niczego', async () => {
    const t = await startScene();
    const before = bindings(t);
    const attempts: [string, Record<string, string | boolean | number>][] = [
      ['pokaz', {}],
      ['kanal', { rodzaj: 'sprawy', kanal: t.channels.eventLog.id }],
      ['rola', { rodzaj: 'moderator', rola: t.roles.tickets.id }],
      ['kontakt', { tekst: 'ja' }],
      ['zdarzenia', { rodzaj: 'czlonkowie', wlaczone: true }],
      ['tickety', { limit: 5 }],
      ['dane', { 'sprawy-dni': 30 }],
    ];
    for (const [name, options] of attempts) {
      const reply = await set(t, t.users.mod.id, name, options);
      expect(reply.isPrivate).toBe(true);
      expect(reply.text).toBe('Potrzebujesz do tego uprawnienia „Zarządzanie serwerem”.');
    }
    const forged = await t.run(t.discord.forgeClick(t.users.ala.id, 'ga1:setup.panel', t.channels.general.id));
    expect(forged.text).toContain('„Zarządzanie serwerem”');
    expect(bindings(t)).toEqual(before);
    expect(t.discord.messagesIn(t.channels.panel.id)).toEqual([]);
  });

  it('uprawnienie nadane tylko w jednym kanale nie wystarcza', async () => {
    const t = await startScene();
    t.channels.general.permission_overwrites = [{ id: t.users.ala.id, type: OverwriteType.Member, allow: P.ManageGuild.toString(), deny: '0' }];
    const reply = await t.run(t.discord.command(t.users.ala.id, 'ustawienia pokaz', {}, { channelId: t.channels.general.id, force: true }));
    expect(reply.text).toContain('„Zarządzanie serwerem”');
  });

  it('pokaz: wypisuje ustawienia i zauważa usunięte rzeczy', async () => {
    const t = await startWithManager();
    t.discord.deleteChannel(t.channels.eventLog.id);
    t.ctx.settings.update(t.guildId, Bindings, { trustedRoleId: null });
    await t.settle();
    const { text, isPrivate } = await set(t, t.manager.id, 'pokaz');
    expect(isPrivate).toBe(true);
    expect(text).toContain(`Moderator: <@&${t.roles.moderator.id}>`);
    expect(text).toContain('Osoba zaufana: nie ustawiono');
    expect(text).toContain('log-zdarzen: kanał usunięty');
    expect(text).toContain('sekretariat, parter');
    expect(text).toContain('Ile dni trzymać ostrzeżenia i kary: **180**');
  });

  it('kanal: przyjmuje prywatny, odrzuca publiczny i niedostępny dla bota', async () => {
    const t = await startWithManager();
    const change = (kanal: string, who = t.users.admin.id) => set(t, who, 'kanal', { rodzaj: 'transkrypty', kanal });
    expect((await change(t.channels.general.id)).text).toContain('widzą wszyscy');
    const locked = t.discord.addChannel('zamkniety', { overwrites: [hiddenFromEveryone(t.discord)] });
    await t.settle();
    expect((await change(locked.id)).text).toContain('Bot nie może pisać');
    expect(bindings(t).transcriptChannelId).toBe(t.channels.transcripts.id);

    // Inaczej osoba bez dostępu do ticketów skierowałaby rozmowy na własny kanał.
    expect((await change(t.channels.eventLog.id, t.manager.id)).text).toContain('„Administrator”');
    expect((await set(t, t.manager.id, 'kanal', { rodzaj: 'sprawy', kanal: t.channels.eventLog.id })).text).toContain('Nie masz w kanale');
    expect((await set(t, t.manager.id, 'rola', { rodzaj: 'obsluga-ticketow', rola: t.discord.addRole('Klub', { position: 2 }).id })).text).toContain('„Administrator”');
    expect(bindings(t)).toMatchObject({ transcriptChannelId: t.channels.transcripts.id, caseLogChannelId: t.channels.caseLog.id, ticketRoleId: t.roles.tickets.id });

    expect((await change(t.channels.eventLog.id)).text).toContain('zapisy zamkniętych ticketów');
    expect(bindings(t).transcriptChannelId).toBe(t.channels.eventLog.id);
  });

  it('rola: odrzuca @everyone, rolę bota, wyższą i równą', async () => {
    const t = await startWithManager();
    const change = (rodzaj: string, rola: string, who = t.manager.id) => set(t, who, 'rola', { rodzaj, rola });
    const own = t.discord.guild.members.get(t.manager.id)?.roles[0] ?? '';
    expect((await change('moderator', t.guildId)).text).toContain('mają wszyscy');
    expect((await change('moderator', t.discord.addRole('Inny bot', { managed: true, position: 2 }).id)).text).toContain('zarządza Discord');
    expect((await change('moderator', t.roles.moderator.id)).text).toContain('stoi co najmniej tak wysoko');
    expect((await change('moderator', own)).text).toContain('stoi co najmniej tak wysoko');
    expect(bindings(t).moderatorRoleId).toBe(t.roles.moderator.id);

    const nizsza = t.discord.addRole('Pomocnicy', { position: 3 });
    expect((await change('moderator', nizsza.id)).text).toContain(`<@&${nizsza.id}>`);
    expect(bindings(t).moderatorRoleId).toBe(nizsza.id);
    // Właściciel może wskazać każdą rolę, choć sam nie ma żadnej.
    await change('moderator', t.roles.admin.id, t.discord.guild.owner_id);
    expect(bindings(t).moderatorRoleId).toBe(t.roles.admin.id);
  });

  it('rola: osobę zaufaną wskazuje tylko administrator i nie może to być zwykła obsługa', async () => {
    const t = await startWithManager();
    createCategory(t.ctx.db, { guildId: t.guildId, key: 'prywatne', label: 'Prywatne', description: null, emoji: null, roleId: t.roles.trusted.id, confidential: true, questions: [] });
    const pedagog = t.discord.addRole('Pedagog', { position: 3 });
    expect((await set(t, t.manager.id, 'rola', { rodzaj: 'zaufana', rola: pedagog.id })).text).toContain('„Administrator”');
    expect((await set(t, t.users.admin.id, 'rola', { rodzaj: 'zaufana', rola: t.roles.tickets.id })).text).toContain('osobne role');
    expect((await set(t, t.users.admin.id, 'rola', { rodzaj: 'obsluga-ticketow', rola: t.roles.trusted.id })).text).toContain('osobne role');
    expect(bindings(t)).toMatchObject({ trustedRoleId: t.roles.trusted.id, ticketRoleId: t.roles.tickets.id });

    const reply = await set(t, t.users.admin.id, 'rola', { rodzaj: 'zaufana', rola: pedagog.id });
    expect(reply.text).toContain('/tickety edytuj');
    expect(bindings(t).trustedRoleId).toBe(pedagog.id);
  });

  it('kontakt: zapisuje, proponuje panel, a wysłany panel odświeża', async () => {
    const t = await startWithManager();
    const reply = await set(t, t.manager.id, 'kontakt', { tekst: '  pani [Kanarek](https://x.pl)\n sala 12 ' });
    expect(t.ctx.settings.get(t.guildId, General).contact).toBe('pani [Kanarek](https://x.pl) sala 12');
    expect(reply.text).toContain('\\[Kanarek\\]');

    await t.run(t.discord.click(t.manager.id, reply.last, 'Wyślij panel'));
    expect(textOf(reply.last)).toContain(`<#${t.channels.panel.id}>`);
    expect(buttonsOf(reply.last)).toEqual([]);
    expect(t.discord.messagesIn(t.channels.panel.id)).toHaveLength(1);

    const second = await set(t, t.manager.id, 'kontakt', { tekst: 'sekretariat' });
    expect(second.text).toContain('Panel ticketów już go pokazuje');
    const [panel, ...others] = t.discord.messagesIn(t.channels.panel.id);
    expect(others).toEqual([]);
    expect(panel && textOf(panel)).toContain('sekretariat');
    expect(t.logs.join('')).not.toContain('Kanarek');
  });

  it('kontakt: dwa kliknięcia naraz wysyłają jeden panel, a pusty tekst jest odrzucony', async () => {
    const t = await startWithManager();
    expect((await set(t, t.manager.id, 'kontakt', { tekst: '\u200b ' })).text).toContain('Kontakt jest pusty');
    const reply = await set(t, t.manager.id, 'kontakt', { tekst: 'sala 12' });
    t.discord.click(t.manager.id, reply.last, 'Wyślij panel');
    t.discord.click(t.manager.id, reply.last, 'Wyślij panel');
    await t.settle();
    expect(t.discord.messagesIn(t.channels.panel.id)).toHaveLength(1);
  });

  it('kontakt: bez kanałów mówi, co zrobić najpierw', async () => {
    const t = await startWithManager();
    t.ctx.settings.update(t.guildId, Bindings, { ticketPanelChannelId: null });
    const reply = await set(t, t.manager.id, 'kontakt', { tekst: 'sala 12' });
    expect(reply.text).toContain('/konfiguracja start');
    expect(buttonsOf(reply.last)).toEqual([]);
    expect(t.ctx.settings.get(t.guildId, General).contact).toBe('sala 12');
  });

  it('kontakt: zostaje zapisany, nawet gdy Discord nie przyjmie panelu', async () => {
    const t = await startWithManager();
    const reply = await set(t, t.manager.id, 'kontakt', { tekst: 'sala 12' });
    await t.run(t.discord.click(t.manager.id, reply.last, 'Wyślij panel'));
    t.discord.failNext('PATCH', /\/channels\/\d+\/messages\/\d+$/, 50_013);
    const second = await set(t, t.manager.id, 'kontakt', { tekst: 'KANAREK' });
    expect(second.text).toContain('nie jest jeszcze gotowy');
    expect(t.ctx.settings.get(t.guildId, General).contact).toBe('KANAREK');
    expect(t.logs.join('')).toContain('50013');
    expect(t.logs.join('')).not.toContain('KANAREK');
  });

  it('zdarzenia: przy członkach mówi, co będzie zapisywane, i ostrzega o złym kanale', async () => {
    const t = await startWithManager();
    const on = await set(t, t.manager.id, 'zdarzenia', { rodzaj: 'czlonkowie', wlaczone: true });
    expect(on.text).toContain('każdą osobę, która wejdzie na serwer albo z niego wyjdzie');
    expect(on.text).toContain('30 dni');
    expect(t.ctx.settings.get(t.guildId, EventLog)).toEqual({ members: true, moderation: true, server: true });
    await set(t, t.manager.id, 'zdarzenia', { rodzaj: 'serwer', wlaczone: false });
    expect(t.ctx.settings.get(t.guildId, EventLog).server).toBe(false);

    t.ctx.settings.update(t.guildId, Bindings, { eventLogChannelId: null });
    expect((await set(t, t.manager.id, 'zdarzenia', { rodzaj: 'serwer', wlaczone: true })).text).toContain('nic nie trafi do dziennika');
  });

  it('tickety i dane: zmienia tylko podane liczby i pilnuje zakresów', async () => {
    const t = await startWithManager();
    expect((await set(t, t.manager.id, 'tickety')).text).toContain('co najmniej jedną opcję');
    const reply = await set(t, t.manager.id, 'tickety', { limit: 3, 'cisza-godziny': 0 });
    expect(reply.text).toContain('Ile ticketów naraz może mieć jedna osoba: **3**');
    expect(t.ctx.settings.get(t.guildId, Tickets)).toMatchObject({ maxPerUser: 3, inactivityHours: 0, graceHours: 24 });

    expect((await set(t, t.manager.id, 'dane', { 'sprawy-dni': 90 })).text).toContain('Krótszy czas');
    expect(t.ctx.settings.get(t.guildId, Retention)).toEqual({ ticketDays: 30, caseDays: 90, eventDays: 30 });
    // Zakres jest w definicji polecenia, więc Discord nie wyśle innej liczby.
    expect(() => t.discord.command(t.manager.id, 'ustawienia dane', { 'sprawy-dni': 366 })).toThrow('poza zakresem');
    expect(() => t.discord.command(t.manager.id, 'ustawienia tickety', { limit: 0 })).toThrow('poza zakresem');
  });
});

describe('/pomoc', () => {
  it('pokazuje każdemu tylko polecenia, których może użyć', async () => {
    const t = await startScene();
    t.ctx.settings.update(t.guildId, Tickets, { panelChannelId: t.channels.panel.id });
    const help = async (user: FakeUser) => t.run(t.discord.command(user.id, 'pomoc'));

    const pupil = await help(t.users.ala);
    expect(pupil.isPrivate).toBe(true);
    expect(pupil.text).toContain(`Otwórz ticket na kanale <#${t.channels.panel.id}>`);
    expect(pupil.text).toContain('/moje-dane');
    expect(pupil.text).toContain('`/info`');
    expect(pupil.text).toContain('-# serwer, osoba, bot');
    expect(pupil.text).not.toMatch(/Moderacja|Administracja|\/konfiguracja|\/ustawienia/);

    const admin = await help(t.users.admin);
    expect(admin.text).toContain('`/konfiguracja`');
    expect(admin.text).toContain('-# start, sprawdz');

    const moderator = await help(t.users.mod);
    const visible = t.ctx.commandList().filter((command) => t.discord.can(t.users.mod.id, BigInt(command.default_member_permissions ?? 0)));
    for (const { name } of visible) expect(moderator.text).toContain(`\`/${name}\``);
    expect(moderator.text).not.toContain('/konfiguracja');
  });

  it('bez panelu mówi, że ticketów jeszcze nie ma, i podaje kontakt', async () => {
    const t = await startScene();
    const { text } = await t.run(t.discord.command(t.users.ala.id, 'pomoc'));
    expect(text).toContain('nie wysłała panelu');
    expect(text).toContain('sekretariat, parter');
  });
});

describe('/info', () => {
  it('serwer: liczy tylko kanały, które widzi pytająca osoba', async () => {
    const t = await startScene();
    const pupil = await t.run(t.discord.command(t.users.ala.id, 'info serwer'));
    expect(pupil.isPrivate).toBe(true);
    expect(pupil.text).toContain('Kanały, które widzisz: 2');
    expect(pupil.text).toContain(`<@${t.discord.guild.owner_id}>`);
    expect((await t.run(t.discord.command(t.users.admin.id, 'info serwer'))).text).toContain('Kanały, które widzisz: 5');
  });

  it('osoba: pokazuje role od najwyższej, a o osobie spoza serwera nic nie mówi', async () => {
    const t = await startScene();
    t.discord.setRoles(t.users.mod.id, [t.roles.tickets, t.roles.moderator]);
    const known = await t.run(t.discord.command(t.users.ala.id, 'info osoba', { osoba: t.users.mod.id }));
    expect(known.isPrivate).toBe(true);
    expect(known.text).toContain(`Role: <@&${t.roles.moderator.id}> <@&${t.roles.tickets.id}>`);
    expect((await t.run(t.discord.command(t.users.ala.id, 'info osoba', { osoba: t.users.olek.id }))).text).toContain('Role: brak');
    const stranger = t.discord.addUser('Obcy');
    expect((await t.run(t.discord.command(t.users.ala.id, 'info osoba', { osoba: stranger.id }))).text).toBe('Tej osoby nie ma na serwerze.');
  });

  it('bot: podaje wersję i link do kodu', async () => {
    const t = await startScene();
    const reply = await t.run(t.discord.command(t.users.ala.id, 'info bot'));
    expect(reply.isPrivate).toBe(true);
    expect(reply.text).toMatch(/Wersja: \d+\.\d+\.\d+/);
    expect(buttonsOf(reply.last)[0]?.url).toBe('https://github.com/Gorka-Dev-Szkola-im-ks-prof-Tischnera/gorkaadmin');
  });
});
