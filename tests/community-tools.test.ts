/** AutoMod i ogłoszenia. */
import { AutoModerationRuleTriggerType as Trigger, PermissionFlagsBits as P } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { MINUTE } from '../src/core/time.js';
import { textOf } from './support/fake-discord.js';
import { startScene, type Scene } from './support/scene.js';

describe('/automod', () => {
  const rules = (t: Scene) => [...t.discord.guild.automod.values()];
  const automod = (t: Scene, sub: string, regula?: string) => t.run(t.discord.command(t.users.admin.id, `automod ${sub}`, regula ? { regula } : {}));

  /** Reguła, którą ktoś ustawił ręcznie w Discordzie. */
  function foreignRule(t: Scene, name: string, trigger: Trigger) {
    const id = t.discord.id();
    const rule = { id, guild_id: t.guildId, name, creator_id: t.users.admin.id, event_type: 1, trigger_type: trigger, trigger_metadata: {}, actions: [{ type: 1, metadata: {} }], enabled: true, exempt_roles: [], exempt_channels: [] };
    t.discord.guild.automod.set(id, rule);
    return structuredClone(rule);
  }

  it('włącza wszystkie reguły z komunikatem i wyjątkiem dla moderacji', async () => {
    const t = await startScene();
    const outcome = await automod(t, 'wlacz', 'wszystkie');
    expect(outcome.isPrivate).toBe(true);
    expect(outcome.text).toContain('głównie angielska');
    expect(rules(t).map((rule) => [rule.name, rule.trigger_type, rule.enabled])).toEqual([
      ['GórkaAdmin: spam', Trigger.Spam, true],
      ['GórkaAdmin: wzmianki', Trigger.MentionSpam, true],
      ['GórkaAdmin: wulgaryzmy', Trigger.KeywordPreset, true],
      ['GórkaAdmin: zaproszenia', Trigger.Keyword, true],
    ]);
    for (const rule of rules(t)) {
      expect(rule.exempt_roles).toEqual([t.roles.moderator.id]);
      expect(rule.actions).toContainEqual({ type: 1, metadata: { custom_message: expect.any(String) as string } });
      // Alert (typ 2) skopiowałby moderatorom wiadomość z poufnego ticketu.
      expect(rule.actions).not.toContainEqual(expect.objectContaining({ type: 2 }));
    }
    expect(rules(t)[1]).toMatchObject({ trigger_metadata: { mention_total_limit: 8 }, actions: [{}, { type: 3, metadata: { duration_seconds: 600 } }] });
  });

  it('reguła zaproszeń łapie linki do serwerów i nic więcej', async () => {
    const t = await startScene();
    await automod(t, 'wlacz', 'zaproszenia');
    const [source] = (rules(t)[0]?.trigger_metadata as { regex_patterns: string[] }).regex_patterns;
    const pattern = new RegExp(source ?? '');
    for (const link of ['discord.gg/abc', 'https://discord.com/invite/abc-1', 'discordapp.com/invite/x']) expect(link).toMatch(pattern);
    for (const link of ['https://discord.com/channels/1/2', 'discord.js.org', 'mój discord']) expect(link).not.toMatch(pattern);
  });

  it('ponowne włączenie niczego nie dubluje i zdejmuje dodany ręcznie alert', async () => {
    const t = await startScene();
    await automod(t, 'wlacz', 'spam');
    (rules(t)[0]?.actions as unknown[]).push({ type: 2, metadata: { channel_id: t.channels.caseLog.id } });
    t.discord.command(t.users.admin.id, 'automod wlacz', { regula: 'wszystkie' });
    t.discord.command(t.users.admin.id, 'automod wlacz', { regula: 'wszystkie' });
    await t.settle();
    expect(rules(t)).toHaveLength(4);
    expect(rules(t)[0]?.actions).toHaveLength(1);
  });

  it('nie rusza cudzej reguły i mówi, że zajęła miejsce', async () => {
    const t = await startScene();
    // Ta sama nazwa nie wystarcza: liczy się też to, kto regułę utworzył.
    const foreign = foreignRule(t, 'GórkaAdmin: spam', Trigger.Spam);
    for (const sub of ['wlacz', 'wylacz']) expect((await automod(t, sub, 'spam')).text).toContain('inna reguła tego typu');
    expect((await automod(t, 'status')).text).toContain('**spam**: na serwerze jest już inna reguła');
    expect(rules(t)).toEqual([foreign]);

    for (let i = 0; i < 6; i++) foreignRule(t, `Słowa ${i}`, Trigger.Keyword);
    expect((await automod(t, 'wlacz', 'zaproszenia')).text).toContain('jest już 6 reguł');
    expect(rules(t)).toHaveLength(7);
  });

  it('wyłącza swoje reguły i pokazuje stan', async () => {
    const t = await startScene();
    expect((await automod(t, 'wylacz', 'spam')).text).toContain('nie była włączona');
    await automod(t, 'wlacz', 'spam');
    expect((await automod(t, 'status')).text).toContain('**spam**: włączona.\n**wzmianki**: wyłączona.');
    await automod(t, 'wylacz', 'spam');
    expect(rules(t)[0]?.enabled).toBe(false);
    expect((await automod(t, 'status')).text).toContain('**spam**: wyłączona.');
    await automod(t, 'wlacz', 'spam');
    expect(rules(t)).toMatchObject([{ enabled: true }]);
  });

  it('odmawia, gdy uprawnienia brakuje osobie albo botowi', async () => {
    const t = await startScene();
    for (const [sub, options] of [['status', {}], ['wlacz', { regula: 'spam' }], ['wylacz', { regula: 'spam' }]] as const) {
      expect((await t.run(t.discord.command(t.users.ala.id, `automod ${sub}`, options, { force: true }))).text).toContain('Potrzebujesz do tego uprawnienia „Zarządzanie serwerem”');
    }
    t.discord.setBotPermissions(P.ViewChannel | P.SendMessages);
    await t.settle();
    expect((await automod(t, 'wlacz', 'spam')).text).toContain('Botowi brakuje uprawnień: „Zarządzanie serwerem”');
    expect(rules(t)).toEqual([]);
  });
});

