/** Panele ról: /panel-rol i samodzielne wybieranie ról. */
import { ChannelType, ComponentType as C, PermissionFlagsBits as P } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { findPanel, listItems } from '../src/features/community/panel-store.js';
import { textOf, type FakeMessage, type FakeRole } from './support/fake-discord.js';
import { startScene, type Scene } from './support/scene.js';
import { walk } from './support/validate.js';

interface PanelScene extends Scene {
  panel: FakeRole[];
  /** Wysłana wiadomość z panelem. */
  message(): FakeMessage;
}

const NAME = 'Zainteresowania';

/** Serwer z wysłanym panelem, na którym są podane role. */
async function startWithPanel(names: string[], tryb: 'wiele' | 'jedna' = 'wiele'): Promise<PanelScene> {
  const t = await startScene();
  const admin = t.users.admin.id;
  const panel = names.map((name) => t.discord.addRole(name));
  await t.run(t.discord.command(admin, 'panel-rol utworz', { nazwa: NAME, tryb }));
  for (const role of panel) await t.run(t.discord.command(admin, 'panel-rol dodaj', { panel: NAME, rola: role.id }));
  await t.run(t.discord.command(admin, 'panel-rol opublikuj', { panel: NAME, kanal: t.channels.general.id }));
  const message = () => {
    const last = t.discord.messagesIn(t.channels.general.id).at(-1);
    if (!last) throw new Error('Panel nie został wysłany');
    return last;
  };
  return { ...t, panel, message };
}

const rolesOf = (t: Scene, userId: string) => t.discord.guild.members.get(userId)?.roles ?? [];
const listIn = (message: FakeMessage) => [...walk(message.components)].find((component) => component.type === C.StringSelect);
const ids = (roles: FakeRole[]) => roles.map((role) => role.id);

/** Klika „Wybierz role” i zaznacza na liście dokładnie te role. */
async function choose(t: PanelScene, userId: string, roles: FakeRole[]) {
  const opened = await t.run(t.discord.click(userId, t.message(), 'Wybierz role'));
  return t.run(t.discord.select(userId, opened.last, ids(roles)));
}

