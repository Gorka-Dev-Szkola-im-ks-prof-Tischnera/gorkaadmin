import { ChannelType, OverwriteType, PermissionFlagsBits as P } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { LOCK_BITS, applyLock, planLock, planUnlock, readSnapshot, writeSnapshot, type Change, type Overwrite } from '../src/features/moderation/lock-plan.js';
import { DAY, MINUTE } from '../src/core/time.js';
import { EventLog } from '../src/settings/sections.js';
import { textOf, type FakeChannel, type FakeOverwrite } from './support/fake-discord.js';
import { startScene, type Scene } from './support/scene.js';

type Options = Record<string, string | number | boolean>;
const run = (t: Scene, path: string, options: Options = {}, channel: FakeChannel = t.channels.general, by = t.users.mod) =>
  t.run(t.discord.command(by.id, path, options, { channelId: channel.id }));
const contents = (t: Scene) => t.discord.messagesIn(t.channels.general.id).map((message) => message.content);
const eventLog = (t: Scene) => t.discord.messagesIn(t.channels.eventLog.id).map(textOf);
const locks = (t: Scene) => t.ctx.db.prepare('SELECT channel_id, guild_id, locked_by FROM channel_locks').all();

describe('/wyczysc', () => {
  it('usuwa hurtem najnowsze, zostawia przypięte i zapisuje w dzienniku liczbę bez treści', async () => {
    const t = await startScene();
    for (let i = 1; i <= 5; i++) t.discord.say(t.users.ala.id, t.channels.general.id, `KANAREK ${i}`);
    const pinned = t.discord.messagesIn(t.channels.general.id)[3];
    if (pinned) pinned.pinned = true;
    const outcome = await run(t, 'wyczysc', { ilosc: 3 });
    expect(outcome.isPrivate).toBe(true);
    expect(outcome.text).toContain('Usunięto 3 wiadomości');
    expect(outcome.text).toContain('Pominięto: 1');
    expect(contents(t)).toEqual(['KANAREK 1', 'KANAREK 4']);

    const request = t.discord.requests.find((item) => item.path.endsWith('/bulk-delete'));
    expect(request?.reason).toBe(`Czyszczenie kanału, moderator ${t.users.mod.id}`);
    expect(eventLog(t)).toHaveLength(1);
    for (const part of [`<#${t.channels.general.id}>`, `<@${t.users.mod.id}>`, '3 wiadomości']) expect(eventLog(t)[0]).toContain(part);
    expect(eventLog(t)[0]).not.toContain('KANAREK');
    expect(t.logs.join('')).not.toContain('KANAREK');
  });

  it('łączy filtry', async () => {
    const t = await startScene();
    const { ala, olek } = t.users;
    t.discord.say(ala.id, t.channels.general.id, 'zobacz HTTPS://example.com Promocja');
    t.discord.say(olek.id, t.channels.general.id, 'https://example.com promocja');
    t.discord.say(ala.id, t.channels.general.id, 'promocja bez linku');
    t.discord.say(ala.id, t.channels.general.id, 'plik', { attachments: [{ filename: 'a.png' }] });
    // Jedna wiadomość idzie zwykłym usunięciem, bo hurtowe przyjmuje od dwóch.
    expect((await run(t, 'wyczysc', { ilosc: 100, osoba: ala.id, zawiera: 'promocja', typ: 'linki' })).text).toContain('Usunięto 1 wiadomość');
    expect(contents(t)).toEqual(['https://example.com promocja', 'promocja bez linku', 'plik']);
    await run(t, 'wyczysc', { ilosc: 100, typ: 'zalaczniki' });
    expect(contents(t)).toEqual(['https://example.com promocja', 'promocja bez linku']);
    expect((await run(t, 'wyczysc', { ilosc: 100, typ: 'boty' })).text).toContain('Nie ma tu wiadomości');
  });

  it('nie rusza wiadomości starszych niż 14 dni', async () => {
    const t = await startScene();
    t.discord.say(t.users.ala.id, t.channels.general.id, 'stara', { at: Date.now() - 14 * DAY + MINUTE / 2 });
    t.discord.say(t.users.ala.id, t.channels.general.id, 'nowa 1');
    t.discord.say(t.users.ala.id, t.channels.general.id, 'nowa 2');
    const outcome = await run(t, 'wyczysc', { ilosc: 10 });
    expect(outcome.text).toContain('Usunięto 2 wiadomości');
    expect(outcome.text).toContain('starsze niż 14 dni');
    expect(contents(t)).toEqual(['stara']);
  });

  it('przegląda najwyżej 500 wiadomości', async () => {
    const t = await startScene();
    t.discord.say(t.users.olek.id, t.channels.general.id, 'poza zasięgiem');
    for (let i = 0; i < 499; i++) t.discord.say(t.users.ala.id, t.channels.general.id, 'x');
    t.discord.say(t.users.olek.id, t.channels.general.id, 'w zasięgu');
    const outcome = await run(t, 'wyczysc', { ilosc: 5, osoba: t.users.olek.id });
    expect(outcome.text).toContain('Usunięto 1 wiadomość');
    expect(outcome.text).toContain('Sprawdzono ostatnie 500');
    expect(contents(t)[0]).toBe('poza zasięgiem');
  });

  it('nie działa w dziennikach ani w wątkach i ticketach pod nimi', async () => {
    const t = await startScene();
    const ticket = t.discord.addChannel('ticket-1', { parentId: t.channels.ticketParent.id });
    const thread = t.discord.addChannel('wątek', { type: ChannelType.PublicThread, parentId: ticket.id });
    await t.settle();
    for (const channel of [t.channels.eventLog, t.channels.caseLog, ticket, thread]) {
      const outcome = await run(t, 'wyczysc', { ilosc: 5 }, channel, t.users.admin);
      expect(outcome.text, channel.name).toContain('kanał dziennika albo ticket');
    }
  });

  it('sprawdza uprawnienia w kanale: osoby i bota', async () => {
    const t = await startScene();
    t.discord.say(t.users.ala.id, t.channels.general.id, 'zostaje');
    const refused = await t.run(t.discord.command(t.users.olek.id, 'wyczysc', { ilosc: 1 }, { channelId: t.channels.general.id, force: true }));
    expect(refused.text).toContain('Zarządzanie wiadomościami');
    // Moderator serwera, któremu w tym jednym kanale zabrano uprawnienie.
    t.discord.setOverwrites(t.channels.general.id, [{ id: t.roles.moderator.id, type: OverwriteType.Role, allow: '0', deny: P.ManageMessages.toString() }]);
    const byMod = await t.run(t.discord.command(t.users.mod.id, 'wyczysc', { ilosc: 1 }, { channelId: t.channels.general.id, force: true }));
    expect(byMod.text).toContain('Nie masz w kanale');
    t.discord.setOverwrites(t.channels.general.id, [{ id: t.discord.bot.id, type: OverwriteType.Member, allow: '0', deny: P.ReadMessageHistory.toString() }]);
    expect((await run(t, 'wyczysc', { ilosc: 1 })).text).toContain('Czytanie historii czatu');
    expect(contents(t)).toEqual(['zostaje']);
  });

  it('błąd Discorda nie udaje sukcesu, a wyłączony dziennik milczy', async () => {
    const t = await startScene();
    t.ctx.settings.update(t.guildId, EventLog, { moderation: false });
    for (let i = 0; i < 2; i++) t.discord.say(t.users.ala.id, t.channels.general.id, 'x');
    t.discord.failNext('POST', /bulk-delete$/, 50_013);
    expect((await run(t, 'wyczysc', { ilosc: 2 })).text).toContain('Bot nie ma do tego uprawnień');
    expect((await run(t, 'wyczysc', { ilosc: 2 })).text).toContain('Usunięto 2 wiadomości');
    expect(eventLog(t)).toEqual([]);
  });
});

