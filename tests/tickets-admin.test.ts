import { ComponentType, OverwriteType, PermissionFlagsBits as P } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { DAY } from '../src/core/time.js';
import { activeBlock } from '../src/features/tickets/blocks.js';
import { archiveCategory, createCategory, findCategory, getCategory, listCategories } from '../src/features/tickets/categories.js';
import { ensureDefaultCategories, refreshPanel } from '../src/features/tickets/panel.js';
import { Bindings, General, Tickets } from '../src/settings/sections.js';
import { textOf, type FakeMessage, type Outcome } from './support/fake-discord.js';
import { startScene, type Scene } from './support/scene.js';
import { walk } from './support/validate.js';

/** Serwer z domyślnymi kategoriami i osobą, która ma „Zarządzanie serwerem”, ale nie jest administratorem. */
async function startWithCategories() {
  const t = await startScene();
  ensureDefaultCategories(t.ctx, t.guildId);
  const manager = t.discord.addMember('Zosia', [t.discord.addRole('Zarząd', { permissions: P.ManageGuild, position: 35 })]);
  await t.settle();
  return { ...t, manager };
}

const run = (t: Scene, userId: string, path: string, options: Record<string, string | number | boolean> = {}): Promise<Outcome> =>
  t.run(t.discord.command(userId, path, options, { force: true }));
const labels = (t: Scene) => listCategories(t.ctx.db, t.guildId).map((category) => category.label);
const category = (t: Scene, key: string) => {
  const found = findCategory(t.ctx.db, t.guildId, key);
  if (!found) throw new Error(`Nie ma kategorii ${key}`);
  return found;
};
const panelIn = (t: Scene, channelId: string): FakeMessage => {
  const [panel, ...rest] = t.discord.messagesIn(channelId);
  if (!panel || rest.length) throw new Error(`Na kanale jest ${t.discord.messagesIn(channelId).length} wiadomości zamiast jednego panelu`);
  return panel;
};
const optionsOf = (panel: FakeMessage) => [...walk(panel.components)].find((component) => component.type === ComponentType.StringSelect)?.options ?? [];

describe('domyślne kategorie', () => {
  it('powstają raz, a poufna trafia do osoby zaufanej', async () => {
    const t = await startScene();
    expect(ensureDefaultCategories(t.ctx, t.guildId)).toBe(4);
    expect(ensureDefaultCategories(t.ctx, t.guildId)).toBe(0);
    expect(labels(t)).toEqual(['Pomoc z apką', 'Zgłoś błąd', 'Chcę dołączyć', 'Sprawa prywatna']);
    expect(category(t, 'sprawa-prywatna')).toMatchObject({ confidential: true, roleId: t.roles.trusted.id });
    expect(category(t, 'pomoc-z-apka')).toMatchObject({ confidential: false, roleId: null });
  });

  it('bez roli osoby zaufanej nie ma kategorii poufnej', async () => {
    const t = await startScene();
    t.ctx.settings.update(t.guildId, Bindings, { trustedRoleId: null });
    expect(ensureDefaultCategories(t.ctx, t.guildId)).toBe(3);
    expect(labels(t)).not.toContain('Sprawa prywatna');
  });
});