describe('wybieranie ról', () => {
  it('pokazuje panel publicznie, a listę z obecnymi rolami prywatnie', async () => {
    const t = await startWithPanel(['Szachy', 'Robotyka']);
    const [szachy, robotyka] = t.panel as [FakeRole, FakeRole];
    const { ala } = t.users;
    expect(textOf(t.message())).toBe(`### ${NAME}\n<@&${szachy.id}>\n<@&${robotyka.id}>\n[Wybierz role]`);

    t.discord.setRoles(ala.id, [szachy]);
    const opened = await t.run(t.discord.click(ala.id, t.message(), 'Wybierz role'));
    expect(opened.isPrivate).toBe(true);
    const list = listIn(opened.last);
    expect(list).toMatchObject({ min_values: 0, max_values: 2 });
    expect(list?.options?.map((option) => [option.label, option.default])).toEqual([['Szachy', true], ['Robotyka', false]]);
  });

  it('zmienia tylko role z panelu, a resztę zostawia', async () => {
    const t = await startWithPanel(['Szachy', 'Robotyka', 'Teatr']);
    const [szachy, robotyka, teatr] = t.panel as [FakeRole, FakeRole, FakeRole];
    const { ala } = t.users;
    const other = t.discord.addRole('Klasa 1a');
    t.discord.setRoles(ala.id, [other, szachy, teatr]);
    const outcome = await choose(t, ala.id, [robotyka, teatr]);
    expect(new Set(rolesOf(t, ala.id))).toEqual(new Set(ids([other, robotyka, teatr])));
    expect(outcome.text).toContain(`Masz teraz: <@&${robotyka.id}>`);
    expect(outcome.text).toContain(`Nie masz już: <@&${szachy.id}>`);
    expect(t.discord.requests.some((request) => request.method === 'PATCH' && request.path.includes('/members/'))).toBe(false);

    expect((await choose(t, ala.id, [robotyka, teatr])).text).toContain('Nic się nie zmieniło');
    await choose(t, ala.id, []);
    expect(rolesOf(t, ala.id)).toEqual([other.id]);
  });

  it('w trybie „jedna” zamienia rolę i nie przyjmuje dwóch naraz', async () => {
    const t = await startWithPanel(['Czerwoni', 'Niebiescy'], 'jedna');
    const [red, blue] = t.panel as [FakeRole, FakeRole];
    const { ala, olek } = t.users;
    await choose(t, ala.id, [red]);
    await choose(t, ala.id, [blue]);
    expect(rolesOf(t, ala.id)).toEqual([blue.id]);
    expect((await choose(t, ala.id, [red, blue])).text).toContain('tylko jedną rolę');
    expect(rolesOf(t, ala.id)).toEqual([blue.id]);

    // Ktoś nadał ręcznie obie. Dwie zaznaczone opcje przy limicie 1 to błąd po stronie Discorda.
    t.discord.setRoles(olek.id, [red, blue]);
    const opened = await t.run(t.discord.click(olek.id, t.message(), 'Wybierz role'));
    expect(listIn(opened.last)?.max_values).toBe(1);
    expect(listIn(opened.last)?.options?.filter((option) => option.default)).toHaveLength(1);
  });

  it('ignoruje podrobione ID roli spoza panelu', async () => {
    const t = await startWithPanel(['Szachy']);
    const { ala } = t.users;
    const opened = await t.run(t.discord.click(ala.id, t.message(), 'Wybierz role'));
    listIn(opened.last)?.options?.push({ label: 'Administracja', value: t.roles.admin.id });
    const outcome = await t.run(t.discord.select(ala.id, opened.last, [t.roles.admin.id]));
    expect(outcome.text).toContain('Nic się nie zmieniło');
    expect(rolesOf(t, ala.id)).toEqual([]);
  });

  it('nie nadaje roli, która po dodaniu do panelu dostała uprawnienia', async () => {
    const t = await startWithPanel(['Szachy', 'Robotyka']);
    const [szachy, robotyka] = t.panel as [FakeRole, FakeRole];
    const { ala, admin } = t.users;
    const opened = await t.run(t.discord.click(ala.id, t.message(), 'Wybierz role'));
    t.discord.editRole(szachy.id, { permissions: P.ManageMessages });
    await t.settle();
    const outcome = await t.run(t.discord.select(ala.id, opened.last, ids([szachy, robotyka])));
    expect(outcome.text).toContain(`<@&${szachy.id}> jest teraz niedostępna`);
    expect(rolesOf(t, ala.id)).toEqual([]);
    await t.job('event-log');
    expect(t.discord.messagesIn(t.channels.eventLog.id).map(textOf).join()).toContain(`nie nadaje już roli <@&${szachy.id}>`);
    expect((await t.run(t.discord.command(admin.id, 'panel-rol lista'))).text).toContain('Zarządzanie wiadomościami');
    // Bezpieczną rolę dalej można wziąć.
    await choose(t, ala.id, [robotyka]);
    expect(rolesOf(t, ala.id)).toEqual([robotyka.id]);
  });

  it('działa, gdy rolę usunięto po otwarciu listy, i odświeża wysłany panel', async () => {
    const t = await startWithPanel(['Szachy', 'Robotyka']);
    const [szachy, robotyka] = t.panel as [FakeRole, FakeRole];
    const { ala } = t.users;
    const opened = await t.run(t.discord.click(ala.id, t.message(), 'Wybierz role'));
    t.discord.deleteRole(szachy.id);
    await t.settle();
    expect(textOf(t.message())).not.toContain(szachy.id);
    const outcome = await t.run(t.discord.select(ala.id, opened.last, ids([szachy, robotyka])));
    expect(outcome.text).toContain(`Masz teraz: <@&${robotyka.id}>`);

    t.discord.deleteRole(robotyka.id);
    await t.settle();
    expect(textOf(t.message())).toContain('Na razie nie ma tu żadnych ról');
    expect((await t.run(t.discord.click(ala.id, t.message(), 'Wybierz role'))).text).toContain('nie ma teraz żadnych ról');
  });

  it('nie zabiera roli dodanej do panelu już po otwarciu listy', async () => {
    const t = await startWithPanel(['Szachy']);
    const [szachy] = t.panel as [FakeRole];
    const { ala, admin } = t.users;
    const late = t.discord.addRole('Klasa 1a');
    t.discord.setRoles(ala.id, [late]);
    const opened = await t.run(t.discord.click(ala.id, t.message(), 'Wybierz role'));
    await t.run(t.discord.command(admin.id, 'panel-rol dodaj', { panel: NAME, rola: late.id }));
    await t.run(t.discord.select(ala.id, opened.last, [szachy.id]));
    expect(rolesOf(t, ala.id)).toEqual(ids([late, szachy]));
  });

  it('dwa szybkie wybory tej samej osoby wykonuje po kolei', async () => {
    const t = await startWithPanel(['Szachy', 'Robotyka']);
    const [szachy, robotyka] = t.panel as [FakeRole, FakeRole];
    const { ala } = t.users;
    const opened = await t.run(t.discord.click(ala.id, t.message(), 'Wybierz role'));
    t.discord.select(ala.id, opened.last, [szachy.id]);
    t.discord.select(ala.id, opened.last, [robotyka.id]);
    await t.settle();
    expect(rolesOf(t, ala.id)).toEqual([robotyka.id]);
  });

  it('błąd Discorda pokazuje zdaniem po polsku i zostawia starą rolę', async () => {
    const t = await startWithPanel(['Czerwoni', 'Niebiescy'], 'jedna');
    const [red, blue] = t.panel as [FakeRole, FakeRole];
    const { ala } = t.users;
    await choose(t, ala.id, [red]);
    t.discord.failNext('PUT', /\/roles\/\d+$/, 50_013);
    expect((await choose(t, ala.id, [blue])).text).toContain('Bot nie ma do tego uprawnień');
    expect(rolesOf(t, ala.id)).toEqual([red.id]);
  });

  it('stary przycisk usuniętego panelu i panel z innego serwera odpowiadają odmową', async () => {
    const t = await startWithPanel(['Szachy']);
    const { ala } = t.users;
    const stale = structuredClone(t.message());
    const { lastInsertRowid } = t.ctx.db.prepare("INSERT INTO role_panels (guild_id, name) VALUES ('1', 'Obcy')").run();
    expect((await t.run(t.discord.forgeClick(ala.id, `ga1:roles.open:${lastInsertRowid}`, t.channels.general.id))).text).toContain('Tego panelu już nie ma');
    expect((await t.run(t.discord.forgeClick(ala.id, 'ga1:roles.open:abc', t.channels.general.id))).text).toContain('Tego panelu już nie ma');

    const asked = await t.run(t.discord.command(t.users.admin.id, 'panel-rol usun', { panel: NAME }));
    await t.run(t.discord.click(t.users.admin.id, asked.last, 'Usuń panel'));
    expect((await t.run(t.discord.click(ala.id, stale, 'Wybierz role'))).text).toContain('Tego panelu już nie ma');
  });
});