describe('/kanal zablokuj i odblokuj', () => {
  /** Kanał z typowym bałaganem: rola, osoba i bot ze zgodą na pisanie oraz zakaz reakcji dla wszystkich. */
  function messyChannel(t: Scene) {
    const role = t.discord.addRole('Redakcja');
    const overwrites: FakeOverwrite[] = [
      { id: t.guildId, type: OverwriteType.Role, allow: '0', deny: P.AddReactions.toString() },
      { id: role.id, type: OverwriteType.Role, allow: (P.SendMessages | P.CreatePublicThreads | P.ViewChannel).toString(), deny: '0' },
      { id: t.users.olek.id, type: OverwriteType.Member, allow: P.SendMessages.toString(), deny: '0' },
      { id: t.discord.botRole.id, type: OverwriteType.Role, allow: P.SendMessages.toString(), deny: '0' },
    ];
    const channel = t.discord.addChannel('redakcja', { overwrites });
    const redaktor = t.discord.addMember('Redaktor', [role]);
    return { channel, redaktor, role, before: sorted(overwrites) };
  }
  const sorted = (list: FakeOverwrite[] = []) => [...list].sort((a, b) => a.id.localeCompare(b.id));

  it('ucisza wszystkich oprócz moderacji, a potem wraca dokładnie to, co było', async () => {
    const t = await startScene();
    const { channel, redaktor, before } = messyChannel(t);
    const outcome = await run(t, 'kanal zablokuj', { powod: 'przerwa *techniczna*', kanal: channel.id });
    expect(outcome.isPrivate).toBe(true);
    expect(outcome.text).toContain('jest zablokowany');
    for (const user of [t.users.ala, t.users.olek, redaktor]) {
      for (const bit of LOCK_BITS) expect(t.discord.can(user.id, bit, channel.id), user.username).toBe(false);
      expect(t.discord.can(user.id, P.ViewChannel, channel.id)).toBe(true);
    }
    expect(t.discord.can(t.users.mod.id, P.SendMessages | P.SendMessagesInThreads, channel.id)).toBe(true);
    expect(t.discord.can(t.discord.bot.id, P.SendMessages, channel.id)).toBe(true);
    const notice = t.discord.messagesIn(channel.id).map(textOf)[0];
    expect(notice).toContain('przerwa \\*techniczna\\*');
    expect(notice).not.toContain(t.users.mod.id);
    expect(locks(t)).toEqual([{ channel_id: channel.id, guild_id: t.guildId, locked_by: t.users.mod.id }]);

    expect((await run(t, 'kanal odblokuj', { kanal: channel.id })).text).toContain('odblokowany');
    expect(sorted(channel.permission_overwrites)).toEqual(before);
    expect(locks(t)).toEqual([]);
    expect(eventLog(t).map((text) => text.split('\n')[0])).toEqual(['### Blokada kanału', '### Odblokowanie kanału']);
  });

  it('domyślnie działa na kanale, w którym wpisano polecenie, i sprząta po sobie nadpisania', async () => {
    const t = await startScene();
    await run(t, 'kanal zablokuj');
    expect(t.discord.can(t.users.ala.id, P.SendMessages, t.channels.general.id)).toBe(false);
    await run(t, 'kanal odblokuj');
    expect(t.channels.general.permission_overwrites).toEqual([]);
  });

  it('ręczne zmiany z czasu blokady zostają', async () => {
    const t = await startScene();
    const { channel, role } = messyChannel(t);
    await run(t, 'kanal zablokuj', { kanal: channel.id });
    const find = (id: string) => channel.permission_overwrites?.find((item) => item.id === id);
    const everyone = find(t.guildId);
    if (everyone) everyone.deny = (BigInt(everyone.deny) | P.AttachFiles).toString();
    channel.permission_overwrites = channel.permission_overwrites?.filter((item) => item.id !== role.id) ?? [];
    await run(t, 'kanal odblokuj', { kanal: channel.id });
    expect(find(t.guildId)).toMatchObject({ allow: '0', deny: (P.AddReactions | P.AttachFiles).toString() });
    expect(find(role.id)).toBeUndefined();
  });

  it('druga blokada nie nadpisuje zapamiętanych uprawnień', async () => {
    const t = await startScene();
    const both = [1, 2].map(() => t.discord.command(t.users.mod.id, 'kanal zablokuj', {}, { channelId: t.channels.general.id }));
    await t.settle();
    expect(both[0]?.text).toContain('jest zablokowany.');
    expect(both[1]?.text).toContain('już zablokowany');
    expect(t.discord.messagesIn(t.channels.general.id)).toHaveLength(1);
    await run(t, 'kanal odblokuj');
    expect(t.channels.general.permission_overwrites).toEqual([]);
    expect((await run(t, 'kanal odblokuj')).text).toContain('nie jest zablokowany');
  });

  it('błąd w połowie blokady cofa wszystko i usuwa komunikat', async () => {
    const t = await startScene();
    const { channel, before } = messyChannel(t);
    t.discord.failNext('PUT', new RegExp(`/permissions/${t.guildId}$`), 50_013);
    expect((await run(t, 'kanal zablokuj', { kanal: channel.id })).text).toContain('uprawnienia są takie jak wcześniej');
    expect(sorted(channel.permission_overwrites)).toEqual(before);
    expect(t.discord.messagesIn(channel.id)).toEqual([]);
    expect(locks(t)).toEqual([]);
  });

  it('nieudane odblokowanie można powtórzyć', async () => {
    const t = await startScene();
    const { channel, role, before } = messyChannel(t);
    await run(t, 'kanal zablokuj', { kanal: channel.id });
    t.discord.failNext('PUT', new RegExp(`/permissions/${role.id}$`), 50_013);
    expect((await run(t, 'kanal odblokuj', { kanal: channel.id })).text).toContain('nadal zablokowana');
    expect(locks(t)).toHaveLength(1);
    await run(t, 'kanal odblokuj', { kanal: channel.id });
    expect(sorted(channel.permission_overwrites)).toEqual(before);
    expect(locks(t)).toEqual([]);
  });

  it('gdy cofnięcie też się nie uda, zapamiętane uprawnienia czekają na odblokowanie', async () => {
    const t = await startScene();
    const { channel, before } = messyChannel(t);
    t.discord.failNext('PUT', new RegExp(`/permissions/${t.guildId}$`), 50_013, { times: 2 });
    expect((await run(t, 'kanal zablokuj', { kanal: channel.id })).text).toContain('nadal zablokowana');
    expect(locks(t)).toHaveLength(1);
    await run(t, 'kanal odblokuj', { kanal: channel.id });
    expect(sorted(channel.permission_overwrites)).toEqual(before);
  });

  it('odmawia, zanim cokolwiek zmieni, gdy nadpisanie ma uprawnienie, którego bot nie ma', async () => {
    const t = await startScene();
    const overwrites = [{ id: t.guildId, type: OverwriteType.Role, allow: '0', deny: P.MentionEveryone.toString() }];
    const channel = t.discord.addChannel('ogloszenia', { overwrites });
    const outcome = await run(t, 'kanal zablokuj', { kanal: channel.id });
    expect(outcome.text).toContain('Wzmianka @everyone');
    expect(channel.permission_overwrites).toEqual(overwrites);
    expect(t.discord.messagesIn(channel.id)).toEqual([]);
    expect(locks(t)).toEqual([]);
  });

  it('odmawia w dziennikach, bez uprawnień i na złym typie kanału', async () => {
    const t = await startScene();
    expect((await run(t, 'kanal zablokuj', { kanal: t.channels.caseLog.id }, t.channels.general, t.users.admin)).text).toContain('kanał dziennika albo ticket');
    const refused = await t.run(t.discord.command(t.users.olek.id, 'kanal zablokuj', {}, { channelId: t.channels.general.id, force: true }));
    expect(refused.text).toContain('Zarządzanie kanałami');
    const voice = t.discord.addChannel('Głosowy', { type: ChannelType.GuildVoice });
    expect((await run(t, 'kanal zablokuj', {}, voice)).text).toContain('zwykłych kanałach tekstowych');
    expect(locks(t)).toEqual([]);
  });

  it('usunięcie kanału usuwa też blokadę', async () => {
    const t = await startScene();
    await run(t, 'kanal zablokuj');
    t.discord.deleteChannel(t.channels.general.id);
    await t.settle();
    expect(locks(t)).toEqual([]);
  });
});