describe('/tickety panel', () => {
  it('wysyła panel na kanał z ustawień', async () => {
    const t = await startWithCategories();
    const reply = await run(t, t.manager.id, 'tickety panel');
    expect(reply.isPrivate).toBe(true);
    expect(reply.text).toContain(`<#${t.channels.panel.id}>`);

    const panel = panelIn(t, t.channels.panel.id);
    const text = textOf(panel);
    for (const part of ['Zgłoś błąd', 'Apka robi coś innego', 'sekretariat, parter', 'mają techniczną możliwość zobaczenia każdego kanału', '112', '116 111']) expect(text).toContain(part);
    expect(optionsOf(panel).map((option) => option.value)).toEqual(listCategories(t.ctx.db, t.guildId).map((item) => String(item.id)));
    expect(optionsOf(panel)[1]).toMatchObject({ label: 'Zgłoś błąd', emoji: { name: '🐞' } });
    expect(t.ctx.settings.get(t.guildId, Tickets)).toMatchObject({ panelChannelId: t.channels.panel.id, panelMessageId: panel.id });
  });

  it('na tym samym kanale odświeża wiadomość, a na innym przenosi panel', async () => {
    const t = await startWithCategories();
    await run(t, t.users.admin.id, 'tickety panel');
    const first = panelIn(t, t.channels.panel.id);
    t.ctx.settings.update(t.guildId, General, { contact: 'pokój 7' });
    await run(t, t.users.admin.id, 'tickety panel', { kanal: t.channels.panel.id });
    expect(panelIn(t, t.channels.panel.id).id).toBe(first.id);
    expect(textOf(first)).toContain('pokój 7');

    await run(t, t.users.admin.id, 'tickety panel', { kanal: t.channels.general.id });
    expect(t.discord.messagesIn(t.channels.panel.id)).toEqual([]);
    expect(t.ctx.settings.get(t.guildId, Tickets)).toMatchObject({ panelChannelId: t.channels.general.id, panelMessageId: panelIn(t, t.channels.general.id).id });
    expect(t.ctx.settings.get(t.guildId, Bindings).ticketPanelChannelId).toBe(t.channels.general.id);
  });

  it('dwa polecenia naraz zostawiają jeden panel', async () => {
    const t = await startWithCategories();
    t.discord.command(t.users.admin.id, 'tickety panel');
    await run(t, t.manager.id, 'tickety panel');
    expect(panelIn(t, t.channels.panel.id).id).toBe(t.ctx.settings.get(t.guildId, Tickets).panelMessageId);
  });

  it('wysyła panel od nowa, gdy ktoś usunął wiadomość', async () => {
    const t = await startWithCategories();
    await run(t, t.users.admin.id, 'tickety panel');
    const old = panelIn(t, t.channels.panel.id).id;
    t.discord.messagesIn(t.channels.panel.id).length = 0;
    const reply = await run(t, t.users.admin.id, 'tickety panel');
    expect(reply.text).toContain('Panel ticketów jest na kanale');
    expect(panelIn(t, t.channels.panel.id).id).not.toBe(old);
  });

  it('przenosi panel także wtedy, gdy starego nie da się usunąć', async () => {
    const t = await startWithCategories();
    await run(t, t.users.admin.id, 'tickety panel');
    t.discord.failNext('DELETE', /\/messages\/\d+$/, 50_001);
    const reply = await run(t, t.users.admin.id, 'tickety panel', { kanal: t.channels.general.id });
    expect(reply.text).toContain(`<#${t.channels.general.id}>`);
    expect(t.logs.join('')).toContain('Nie udało się usunąć starego panelu');
  });

  it('mówi, czego brakuje, zamiast wysłać zepsuty panel', async () => {
    const t = await startWithCategories();
    const refusal = async () => (await run(t, t.users.admin.id, 'tickety panel')).text;

    t.ctx.settings.update(t.guildId, General, { contact: '' });
    expect(await refusal()).toContain('/ustawienia kontakt');
    t.ctx.settings.update(t.guildId, General, { contact: 'sekretariat' });

    t.discord.deleteRole(t.roles.trusted.id);
    expect(await refusal()).toContain('„Sprawa prywatna” nie ma roli obsługi');

    for (const { id } of listCategories(t.ctx.db, t.guildId)) archiveCategory(t.ctx.db, t.guildId, id);
    expect(await refusal()).toContain('/tickety dodaj');

    t.ctx.settings.update(t.guildId, Bindings, { ticketPanelChannelId: null });
    expect(await refusal()).toContain('Podaj kanał');
    expect(t.discord.messagesIn(t.channels.panel.id)).toEqual([]);
  });

  it('nie pisze tam, gdzie nie może bot albo osoba wydająca polecenie', async () => {
    const t = await startWithCategories();
    const deny = (id: string, type: OverwriteType) => [{ id, type, allow: '0', deny: P.SendMessages.toString() }];
    const noBot = t.discord.addChannel('bez-bota', { overwrites: deny(t.discord.bot.id, OverwriteType.Member) });
    const noManager = t.discord.addChannel('bez-zosi', { overwrites: deny(t.manager.id, OverwriteType.Member) });
    await t.settle();
    expect((await run(t, t.manager.id, 'tickety panel', { kanal: noBot.id })).text).toContain('Bot nie może pisać');
    expect((await run(t, t.manager.id, 'tickety panel', { kanal: noManager.id })).text).toContain('Nie masz w kanale');
    expect([...t.discord.messagesIn(noBot.id), ...t.discord.messagesIn(noManager.id)]).toEqual([]);
  });

  it('mieści 25 kategorii o najdłuższych nazwach i opisach', async () => {
    const t = await startScene();
    for (let i = 0; i < 25; i++) {
      createCategory(t.ctx.db, { guildId: t.guildId, key: `k${i}`, label: `${i}`.padEnd(45, '*'), description: '_'.repeat(100), emoji: '🐞', roleId: null, confidential: false, questions: Array.from({ length: 4 }, () => ({ label: '*'.repeat(45), required: false })) });
    }
    await run(t, t.users.admin.id, 'tickety panel');
    expect(optionsOf(panelIn(t, t.channels.panel.id))).toHaveLength(25);

    const list = await run(t, t.users.admin.id, 'tickety kategorie');
    expect(list.replies).toHaveLength(5);
    expect(list.isPrivate).toBe(true);
    expect(list.text).toContain('24\\*');
    expect((await run(t, t.users.admin.id, 'tickety dodaj', { nazwa: 'Kolejna' })).text).toContain('najwyżej 25');
  });
});