describe('/panel-rol', () => {
  it('odmawia każdego podpolecenia bez „Zarządzania rolami”', async () => {
    const t = await startWithPanel(['Szachy']);
    const { ala } = t.users;
    const rola = t.panel[0]?.id ?? '';
    const calls: [string, Record<string, string>][] = [
      ['utworz', { nazwa: 'Inny' }],
      ['dodaj', { panel: NAME, rola }],
      ['odejmij', { panel: NAME, rola }],
      ['opublikuj', { panel: NAME }],
      ['usun', { panel: NAME }],
      ['lista', {}],
    ];
    for (const [sub, options] of calls) {
      expect((await t.run(t.discord.command(ala.id, `panel-rol ${sub}`, options, { force: true }))).text).toContain('Zarządzanie rolami');
    }
    const id = findPanel(t.ctx.db, t.guildId, NAME)?.id;
    expect((await t.run(t.discord.forgeClick(ala.id, `ga1:roles.delete:${id}`, t.channels.general.id))).text).toContain('Zarządzanie rolami');
    expect(findPanel(t.ctx.db, t.guildId, NAME)).toBeDefined();
    expect((await t.run(t.discord.autocomplete(ala.id, 'panel-rol usun', 'panel', ''))).choices).toEqual([]);
  });

  it('nie przyjmuje niebezpiecznej roli ani roli ponad osobą, która ją dodaje', async () => {
    const t = await startWithPanel([]);
    const { admin } = t.users;
    const add = (userId: string, rola: string) => t.run(t.discord.command(userId, 'panel-rol dodaj', { panel: NAME, rola }));
    const viewer = t.discord.addRole('Podglądacz');
    t.discord.addChannel('ticket-0001', { parentId: t.channels.ticketParent.id });
    const log = t.channels.eventLog;
    log.permission_overwrites?.push({ id: viewer.id, type: 0, allow: P.ViewChannel.toString(), deny: '0' });
    await t.ctx.client.guilds.cache.get(t.guildId)?.channels.cache.get(log.id)?.edit({ topic: 'odśwież' });

    expect((await add(admin.id, viewer.id)).text).toContain('otwiera prywatny kanał');
    expect((await add(admin.id, t.discord.addRole('Kasująca', { permissions: P.ManageMessages }).id)).text).toContain('Zarządzanie wiadomościami');
    expect((await add(admin.id, t.discord.addRole('Integracja', { managed: true }).id)).text).toContain('zarządza Discord');
    expect((await add(admin.id, t.roles.tickets.id)).text).toContain('rola obsługi');
    const helper = t.discord.addMember('Pomocnik', [t.discord.addRole('Pomocnik', { permissions: P.ManageRoles, position: 10 })]);
    expect((await add(helper.id, t.discord.addRole('Wysoka', { position: 12 }).id)).text).toContain('co najmniej tak wysoko jak Twoja');
    expect(listItems(t.ctx.db, t.guildId, findPanel(t.ctx.db, t.guildId, NAME)?.id ?? 0)).toEqual([]);
  });

  it('dodaje rolę z napisem i emoji, a potem ją zdejmuje, za każdym razem odświeżając panel', async () => {
    const t = await startWithPanel(['Szachy']);
    const { admin, ala } = t.users;
    const role = t.discord.addRole('Robotyka');
    const added = await t.run(t.discord.command(admin.id, 'panel-rol dodaj', { panel: NAME, rola: role.id, etykieta: '*Roboty*', emoji: '🤖' }));
    expect(added.isPrivate).toBe(true);
    expect(added.text).toContain('odświeżony');
    expect(textOf(t.message())).toContain(`🤖 <@&${role.id}> \\*Roboty\\*`);
    const opened = await t.run(t.discord.click(ala.id, t.message(), 'Wybierz role'));
    expect(listIn(opened.last)?.options?.[1]).toMatchObject({ label: '*Roboty*', emoji: { name: '🤖' } });

    expect((await t.run(t.discord.command(admin.id, 'panel-rol dodaj', { panel: NAME, rola: role.id }))).text).toContain('już jest na tym panelu');
    await t.run(t.discord.command(admin.id, 'panel-rol odejmij', { panel: NAME, rola: role.id }));
    expect(textOf(t.message())).not.toContain(role.id);
    expect((await t.run(t.discord.command(admin.id, 'panel-rol odejmij', { panel: NAME, rola: role.id }))).text).toContain('nie ma na tym panelu');
  });

  it.each(['abc', '1', '🤖🤖', '<:obce:123456789012345678>'])('nie przyjmuje %s jako emoji', async (emoji) => {
    const t = await startWithPanel(['Szachy']);
    const role = t.discord.addRole('Robotyka');
    expect((await t.run(t.discord.command(t.users.admin.id, 'panel-rol dodaj', { panel: NAME, rola: role.id, emoji }))).text).toContain('nie może użyć tego emoji');
  });

  it('mieści 25 ról i odmawia kolejnej', async () => {
    const t = await startWithPanel([]);
    const panelId = findPanel(t.ctx.db, t.guildId, NAME)?.id;
    const insert = t.ctx.db.prepare('INSERT INTO role_panel_items (panel_id, role_id, label, position) VALUES (?, ?, ?, ?)');
    for (let i = 1; i <= 24; i++) insert.run(panelId, t.discord.addRole(`Rola ${i}`).id, `Rola ${i}`, i);
    const { admin, ala } = t.users;
    const add = () => t.run(t.discord.command(admin.id, 'panel-rol dodaj', { panel: NAME, rola: t.discord.addRole('Ostatnia').id }));
    expect((await add()).text).toContain('jest na panelu');
    expect((await add()).text).toContain('najwyżej 25 ról');
    await t.run(t.discord.command(admin.id, 'panel-rol opublikuj', { panel: NAME, kanal: t.channels.general.id }));
    const opened = await t.run(t.discord.click(ala.id, t.message(), 'Wybierz role'));
    expect(listIn(opened.last)?.options).toHaveLength(25);
  });

  it('nie tworzy dwóch paneli o tej samej nazwie, nie zna zmyślonych i podpowiada istniejące', async () => {
    const t = await startWithPanel(['Szachy']);
    const { admin } = t.users;
    expect((await t.run(t.discord.command(admin.id, 'panel-rol utworz', { nazwa: ` ${NAME}` }))).text).toContain('już istnieje');
    expect((await t.run(t.discord.command(admin.id, 'panel-rol usun', { panel: '@everyone' }))).text).toContain('Nie ma panelu „\\@everyone”');
    await t.run(t.discord.command(admin.id, 'panel-rol utworz', { nazwa: 'Klasy', opis: 'Wybierz *swoją* klasę' }));
    expect((await t.run(t.discord.autocomplete(admin.id, 'panel-rol usun', 'panel', 'zain'))).choices).toEqual([{ name: NAME, value: NAME }]);
    expect((await t.run(t.discord.command(admin.id, 'panel-rol opublikuj', { panel: 'Klasy' }))).text).toContain('Ten panel jest pusty');
    const list = await t.run(t.discord.command(admin.id, 'panel-rol lista'));
    expect(list.text).toContain('**Klasy** (wiele ról, jeszcze niewysłany)');
    expect(list.text).toContain(`na kanale <#${t.channels.general.id}>`);
  });

  it('po ponownym wysłaniu zostawia tylko jedną wiadomość', async () => {
    const t = await startWithPanel(['Szachy']);
    const { admin } = t.users;
    await t.run(t.discord.command(admin.id, 'panel-rol opublikuj', { panel: NAME, kanal: t.channels.panel.id }));
    expect(t.discord.messagesIn(t.channels.general.id)).toEqual([]);
    expect(t.discord.messagesIn(t.channels.panel.id)).toHaveLength(1);
    expect(findPanel(t.ctx.db, t.guildId, NAME)?.channelId).toBe(t.channels.panel.id);
  });

  it('nie wysyła panelu na kanał, na którym ta osoba nie może pisać', async () => {
    const t = await startWithPanel(['Szachy']);
    const helper = t.discord.addMember('Pomocnik', [t.discord.addRole('Pomocnik', { permissions: P.ManageRoles, position: 10 })]);
    const outcome = await t.run(t.discord.command(helper.id, 'panel-rol opublikuj', { panel: NAME, kanal: t.channels.eventLog.id }));
    expect(outcome.text).toContain('Nie masz w kanale');
    expect(t.discord.messagesIn(t.channels.eventLog.id)).toEqual([]);
  });

  it('bez wybranego kanału wysyła panel tam, gdzie wpisano polecenie, ale tylko na kanał tekstowy', async () => {
    const t = await startWithPanel(['Szachy']);
    const { admin } = t.users;
    const voice = t.discord.addChannel('Pogaduchy', { type: ChannelType.GuildVoice });
    const refused = await t.run(t.discord.command(admin.id, 'panel-rol opublikuj', { panel: NAME }, { channelId: voice.id }));
    expect(refused.text).toContain('tylko na zwykły kanał tekstowy');
    await t.run(t.discord.command(admin.id, 'panel-rol opublikuj', { panel: NAME }, { channelId: t.channels.panel.id }));
    expect(t.discord.messagesIn(t.channels.panel.id)).toHaveLength(1);
  });

  it('gdy ktoś skasował wiadomość z panelem, zapomina o niej i mówi, co zrobić', async () => {
    const t = await startWithPanel(['Szachy']);
    const { admin } = t.users;
    t.discord.messages.set(t.channels.general.id, []);
    const outcome = await t.run(t.discord.command(admin.id, 'panel-rol dodaj', { panel: NAME, rola: t.discord.addRole('Robotyka').id }));
    expect(outcome.text).toContain('Wiadomości z panelem już nie ma');
    expect(findPanel(t.ctx.db, t.guildId, NAME)).toMatchObject({ channelId: null, messageId: null });
  });

  it('gdy bot stracił dostęp do kanału, zapisuje zmianę i mówi, że panel jest nieświeży', async () => {
    const t = await startWithPanel(['Szachy']);
    const role = t.discord.addRole('Robotyka');
    t.discord.failNext('PATCH', /\/messages\/\d+$/, 50_001);
    const outcome = await t.run(t.discord.command(t.users.admin.id, 'panel-rol dodaj', { panel: NAME, rola: role.id }));
    expect(outcome.text).toContain('Nie udało się jednak odświeżyć wysłanego panelu. Bot nie widzi tego kanału');
    const panel = findPanel(t.ctx.db, t.guildId, NAME);
    expect(panel?.messageId).not.toBeNull();
    expect(listItems(t.ctx.db, t.guildId, panel?.id ?? 0)).toHaveLength(2);
  });

  it('usuwa panel dopiero po potwierdzeniu, razem z wiadomością', async () => {
    const t = await startWithPanel(['Szachy']);
    const { admin } = t.users;
    const asked = await t.run(t.discord.command(admin.id, 'panel-rol usun', { panel: NAME }));
    expect(asked.text).toContain('nie da się cofnąć');
    expect(t.discord.messagesIn(t.channels.general.id)).toHaveLength(1);
    const button = structuredClone(asked.last);
    const done = await t.run(t.discord.click(admin.id, asked.last, 'Usuń panel'));
    expect(done.text).toContain('został usunięty');
    expect(t.discord.messagesIn(t.channels.general.id)).toEqual([]);
    expect(findPanel(t.ctx.db, t.guildId, NAME)).toBeUndefined();
    expect((await t.run(t.discord.click(admin.id, button, 'Usuń panel'))).text).toContain('Tego panelu już nie ma');
  });

  it('przy starcie sprząta role usunięte, gdy bot był wyłączony', async () => {
    const t = await startWithPanel(['Szachy']);
    const panelId = findPanel(t.ctx.db, t.guildId, NAME)?.id;
    t.ctx.db.prepare("INSERT INTO role_panel_items (panel_id, role_id, label, position) VALUES (?, '123456789012345678', 'Dawna', 9)").run(panelId);
    await t.bot.features.find((feature) => feature.name === 'community')?.onReady?.();
    expect(t.ctx.db.prepare('SELECT label FROM role_panel_items').pluck().all()).toEqual(['Szachy']);
  });
});

