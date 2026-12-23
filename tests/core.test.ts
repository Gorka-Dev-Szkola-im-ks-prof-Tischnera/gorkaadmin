import { describe, expect, it } from 'vitest';
import { customId, parseCustomId } from '../src/core/custom-id.js';
import { loadEnv } from '../src/core/env.js';
import { createLogger } from '../src/core/log.js';
import { KeyedLock } from '../src/core/lock.js';
import { clean, plural, safe, slugify, truncate } from '../src/core/text.js';
import { formatDuration, HOUR, MINUTE, parseDuration } from '../src/core/time.js';
import { nextNumber } from '../src/db/counters.js';
import { migrate, openDatabase } from '../src/db/open.js';
import { Bindings, Tickets } from '../src/settings/sections.js';
import { SettingsStore } from '../src/settings/store.js';
import { startBot } from './support/harness.js';

describe('teksty', () => {
  it.each([
    ['[Darmowe nitro](https://evil.example)', '\\[Darmowe nitro\\]\\(https\\://evil.example\\)'],
    ['\\[x](https://evil.example)', '\\\\\\[x\\]\\(https\\://evil.example\\)'],
    ['@everyone <@&123> <#5>', '\\@everyone \\<\\@&123\\> \\<\\#5\\>'],
    ['# nagłówek\n- lista\n1. punkt', '\\# nagłówek\n\\- lista\n1\\. punkt'],
    ['```js\nx```', '\\`\\`\\`js\nx\\`\\`\\`'],
  ])('unieszkodliwia %j', (input, expected) => {
    expect(safe(input)).toBe(expected);
  });

  it('usuwa znaki, których nie widać', () => {
    expect(clean('admin\u202Egnp.exe\u200B\u0007')).toBe('admingnp.exe');
  });

  it('nie rozcina emoji przy skracaniu', () => {
    expect(truncate('ab😀cd', 4)).toBe('ab…');
  });

  it('odmienia liczebniki i robi nazwy kanałów', () => {
    const count = (n: number) => plural(n, 'ticket', 'tickety', 'ticketów');
    expect([1, 2, 5, 12, 22, 112].map(count)).toEqual(['1 ticket', '2 tickety', '5 ticketów', '12 ticketów', '22 tickety', '112 ticketów']);
    expect(slugify('Zgłoszenie błędu: Łódź!')).toBe('zgloszenie-bledu-lodz');
  });
});

describe('czas', () => {
  it('czyta czas z jednostką i odrzuca resztę', () => {
    expect(parseDuration('1d 12h')).toBe(36 * HOUR);
    expect(parseDuration('90m')).toBe(90 * MINUTE);
    for (const wrong of ['10', '', 'jutro', '5x', '-1h', '0m']) expect(parseDuration(wrong)).toBeNull();
  });
  it('zapisuje czas po polsku', () => {
    expect(formatDuration(90 * MINUTE)).toBe('1 godz. 30 min');
    expect(formatDuration(48 * HOUR)).toBe('2 dni');
  });
});

describe('custom_id', () => {
  it('przechodzi w obie strony i rozpoznaje stare oraz obce id', () => {
    expect(parseCustomId(customId('ticket.close', 12))).toEqual({ status: 'ok', action: 'ticket.close', args: ['12'] });
    expect(parseCustomId('ga0:ticket.close:12')).toEqual({ status: 'outdated' });
    expect(parseCustomId('inny-bot')).toEqual({ status: 'foreign' });
    expect(() => customId('x', 'a:b')).toThrow();
    expect(() => customId('x', 'a'.repeat(100))).toThrow();
  });
});

describe('konfiguracja', () => {
  it('wypisuje wszystkie problemy naraz i nie pokazuje wartości', () => {
    const read = () => loadEnv({ DISCORD_TOKEN: 'krotki-sekret', DISCORD_GUILD_IDS: 'abc' });
    expect(read).toThrow(/DISCORD_TOKEN[\s\S]*DISCORD_GUILD_IDS/);
    expect(read).not.toThrow(/krotki-sekret/);
  });
  it('puste wartości traktuje jak brak', () => {
    const env = loadEnv({ DISCORD_TOKEN: 'x'.repeat(30), DISCORD_GUILD_IDS: '123456789012345678, 123456789012345678', DATABASE_PATH: '', LOG_LEVEL: '' });
    expect(env).toMatchObject({ DISCORD_GUILD_IDS: ['123456789012345678'], DATABASE_PATH: './data/gorkaadmin.db', LOG_LEVEL: 'info' });
  });
});

describe('baza', () => {
  it('migruje raz, a ustawienia mają wartości domyślne', () => {
    const db = openDatabase(':memory:');
    expect(migrate(db)).toEqual([]);
    const settings = new SettingsStore(db);
    expect(settings.get('1', Tickets).maxPerUser).toBe(2);
    settings.update('1', Bindings, { moderatorRoleId: '5' });
    settings.update('1', Bindings, { ticketRoleId: '6' });
    expect(settings.get('1', Bindings)).toMatchObject({ moderatorRoleId: '5', ticketRoleId: '6' });
    expect(settings.get('2', Bindings).moderatorRoleId).toBeNull();
    expect(() => settings.update('1', Tickets, { maxPerUser: 99 })).toThrow();
  });
  it('po wycofaniu transakcji numer wraca do puli', () => {
    const db = openDatabase(':memory:');
    expect(nextNumber(db, '1', 'case')).toBe(1);
    expect(() => db.transaction(() => { nextNumber(db, '1', 'case'); throw new Error('cofnij'); })()).toThrow('cofnij');
    expect(nextNumber(db, '1', 'case')).toBe(2);
    expect(nextNumber(db, '2', 'case')).toBe(1);
  });
});

it('blokada kolejkuje ten sam klucz i przeżywa błąd', async () => {
  const lock = new KeyedLock();
  const order: string[] = [];
  const first = lock.run('a', async () => { await new Promise((resolve) => setTimeout(resolve, 20)); order.push('pierwsze'); throw new Error('x'); });
  const second = lock.run('a', () => { order.push('drugie'); return Promise.resolve(); });
  await lock.run('b', () => { order.push('inny klucz'); return Promise.resolve(); });
  await expect(first).rejects.toThrow('x');
  await second;
  expect(order).toEqual(['inny klucz', 'pierwsze', 'drugie']);
});

it('log błędu nie zawiera ciała żądania', () => {
  const lines: string[] = [];
  const log = createLogger('info', { write: (line: string) => void lines.push(line) });
  const err = Object.assign(new Error('Invalid Form Body'), { code: 50035, requestBody: { json: { content: 'KANAREK' } }, url: 'https://discord.com/token-KANAREK' });
  log.error({ err }, 'błąd');
  log.error({ error: err }, 'błąd');
  expect(lines.join('')).toContain('50035');
  expect(lines.join('')).not.toContain('KANAREK');
});

it('bot łączy się z atrapą i ignoruje podrobione przyciski', async () => {
  const t = await startBot();
  const uczen = t.discord.addMember('Ala');
  const channel = t.discord.addChannel('ogolny');
  await t.settle();
  const outdated = await t.run(t.discord.forgeClick(uczen.id, 'ga0:cos:1', channel.id));
  expect(outdated.isPrivate).toBe(true);
  expect(outdated.text).toContain('starszej wersji');
  const foreign = await t.run(t.discord.forgeClick(uczen.id, 'inny-bot', channel.id));
  expect(foreign.acknowledged).toBe(false);
});