describe('/tickety dla osób bez uprawnień', () => {
  it.each([
    ['tickety panel', {}],
    ['tickety kategorie', {}],
    ['tickety dodaj', { nazwa: 'Moja' }],
    ['tickety edytuj', { kategoria: 'zglos-blad', nazwa: 'Moja' }],
    ['tickety usun', { kategoria: 'zglos-blad' }],
    ['tickety pytania', { kategoria: 'zglos-blad' }],
  ])('/%s odmawia', async (path, options) => {
    const t = await startWithCategories();
    const before = labels(t);
    const reply = await run(t, t.users.mod.id, path, options);
    expect(reply.isPrivate).toBe(true);
    expect(reply.modal).toBeUndefined();
    expect(reply.text).toContain('„Zarządzanie serwerem”');
    expect(labels(t)).toEqual(before);
    expect(() => t.discord.command(t.users.mod.id, path, options)).toThrow('nie pokaże');
  });
});

describe('/tickety kategorie', () => {
  it('pokazuje rolę, poufność i pytania, a brak roli nazywa wprost', async () => {
    const t = await startWithCategories();
    t.ctx.settings.update(t.guildId, Bindings, { ticketRoleId: null });
    const { text } = await run(t, t.manager.id, 'tickety kategorie');
    expect(text).toContain('Sprawa prywatna (poufna)');
    expect(text).toContain(`<@&${t.roles.trusted.id}>`);
    expect(text).toContain('Obsługa: brak');
    expect(text).toContain('Jaki telefon albo przeglądarka? \\(opcjonalne\\)');
  });

  it('pustą listę zamienia na podpowiedź', async () => {
    const t = await startScene();
    expect((await run(t, t.users.admin.id, 'tickety kategorie')).text).toContain('/tickety dodaj');
  });
});