describe('zmiany na serwerze, gdy panel już wisi', () => {
  it('rolę, która przestała być bezpieczna, da się oddać i zamienić', async () => {
    const t = await startWithPanel(['Szachy', 'Robotyka'], 'jedna');
    const [szachy, robotyka] = t.panel as [FakeRole, FakeRole];
    t.discord.setRoles(t.users.ala.id, [szachy]);
    t.discord.editRole(szachy.id, { permissions: P.ManageMessages });
    await t.settle();
    await choose(t, t.users.ala.id, [robotyka]);
    expect(rolesOf(t, t.users.ala.id)).toEqual([robotyka.id]);
  });

  it('usunięte emoji nie psuje listy, a nowe działa od razu', async () => {
    const t = await startWithPanel(['Szachy']);
    const emoji = t.discord.addEmoji('pionek');
    const role = t.discord.addRole('Go');
    await t.settle();
    await t.run(t.discord.command(t.users.admin.id, 'panel-rol dodaj', { panel: NAME, rola: role.id, emoji: `<:pionek:${emoji.id}>` }));
    const options = async () => listIn((await t.run(t.discord.click(t.users.ala.id, t.message(), 'Wybierz role'))).last)?.options;
    expect((await options())?.[1]?.emoji).toMatchObject({ id: emoji.id });
    t.discord.removeEmoji(emoji.id);
    await t.settle();
    expect(await options()).toHaveLength(2);
    expect((await options())?.[1]?.emoji).toBeUndefined();
  });
});
