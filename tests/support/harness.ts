/**
 * Uruchamia prawdziwego bota podłączonego do atrapy Discorda, z bazą w pamięci.
 *
 *   const t = await startBot();
 *   const uczen = t.discord.addMember('Ala');
 *   const wynik = await t.run(t.discord.command(uczen.id, 'pomoc'));
 *   expect(wynik.text).toContain('...');
 */
import { afterEach, beforeEach, vi } from 'vitest';
import { createBot, type Bot } from '../../src/bot.js';
import { loadEnv, type Links } from '../../src/core/env.js';
import { createLogger } from '../../src/core/log.js';
import { REQUIRED_PERMISSIONS } from '../../src/core/permissions.js';
import type { AppContext } from '../../src/core/types.js';
import { PermissionsBitField } from 'discord.js';
import { FakeDiscord, type Outcome } from './fake-discord.js';

export interface TestBot {
  discord: FakeDiscord;
  bot: Bot;
  ctx: AppContext;
  guildId: string;
  /** Wszystko, co bot napisał do logów. Przydaje się do sprawdzenia, że nie ma tam treści od uczniów. */
  logs: string[];
  /** Czeka, aż bot skończy obsługę, i oddaje to, co zobaczył użytkownik. */
  run(outcome: Outcome): Promise<Outcome>;
  /** Czeka, aż bot przetworzy wszystkie zdarzenia i skończy zaczęte akcje. */
  settle(): Promise<void>;
  /** Uruchamia zadanie cykliczne po nazwie. */
  job(name: string): Promise<void>;
  /** Przesuwa zegar całego procesu (Date), bez czekania. */
  advance(ms: number): void;
  /** Zatrzymuje bota i uruchamia nowego na tej samej bazie i tym samym Discordzie. */
  restart(): Promise<TestBot>;
}

const running = new Set<TestBot>();

export interface StartOptions {
  /** Przygotowuje serwer przed połączeniem bota. */
  before?: (discord: FakeDiscord) => void;
  databasePath?: string;
  /** Zmienne dla GórkaGuessera i GorkaAPI. Domyślnie bez tokenów, czyli wyłączone. */
  links?: Partial<Links>;
}

export async function startBot(options: StartOptions = {}): Promise<TestBot> {
  const discord = await FakeDiscord.start();
  discord.setBotPermissions(PermissionsBitField.resolve(REQUIRED_PERMISSIONS));
  options.before?.(discord);
  return connect(discord, options.databasePath ?? ':memory:', options.links);
}

async function connect(discord: FakeDiscord, databasePath: string, links: Partial<Links> = {}): Promise<TestBot> {
  const logs: string[] = [];
  const log = createLogger('debug', { write: (line: string) => void logs.push(line) });
  const env = loadEnv({ DISCORD_TOKEN: 'x'.repeat(40), DISCORD_GUILD_IDS: discord.guild.id, DATABASE_PATH: databasePath, LOG_LEVEL: 'debug', DISCORD_API_URL: discord.apiUrl, ...links });
  const bot = createBot(env, log);
  // discord.js liczy limit 50 żądań na sekundę, a zegar w testach stoi, więc 51. żądanie czekałoby bez końca.
  bot.ctx.client.rest.options.globalRequestsPerSecond = Infinity;
  await bot.start({ jobs: false });

  const settle = async () => {
    let before: number;
    do {
      before = discord.requests.length;
      await discord.flush();
      await bot.ctx.inFlight.idle();
      await discord.flush();
      await bot.ctx.inFlight.idle();
    } while (discord.requests.length !== before);
  };

  const test: TestBot = {
    discord,
    bot,
    ctx: bot.ctx,
    guildId: discord.guild.id,
    logs,
    settle,
    async run(outcome) {
      await settle();
      return outcome;
    },
    async job(name) {
      const job = bot.features.flatMap((feature) => feature.jobs ?? []).find((item) => item.name === name);
      if (!job) throw new Error(`Nie ma zadania ${name}`);
      await job.run();
      await settle();
    },
    advance(ms) {
      vi.setSystemTime(Date.now() + ms);
    },
    async restart() {
      if (databasePath === ':memory:') throw new Error('Do restartu potrzebna jest baza w pliku (databasePath)');
      running.delete(test);
      await bot.stop();
      return connect(discord, databasePath, links);
    },
  };
  await settle();
  running.add(test);
  return test;
}

beforeEach(() => {
  // Tylko Date: prawdziwe setTimeout jest potrzebne sieci i discord.js.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-11T10:00:00+01:00') });
});

afterEach(async () => {
  for (const test of running) {
    running.delete(test);
    await test.bot.stop();
    await test.discord.stop();
  }
  vi.useRealTimers();
});