describe('/tickety dodaj', () => {
  it('dodaje kategorię i od razu odświeża panel', async () => {
    const t = await startWithCategories();
    await run(t, t.manager.id, 'tickety panel');
    const emoji = t.discord.addEmoji('serwer');
    const reply = await run(t, t.manager.id, 'tickety dodaj', { nazwa: 'Serwer  MC', opis: 'Sprawy serwera', emoji: `<:serwer:${emoji.id}>`, rola: t.roles.moderator.id });
    expect(reply.isPrivate).toBe(true);
    expect(reply.text).toContain('Dodano kategorię „Serwer MC”');
    expect(reply.text).toContain('Panel jest odświeżony');
    expect(category(t, 'serwer-mc')).toMatchObject({ description: 'Sprawy serwera', roleId: t.roles.moderator.id, confidential: false });
    expect(category(t, 'serwer-mc').questions).toHaveLength(1);
    expect(optionsOf(panelIn(t, t.channels.panel.id)).at(-1)).toMatchObject({ label: 'Serwer MC', emoji: { id: emoji.id } });
  });

  it('pokazuje panel bez emoji, które ktoś usunął z serwera', async () => {
    const t = await startWithCategories();
    const emoji = t.discord.addEmoji('serwer');
    await run(t, t.manager.id, 'tickety dodaj', { nazwa: 'Serwer', emoji: `<:serwer:${emoji.id}>` });
    t.discord.emojis.delete(emoji.id);
    await run(t, t.manager.id, 'tickety panel');
    const panel = panelIn(t, t.channels.panel.id);
    expect(optionsOf(panel).at(-1)).toMatchObject({ label: 'Serwer' });
    expect(textOf(panel)).not.toContain('<:serwer');
  });

  it.each(['👩🏽‍💻', '🇵🇱', '1️⃣', '❤️'])('przyjmuje emoji %s', async (emoji) => {
    const t = await startWithCategories();
    await run(t, t.manager.id, 'tickety dodaj', { nazwa: 'Nowa', emoji });
    expect(category(t, 'nowa').emoji).toBe(emoji);
    await run(t, t.manager.id, 'tickety panel');
    expect(optionsOf(panelIn(t, t.channels.panel.id)).at(-1)).toMatchObject({ emoji: { name: emoji } });
  });

  it.each([':pomoc:', 'abc', '1', '🐞🐞', '<:obce:123456789012345678>'])('odrzuca emoji %s', async (emoji) => {
    const t = await startWithCategories();
    expect((await run(t, t.manager.id, 'tickety dodaj', { nazwa: 'Nowa', emoji })).text).toContain('Discord nie przyjmie tego emoji');
    expect(labels(t)).not.toContain('Nowa');
  });

  it('odrzuca powtórzoną nazwę, nazwę bez liter i role, które ma każdy', async () => {
    const t = await startWithCategories();
    const managed = t.discord.addRole('Booster', { managed: true });
    await t.settle();
    const before = labels(t);
    expect((await run(t, t.manager.id, 'tickety dodaj', { nazwa: 'ZGŁOŚ BŁĄD' })).text).toContain('Jest już podobna kategoria: „Zgłoś błąd”');
    expect((await run(t, t.manager.id, 'tickety dodaj', { nazwa: '???' })).text).toContain('co najmniej jedną literę');
    for (const rola of [t.discord.everyone.id, managed.id]) {
      expect((await run(t, t.manager.id, 'tickety dodaj', { nazwa: 'Nowa', rola })).text).toContain('Tej roli nie da się wybrać');
    }
    expect(labels(t)).toEqual(before);
  });

  it('zapisuje kategorię, nawet gdy Discord nie przyjął zmiany panelu', async () => {
    const t = await startWithCategories();
    await run(t, t.manager.id, 'tickety panel');
    t.discord.failNext('PATCH', /\/messages\/\d+$/, 50_001);
    const { text } = await run(t, t.manager.id, 'tickety dodaj', { nazwa: 'Nowa' });
    expect(text).toContain('Dodano kategorię');
    expect(text).toContain('Panel wygląda jeszcze po staremu. Bot nie widzi tego kanału');
    expect(labels(t)).toContain('Nowa');
  });
});

describe('kategorie poufne', () => {
  it('dodaje je tylko administrator i tylko z osobną rolą', async () => {
    const t = await startWithCategories();
    const add = async (userId: string, options: Record<string, string>) => (await run(t, userId, 'tickety dodaj', { nazwa: 'Skarga', poufna: true, ...options })).text;
    expect(await add(t.manager.id, { rola: t.roles.trusted.id })).toContain('tylko administrator');
    expect(await add(t.users.admin.id, {})).toContain('osobnej roli');
    expect(await add(t.users.admin.id, { rola: t.roles.tickets.id })).toContain('osobnej roli');
    expect(labels(t)).not.toContain('Skarga');
    expect(await add(t.users.admin.id, { rola: t.roles.trusted.id })).toContain('Dodano');
    expect(category(t, 'skarga')).toMatchObject({ confidential: true, roleId: t.roles.trusted.id });
  });

  it('nie dają się zmienić komuś, kto ma tylko „Zarządzanie serwerem”', async () => {
    const t = await startWithCategories();
    const before = category(t, 'sprawa-prywatna');
    for (const [path, options] of [['edytuj', { rola: t.roles.moderator.id }], ['usun', {}], ['pytania', {}]] as const) {
      const reply = await run(t, t.manager.id, `tickety ${path}`, { kategoria: before.key, ...options });
      expect(reply.modal).toBeUndefined();
      expect(reply.text).toContain('tylko administrator');
    }
    expect((await run(t, t.users.admin.id, 'tickety edytuj', { kategoria: before.key, rola: t.roles.tickets.id })).text).toContain('osobnej roli');
    const forged = await t.run(t.discord.forgeClick(t.manager.id, `ga1:ticket-admin.archive:${before.id}`, t.channels.general.id));
    expect(forged.text).toContain('tylko administrator');
    expect(category(t, 'sprawa-prywatna')).toEqual(before);
  });
});