describe('/kanal powolny', () => {
  it('ustawia i wyłącza tryb powolny', async () => {
    const t = await startScene();
    expect((await run(t, 'kanal powolny', { czas: 30 })).text).toContain('raz na 30 s');
    expect(t.channels.general.rate_limit_per_user).toBe(30);
    expect((await run(t, 'kanal powolny', { czas: 0 })).text).toContain('wyłączony');
    expect(t.channels.general.rate_limit_per_user).toBe(0);
    const news = t.discord.addChannel('ogloszenia', { type: ChannelType.GuildAnnouncement });
    expect((await run(t, 'kanal powolny', { czas: 30, kanal: news.id })).text).toContain('nie mają trybu powolnego');
  });

  it('sprawdza uprawnienia w kanale z opcji, a nie w tym, gdzie wpisano polecenie', async () => {
    const t = await startScene();
    const deny = [{ id: t.roles.moderator.id, type: OverwriteType.Role, allow: '0', deny: P.ManageChannels.toString() }];
    const other = t.discord.addChannel('cudzy', { overwrites: deny });
    expect((await run(t, 'kanal powolny', { czas: 30, kanal: other.id })).text).toContain(`Nie masz w kanale <#${other.id}>`);
    expect(other.rate_limit_per_user).toBe(0);
  });
});