describe('/ogloszenie', () => {
  const TEXT = '**Ważne:** jutro nie ma koła. KANAREK';
  const messages = (t: Scene) => t.discord.messagesIn(t.channels.general.id);

  /** Polecenie i wypełniony formularz. Oddaje podgląd. */
  async function draft(t: Scene, options: Record<string, string | boolean> = {}, userId = t.users.admin.id) {
    const started = await t.run(t.discord.command(userId, 'ogloszenie', { kanal: t.channels.general.id, ...options }));
    if (!started.modal) throw new Error(`Bot nie pokazał formularza: ${started.text}`);
    return t.run(t.discord.submit(userId, started.modal, { Tytuł: 'Zmiana planu', Treść: TEXT }, t.channels.panel.id));
  }
  const allowPings = (t: Scene) => t.discord.setBotPermissions(BigInt(t.discord.botRole.permissions) | P.MentionEveryone);

  it('pokazuje prywatny podgląd, a po „Wyślij” publikuje bez pingów', async () => {
    const t = await startScene();
    const preview = await draft(t);
    expect(preview.isPrivate).toBe(true);
    expect(preview.text).toContain('### Zmiana planu');
    expect(preview.text).toContain('Powiadomienie dostanie: nikt');
    expect(messages(t)).toEqual([]);

    const sent = await t.run(t.discord.click(t.users.admin.id, preview.last, 'Wyślij'));
    expect(messages(t).map(textOf)).toEqual([`### Zmiana planu\n${TEXT}`]);
    expect(messages(t)[0]?.allowed_mentions).toEqual({ parse: [], roles: [] });
    expect(sent.text).toContain(`/${t.channels.general.id}/${messages(t)[0]?.id}`);
    expect(t.discord.requests.some((request) => request.path.endsWith('/crosspost'))).toBe(false);

    await t.job('event-log');
    const log = t.discord.messagesIn(t.channels.eventLog.id).map(textOf);
    expect(log).toEqual([`Ogłoszenie na kanale <#${t.channels.general.id}>, przez <@${t.users.admin.id}>`]);
    expect(t.logs.join('\n')).not.toContain('KANAREK');
  });

  it('podwójne kliknięcie wysyła raz', async () => {
    const t = await startScene();
    const preview = await draft(t);
    const copy = structuredClone(preview.last);
    t.discord.click(t.users.admin.id, preview.last, 'Wyślij');
    const second = await t.run(t.discord.click(t.users.admin.id, copy, 'Wyślij'));
    expect(messages(t)).toHaveLength(1);
    expect(second.text).toContain('Tego szkicu już nie ma');
  });

  it('pinguje dokładnie wybraną rolę albo wszystkich', async () => {
    const t = await startScene();
    allowPings(t);
    const role = t.discord.addRole('Klub');
    const forRole = await draft(t, { ping: role.id });
    expect(forRole.text).toContain(`Powiadomienie dostanie: <@&${role.id}>`);
    await t.run(t.discord.click(t.users.admin.id, forRole.last, 'Wyślij'));
    expect(messages(t)[0]?.allowed_mentions).toEqual({ parse: [], roles: [role.id] });
    expect(textOf(messages(t)[0] as never)).toContain(`<@&${role.id}>`);

    // Rolę @everyone też da się wybrać z listy ról. Znaczy to samo, co „wszyscy”.
    const everyone: Record<string, string | boolean>[] = [{ wszyscy: true }, { ping: t.guildId }];
    for (const options of everyone) {
      await t.run(t.discord.click(t.users.admin.id, (await draft(t, options)).last, 'Wyślij'));
      expect(messages(t).at(-1)?.allowed_mentions).toEqual({ parse: ['everyone'] });
      expect(textOf(messages(t).at(-1) as never)).toContain('@everyone');
    }
    const both = await t.run(t.discord.command(t.users.admin.id, 'ogloszenie', { kanal: t.channels.general.id, ping: role.id, wszyscy: true }));
    expect(both.text).toContain('Wybierz jedno');
  });

  it('autor nie skasuje przez /moje-dane śladu po ogłoszeniu', async () => {
    const t = await startScene();
    const preview = await draft(t);
    await t.run(t.discord.click(t.users.admin.id, preview.last, 'Wyślij'));
    await t.job('event-log');
    const { subject } = t.ctx.db.prepare('SELECT subject_user_id AS subject FROM posted_messages').get() as { subject: string | null };
    expect(subject).toBeNull();
  });

  it('pilnuje uprawnień osoby i bota na docelowym kanale', async () => {
    const t = await startScene();
    const kanal = t.channels.general.id;
    const role = t.discord.addRole('Klub');
    expect((await t.run(t.discord.command(t.users.ala.id, 'ogloszenie', { kanal }, { force: true }))).text).toContain('Zarządzanie serwerem');

    const manager = t.discord.addMember('Zarzad', [t.discord.addRole('Zarząd', { permissions: P.ManageGuild, position: 35 })]);
    expect((await t.run(t.discord.command(manager.id, 'ogloszenie', { kanal: t.channels.caseLog.id }))).text).toContain('Nie masz w kanale');
    const pings: Record<string, string | boolean>[] = [{ ping: role.id }, { wszyscy: true }];
    for (const options of pings) {
      const outcome = await t.run(t.discord.command(manager.id, 'ogloszenie', { kanal, ...options }));
      expect(outcome.modal).toBeUndefined();
      expect(outcome.text).toContain('Nie masz w kanale');
      expect(outcome.text).toContain('Wzmianka @everyone');
    }
    // Osoba może pingować, ale bot nie. Bez tego sprawdzenia ogłoszenie wyszłoby bez powiadomienia.
    expect((await t.run(t.discord.command(t.users.admin.id, 'ogloszenie', { kanal, ping: role.id }))).text).toContain('Botowi brakuje w kanale');
  });

  it('sprawdza uprawnienia jeszcze raz przy wysyłaniu', async () => {
    const t = await startScene();
    const role = t.discord.addRole('Zarząd', { permissions: P.ManageGuild, position: 35 });
    const manager = t.discord.addMember('Zarzad', [role]);
    const preview = await draft(t, {}, manager.id);
    t.discord.setRoles(manager.id, []);
    expect((await t.run(t.discord.click(manager.id, preview.last, 'Wyślij'))).text).toContain('Zarządzanie serwerem');
    expect(messages(t)).toEqual([]);
  });

  it('szkic należy do autora, a po 15 minutach albo po anulowaniu znika', async () => {
    const t = await startScene();
    const { admin } = t.users;
    const preview = await draft(t);
    expect((await t.run(t.discord.click(t.discord.guild.owner_id, preview.last, 'Wyślij'))).text).toContain('Tego szkicu już nie ma');
    const copy = structuredClone(preview.last);
    expect((await t.run(t.discord.click(admin.id, preview.last, 'Anuluj'))).text).toContain('Anulowano');
    expect((await t.run(t.discord.click(admin.id, copy, 'Wyślij'))).text).toContain('Tego szkicu już nie ma');

    const late = await draft(t);
    t.advance(15 * MINUTE);
    expect((await t.run(t.discord.click(admin.id, late.last, 'Wyślij'))).text).toContain('Tego szkicu już nie ma');
    expect(messages(t)).toEqual([]);
  });

  it('po błędzie Discorda szkic wraca i można spróbować jeszcze raz', async () => {
    const t = await startScene();
    const preview = await draft(t);
    t.discord.failNext('POST', new RegExp(`/channels/${t.channels.general.id}/messages$`), 50_013);
    const failed = await t.run(t.discord.click(t.users.admin.id, preview.last, 'Wyślij'));
    expect(failed.text).toContain('Bot nie ma do tego uprawnień');
    expect(messages(t)).toEqual([]);
    expect(t.logs.join('\n')).not.toContain('KANAREK');
    await t.run(t.discord.click(t.users.admin.id, preview.last, 'Wyślij'));
    expect(messages(t)).toHaveLength(1);
  });
});