describe('/tickety edytuj', () => {
  it('zmienia tylko podane pola i odświeża panel', async () => {
    const t = await startWithCategories();
    await run(t, t.manager.id, 'tickety panel');
    const before = category(t, 'zglos-blad');
    const reply = await run(t, t.manager.id, 'tickety edytuj', { kategoria: 'zglos-blad', nazwa: 'Zgłoś awarię' });
    expect(reply.text).toContain('Zmieniono kategorię „Zgłoś awarię”');
    expect(getCategory(t.ctx.db, t.guildId, before.id)).toEqual({ ...before, label: 'Zgłoś awarię', key: 'zglos-awarie' });
    expect(textOf(panelIn(t, t.channels.panel.id))).toContain('Zgłoś awarię');
    // Stara nazwa jest znowu wolna.
    expect((await run(t, t.manager.id, 'tickety dodaj', { nazwa: 'Zgłoś błąd' })).text).toContain('Dodano');
  });

  it('po zmianie roli każe zsynchronizować istniejące tickety tej kategorii', async () => {
    const t = await startWithCategories();
    const insert = (number: number, key: string) =>
      t.ctx.db
        .prepare("INSERT INTO tickets (guild_id, number, category_id, status, opener_id, open_interaction_id, channel_id, applied_rev, last_human_at, created_at) VALUES (?, ?, ?, 'open', ?, ?, ?, 1, 0, 0)")
        .run(t.guildId, number, category(t, key).id, t.users.ala.id, `interakcja-${number}`, `kanal-${number}`);
    insert(1, 'zglos-blad');
    insert(2, 'pomoc-z-apka');
    await run(t, t.manager.id, 'tickety edytuj', { kategoria: 'zglos-blad', opis: 'Nowy opis' });
    const revs = () => t.ctx.db.prepare('SELECT rev FROM tickets ORDER BY number').pluck().all();
    expect(revs()).toEqual([1, 1]);
    // Bez zadań cyklicznych i bez ticketów na Discordzie patrzymy tylko na zamiar zapisany w bazie.
    const change = { kategoria: 'zglos-blad', rola: t.roles.moderator.id };
    expect((await run(t, t.manager.id, 'tickety edytuj', change)).text).toContain('tylko administrator');
    expect(revs()).toEqual([1, 1]);
    const { text } = await run(t, t.users.admin.id, 'tickety edytuj', change);
    expect(text).toContain('czyta zwykła obsługa ticketów');
    expect(text).toContain('Istniejące tickety przejmie nowa rola');
    expect(revs()).toEqual([2, 1]);
  });

  it('odmawia, gdy nie ma czego zmienić, nazwa jest zajęta albo kategoria nie istnieje', async () => {
    const t = await startWithCategories();
    const before = listCategories(t.ctx.db, t.guildId);
    expect((await run(t, t.manager.id, 'tickety edytuj', { kategoria: 'zglos-blad' })).text).toContain('Podaj, co zmienić');
    expect((await run(t, t.manager.id, 'tickety edytuj', { kategoria: 'zglos-blad', nazwa: 'Chcę dołączyć' })).text).toContain('Jest już podobna');
    expect((await run(t, t.manager.id, 'tickety edytuj', { kategoria: 'zglos-blad', emoji: 'x' })).text).toContain('nie przyjmie tego emoji');
    for (const kategoria of ['nie-ma', '???', '%']) {
      expect((await run(t, t.manager.id, 'tickety edytuj', { kategoria, nazwa: 'X' })).text).toContain('Nie ma takiej kategorii');
    }
    expect(listCategories(t.ctx.db, t.guildId)).toEqual(before);
  });
});