describe('plan blokady', () => {
  /** Powtarzalne „losowe” liczby, żeby błąd dało się odtworzyć. */
  function randomizer(seed: number): (chance: number) => boolean {
    let state = seed;
    return (chance) => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return state / 2_147_483_648 < chance;
    };
  }
  const WHO = { everyoneId: 'wszyscy', staffRoleId: 'moderacja', keepIds: ['bot'] };
  const MASK = LOCK_BITS.reduce((sum, bit) => sum | bit, 0n);

  function change(overwrites: ReadonlyMap<string, Overwrite>, changes: Change[]): Map<string, Overwrite> {
    const next = new Map(overwrites);
    for (const { remove, ...item } of changes) {
      if (remove) next.delete(item.id);
      else next.set(item.id, item);
    }
    return next;
  }

  it('blokada i odblokowanie wracają do punktu wyjścia dla 3000 losowych kanałów', () => {
    const random = randomizer(2027);
    const bits = () => [...LOCK_BITS, P.ViewChannel, P.AddReactions, P.AttachFiles].reduce((sum, bit) => (random(0.4) ? sum | bit : sum), 0n);
    for (let round = 0; round < 3_000; round++) {
      const before = new Map<string, Overwrite>();
      for (const id of ['wszyscy', 'bot', 'moderacja', 'rola1', 'rola2', 'osoba']) {
        if (!random(0.6)) continue;
        const allow = bits();
        before.set(id, { id, type: id === 'osoba' || id === 'bot' ? OverwriteType.Member : OverwriteType.Role, allow, deny: bits() & ~allow });
      }
      const steps = planLock(before, WHO);
      const locked = change(before, applyLock(before, steps));
      for (const { id, allow, deny } of locked.values()) {
        expect(allow & deny).toBe(0n);
        if (id !== 'bot' && id !== 'moderacja') expect(allow & MASK).toBe(0n);
      }
      expect((locked.get('wszyscy')?.deny ?? 0n) & MASK).toBe(MASK);
      expect(locked.get('bot')).toEqual(before.get('bot'));
      const restored = change(locked, planUnlock(locked, readSnapshot(writeSnapshot(steps))));
      expect(restored).toEqual(before);
    }
  });

  it('nie rusza bitów, które ktoś zmienił w trakcie blokady', () => {
    const locked = change(new Map(), applyLock(new Map(), planLock(new Map(), WHO)));
    const everyone = locked.get('wszyscy');
    if (!everyone) throw new Error('Blokada nie objęła @everyone');
    locked.set('wszyscy', { ...everyone, allow: P.CreatePublicThreads, deny: (everyone.deny & ~P.CreatePublicThreads) | P.ViewChannel });
    const restored = change(locked, planUnlock(locked, planLock(new Map(), WHO)));
    expect([...restored.values()]).toEqual([{ id: 'wszyscy', type: OverwriteType.Role, allow: P.CreatePublicThreads, deny: P.ViewChannel }]);
  });
});

describe('/kanal a prawa moderacji', () => {
  it('blokada nie daje moderacji pisania tam, gdzie go nie miała', async () => {
    const t = await startScene();
    const readOnly = t.discord.addChannel('ogloszenia', { overwrites: [{ id: t.guildId, type: OverwriteType.Role, allow: '0', deny: P.SendMessages.toString() }, { id: t.discord.bot.id, type: OverwriteType.Member, allow: P.SendMessages.toString(), deny: '0' }] });
    await t.settle();
    await run(t, 'kanal zablokuj', {}, readOnly);
    expect(locks(t)).toHaveLength(1);
    expect(t.discord.can(t.users.mod.id, P.SendMessages, readOnly.id)).toBe(false);
  });

  it('blokada nie ucisza moderatora, który ma na kanale własne nadpisanie', async () => {
    const t = await startScene();
    const allow = (id: string) => ({ id, type: OverwriteType.Member, allow: P.SendMessages.toString(), deny: '0' });
    t.discord.setOverwrites(t.channels.general.id, [allow(t.users.mod.id), allow(t.users.ala.id)]);
    await t.settle();
    await run(t, 'kanal zablokuj');
    expect([t.users.mod, t.users.ala].map(({ id }) => t.discord.can(id, P.SendMessages, t.channels.general.id))).toEqual([true, false]);
  });

  it('tryb powolny nie działa na dziennikach, żeby wpis nie zdradził poufnego ticketu', async () => {
    const t = await startScene();
    expect((await run(t, 'kanal powolny', { czas: 5 }, t.channels.transcripts, t.users.admin)).text).toContain('dziennika albo ticket');
    expect(eventLog(t)).toEqual([]);
  });
});