describe('/tickety usun', () => {
  it('pyta o zgodę, archiwizuje i znosi podwójne kliknięcie', async () => {
    const t = await startWithCategories();
    await run(t, t.manager.id, 'tickety panel');
    const { id } = category(t, 'zglos-blad');
    const question = await run(t, t.manager.id, 'tickety usun', { kategoria: 'Zgłoś błąd' });
    expect(question.isPrivate).toBe(true);
    expect(question.text).toContain('Usunąć kategorię „Zgłoś błąd”?');
    expect(labels(t)).toContain('Zgłoś błąd');

    t.discord.click(t.manager.id, question.last, 'Usuń kategorię');
    await t.run(t.discord.click(t.manager.id, question.last, 'Usuń kategorię'));
    expect(textOf(question.last)).toContain('Usunięto kategorię „Zgłoś błąd”. Panel jest odświeżony.');
    expect(labels(t)).not.toContain('Zgłoś błąd');
    // Stare tickety dalej znajdą swoją kategorię.
    expect(getCategory(t.ctx.db, t.guildId, id)).toMatchObject({ label: 'Zgłoś błąd' });
    expect(optionsOf(panelIn(t, t.channels.panel.id)).map((option) => option.label)).not.toContain('Zgłoś błąd');
  });

  it('po anulowaniu nic się nie zmienia', async () => {
    const t = await startWithCategories();
    const question = await run(t, t.manager.id, 'tickety usun', { kategoria: 'zglos-blad' });
    await t.run(t.discord.click(t.manager.id, question.last, 'Anuluj'));
    expect(textOf(question.last)).toBe('Kategoria zostaje.');
    expect(labels(t)).toContain('Zgłoś błąd');
  });

  it('z ostatnią kategorią usuwa też panel', async () => {
    const t = await startScene();
    createCategory(t.ctx.db, { guildId: t.guildId, key: 'jedyna', label: 'Jedyna', description: null, emoji: null, roleId: null, confidential: false, questions: [] });
    await run(t, t.users.admin.id, 'tickety panel');
    const question = await run(t, t.users.admin.id, 'tickety usun', { kategoria: 'jedyna' });
    await t.run(t.discord.click(t.users.admin.id, question.last, 'Usuń kategorię'));
    expect(textOf(question.last)).toContain('nie ma teraz panelu');
    expect(t.discord.messagesIn(t.channels.panel.id)).toEqual([]);
    expect(t.ctx.settings.get(t.guildId, Tickets).panelMessageId).toBeNull();
  });

  it('sprawdza uprawnienia i serwer od nowa przy kliknięciu', async () => {
    const t = await startWithCategories();
    const question = await run(t, t.manager.id, 'tickety usun', { kategoria: 'zglos-blad' });
    t.discord.setRoles(t.manager.id, []);
    await t.settle();
    expect((await t.run(t.discord.click(t.manager.id, question.last, 'Usuń kategorię'))).text).toContain('„Zarządzanie serwerem”');
    expect(labels(t)).toContain('Zgłoś błąd');

    const foreign = createCategory(t.ctx.db, { guildId: '1', key: 'cudza', label: 'Cudza', description: null, emoji: null, roleId: null, confidential: false, questions: [] });
    for (const id of [foreign.id, 'x', 999]) {
      expect((await t.run(t.discord.forgeClick(t.users.admin.id, `ga1:ticket-admin.archive:${id}`, t.channels.general.id))).text).toContain('Nie ma takiej kategorii');
    }
    expect(getCategory(t.ctx.db, '1', foreign.id)?.archivedAt).toBeNull();
  });
});

describe('refreshPanel', () => {
  it('nie wysyła od nowa panelu, który ktoś usunął', async () => {
    const t = await startWithCategories();
    const guild = t.ctx.client.guilds.cache.get(t.guildId);
    if (!guild) throw new Error('Bot nie widzi serwera');
    expect(await refreshPanel(t.ctx, guild)).toBe(false);
    await run(t, t.manager.id, 'tickety panel');
    expect(await refreshPanel(t.ctx, guild)).toBe(true);

    t.discord.messagesIn(t.channels.panel.id).length = 0;
    const { text } = await run(t, t.manager.id, 'tickety dodaj', { nazwa: 'Nowa' });
    expect(text).toContain('nie ma teraz panelu');
    expect(t.discord.messagesIn(t.channels.panel.id)).toEqual([]);
    expect(t.ctx.settings.get(t.guildId, Tickets)).toMatchObject({ panelChannelId: null, panelMessageId: null });
  });

  it('zauważa, że zniknął cały kanał', async () => {
    const t = await startWithCategories();
    await run(t, t.manager.id, 'tickety panel');
    t.discord.deleteChannel(t.channels.panel.id);
    expect((await run(t, t.manager.id, 'tickety dodaj', { nazwa: 'Nowa' })).text).toContain('nie ma teraz panelu');
  });
});

describe('/tickety pytania', () => {
  const FIELD = 'Jedno pytanie w każdej linii';

  it('pokazuje obecne pytania i zapisuje nowe', async () => {
    const t = await startWithCategories();
    const { modal } = await run(t, t.manager.id, 'tickety pytania', { kategoria: 'chce-dolaczyc' });
    if (!modal) throw new Error('Nie ma formularza');
    expect(modal.components[0]?.component?.value).toBe('Co chcesz robić?\nCo już umiesz? Może być nic (opcjonalne)');

    const reply = await t.run(t.discord.submit(t.manager.id, modal, { [FIELD]: '  Jak masz na imię? \n\n\nKANAREK (Opcjonalne)' }, t.channels.general.id));
    expect(reply.isPrivate).toBe(true);
    expect(reply.text).toContain('KANAREK \\(opcjonalne\\)');
    expect(category(t, 'chce-dolaczyc').questions).toEqual([{ label: 'Jak masz na imię?', required: true }, { label: 'KANAREK', required: false }]);
    expect(t.logs.join('')).not.toContain('KANAREK');
  });

  it.each([
    ['a\nb\nc\nd\ne', 'najwyżej 4'],
    [`${'x'.repeat(46)} (opcjonalne)`, 'ma 46 znaków'],
    ['Pytanie\n(opcjonalne)', 'brakuje treści'],
    [' \n ', 'co najmniej jedno'],
  ])('odrzuca %j', async (text, problem) => {
    const t = await startWithCategories();
    const before = category(t, 'zglos-blad').questions;
    const { modal } = await run(t, t.manager.id, 'tickety pytania', { kategoria: 'zglos-blad' });
    if (!modal) throw new Error('Nie ma formularza');
    expect((await t.run(t.discord.submit(t.manager.id, modal, { [FIELD]: text }, t.channels.general.id))).text).toContain(problem);
    expect(category(t, 'zglos-blad').questions).toEqual(before);
  });

  it('sprawdza wszystko od nowa przy wysłaniu formularza', async () => {
    const t = await startWithCategories();
    const { id, questions } = category(t, 'zglos-blad');
    const { modal } = await run(t, t.manager.id, 'tickety pytania', { kategoria: 'zglos-blad' });
    if (!modal) throw new Error('Nie ma formularza');
    const send = async (userId: string) => (await t.run(t.discord.submit(userId, modal, { [FIELD]: 'Nowe' }, t.channels.general.id))).text;
    expect(await send(t.users.ala.id)).toContain('„Zarządzanie serwerem”');
    archiveCategory(t.ctx.db, t.guildId, id);
    expect(await send(t.manager.id)).toContain('Ktoś właśnie usunął tę kategorię');
    expect(getCategory(t.ctx.db, t.guildId, id)?.questions).toEqual(questions);
    expect((await run(t, t.manager.id, 'tickety pytania', { kategoria: 'nie-ma' })).text).toContain('Nie ma takiej kategorii');
  });
});

describe('podpowiedzi kategorii', () => {
  it('szukają bez polskich znaków i tylko dla uprawnionych', async () => {
    const t = await startWithCategories();
    const suggest = async (userId: string, typed: string) => (await t.run(t.discord.autocomplete(userId, 'tickety usun', 'kategoria', typed))).choices;
    expect(await suggest(t.manager.id, 'BŁĄD')).toEqual([{ name: 'Zgłoś błąd', value: 'zglos-blad' }]);
    expect(await suggest(t.manager.id, '')).toHaveLength(4);
    expect(await suggest(t.users.ala.id, '')).toBeUndefined();
  });
});

describe('/blokada-ticketow', () => {
  it('blokuje na 30 dni i mówi o kategoriach poufnych', async () => {
    const t = await startScene();
    const reply = await run(t, t.users.mod.id, 'blokada-ticketow dodaj', { osoba: t.users.ala.id, powod: 'Spam **KANAREK**' });
    expect(reply.isPrivate).toBe(true);
    expect(reply.text).toContain('Kategorie poufne zostają dostępne');
    expect(reply.text).toContain('Spam \\*\\*KANAREK\\*\\*');
    expect(activeBlock(t.ctx.db, t.guildId, t.users.ala.id)).toEqual({ userId: t.users.ala.id, blockedBy: t.users.mod.id, reason: 'Spam **KANAREK**', expiresAt: Date.now() + 30 * DAY });
    expect(t.logs.join('')).not.toContain('KANAREK');
    t.advance(30 * DAY);
    expect(activeBlock(t.ctx.db, t.guildId, t.users.ala.id)).toBeUndefined();
  });

  it('trwającej blokady nie nadpisuje, a wygasłą tak', async () => {
    const t = await startScene();
    const block = (powod: string, dni: number) => run(t, t.users.mod.id, 'blokada-ticketow dodaj', { osoba: t.users.ala.id, powod, dni });
    t.discord.command(t.users.mod.id, 'blokada-ticketow dodaj', { osoba: t.users.ala.id, powod: 'pierwsza', dni: 1 });
    expect((await block('druga', 365)).text).toContain('ma już blokadę');
    expect(activeBlock(t.ctx.db, t.guildId, t.users.ala.id)?.reason).toBe('pierwsza');
    t.advance(DAY);
    expect((await block('trzecia', 2)).text).toContain('nie otworzy nowych ticketów');
    expect(activeBlock(t.ctx.db, t.guildId, t.users.ala.id)).toMatchObject({ reason: 'trzecia', expiresAt: Date.now() + 2 * DAY });
  });

  it('wymaga uprawnień i pilnuje hierarchii', async () => {
    const t = await startScene();
    const bot = t.discord.addMember('Inny bot', [], { bot: true });
    await t.settle();
    const block = async (userId: string, osoba: string) => (await run(t, userId, 'blokada-ticketow dodaj', { osoba, powod: 'x' })).text;
    expect(await block(t.users.obsluga.id, t.users.ala.id)).toContain('„Wysyłanie członków na przerwę”');
    expect((await run(t, t.users.obsluga.id, 'blokada-ticketow lista')).text).toContain('„Wysyłanie członków na przerwę”');
    expect(await block(t.users.mod.id, t.users.mod.id)).toContain('Nie możesz zrobić tego sobie');
    expect(await block(t.users.mod.id, t.users.admin.id)).toContain('co najmniej tak wysoko');
    expect(await block(t.users.mod.id, t.discord.guild.owner_id)).toContain('właściciel serwera');
    expect(await block(t.users.mod.id, bot.id)).toContain('To bot');
    // Nie wiadomo, czy ta osoba stoi wyżej, więc nie wolno zgadywać.
    t.discord.failNext('GET', /\/members\/\d+$/, 50_001);
    expect(await block(t.users.mod.id, t.users.ala.id)).not.toContain('nie otworzy');
    expect(t.ctx.db.prepare('SELECT COUNT(*) FROM ticket_blocks').pluck().get()).toBe(0);
  });

  it('działa na osobę, która wyszła z serwera', async () => {
    const t = await startScene();
    t.discord.removeMember(t.users.ala.id);
    await t.settle();
    expect((await run(t, t.users.mod.id, 'blokada-ticketow dodaj', { osoba: t.users.ala.id, powod: 'x' })).text).toContain('nie otworzy');
    expect((await run(t, t.users.mod.id, 'blokada-ticketow zdejmij', { osoba: t.users.ala.id })).text).toContain('znowu może');
  });

  it('zdejmuje blokadę, ale nikt nie zdejmie jej sobie', async () => {
    const t = await startScene();
    const lift = async (userId: string, osoba: string) => (await run(t, userId, 'blokada-ticketow zdejmij', { osoba })).text;
    await run(t, t.users.admin.id, 'blokada-ticketow dodaj', { osoba: t.users.mod.id, powod: 'x' });
    expect(await lift(t.users.mod.id, t.users.mod.id)).toContain('Nie możesz zrobić tego sobie');
    expect(activeBlock(t.ctx.db, t.guildId, t.users.mod.id)).toBeDefined();
    expect(await lift(t.users.admin.id, t.users.mod.id)).toContain('znowu może otwierać tickety');
    expect(await lift(t.users.admin.id, t.users.mod.id)).toContain('nie ma teraz blokady');
    expect(activeBlock(t.ctx.db, t.guildId, t.users.mod.id)).toBeUndefined();
  });

  it('na liście są tylko trwające blokady z tego serwera', async () => {
    const t = await startScene();
    const list = () => run(t, t.users.mod.id, 'blokada-ticketow lista');
    expect((await list()).text).toContain('Nikt nie ma teraz blokady');
    const insert = (guildId: string, userId: string, reason: string, expiresAt: number) =>
      t.ctx.db.prepare('INSERT INTO ticket_blocks (guild_id, user_id, blocked_by, reason, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)').run(guildId, userId, t.users.mod.id, reason, Date.now() - DAY, expiresAt);
    insert(t.guildId, t.users.olek.id, 'stara', Date.now());
    insert('1', t.users.ala.id, 'cudza', Date.now() + DAY);
    for (let i = 0; i < 21; i++) insert(t.guildId, `osoba-${i}`, '*'.repeat(300), Date.now() + DAY);
    const reply = await list();
    expect(reply.isPrivate).toBe(true);
    expect(reply.text).toContain('<@osoba-0>');
    expect(reply.text).not.toMatch(/stara|cudza/);
    expect(reply.text).toContain('Najnowsze 20 z 21');
  });
});
