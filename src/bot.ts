import { createHash } from 'node:crypto';
import { Client, Events, GatewayIntentBits, Options, type Guild } from 'discord.js';
import type { Env } from './core/env.js';
import { on } from './core/events.js';
import { JobRunner } from './core/jobs.js';
import { recoverJournal } from './core/journal.js';
import { InFlight, KeyedLock } from './core/lock.js';
import type { Logger } from './core/log.js';
import { Router } from './core/router.js';
import type { AppContext, Feature } from './core/types.js';
import { openDatabase } from './db/open.js';
import { features as factories } from './features/index.js';
import { SettingsStore } from './settings/store.js';

export interface Bot {
  ctx: AppContext;
  features: readonly Feature[];
  start(options?: { jobs?: boolean }): Promise<void>;
  stop(): Promise<void>;
}

export function createBot(env: Env, log: Logger): Bot {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      // Uprzywilejowany: rola startowa, powitania, wykrycie, że autor ticketu wyszedł.
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildModeration,
      // Zmiany własnych emoji serwera. Panel ról z usuniętym emoji Discord odrzuca w całości.
      GatewayIntentBits.GuildExpressions,
      GatewayIntentBits.GuildMessages,
      // Uprzywilejowany: bez niego transkrypty i filtry /wyczysc widzą puste wiadomości.
      GatewayIntentBits.MessageContent,
    ],
    // Nic, co bot wysyła, nikogo nie pinguje, chyba że kod wprost wskaże konkretne ID.
    allowedMentions: { parse: [], repliedUser: false },
    // Treści wiadomości uczniów nie leżą w pamięci bota.
    makeCache: Options.cacheWithLimits({ ...Options.DefaultMakeCacheSettings, MessageManager: 0 }),
    ...(env.DISCORD_API_URL && { rest: { api: env.DISCORD_API_URL } }),
  });
  const db = openDatabase(env.DATABASE_PATH);
  const ctx: AppContext = {
    client,
    db,
    settings: new SettingsStore(db),
    log,
    locks: new KeyedLock(),
    inFlight: new InFlight(),
    guildIds: env.DISCORD_GUILD_IDS,
    links: env,
    commandList: () => router.commandPayloads(),
  };
  const features = factories.map((create) => create(ctx));
  const router = new Router(ctx, features);
  const jobs = new JobRunner(features.flatMap((feature) => feature.jobs ?? []), log);

  /** Wysyła listę poleceń tylko wtedy, gdy się zmieniła. Nikt nie musi pamiętać o osobnym kroku. */
  async function syncCommands(guild: Guild): Promise<void> {
    const payload = router.commandPayloads();
    const key = `commands:${guild.id}`;
    const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    if (db.prepare('SELECT value FROM meta WHERE key = ?').pluck().get(key) === hash) return;
    await guild.commands.set(payload);
    db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, hash);
    log.info({ guildId: guild.id, count: payload.length }, 'Zaktualizowano polecenia');
  }

  async function setUpGuild(guild: Guild): Promise<void> {
    if (!ctx.guildIds.includes(guild.id)) {
      log.warn({ guildId: guild.id }, 'Bot jest na serwerze spoza DISCORD_GUILD_IDS. Ignoruję go i niczego o nim nie zapisuję');
      return;
    }
    await syncCommands(guild);
  }

  return {
    ctx,
    features,
    async start({ jobs: withJobs = true } = {}) {
      client.on(Events.Error, (err) => log.error({ err }, 'Błąd połączenia z Discordem'));
      for (const feature of features) feature.register?.();
      router.listen();
      on(ctx, Events.GuildCreate, async (guild) => {
        // Po wyrzuceniu i ponownym zaproszeniu Discord nie pamięta poleceń, więc nasz zapis o nich kłamie.
        db.prepare('DELETE FROM meta WHERE key = ?').run(`commands:${guild.id}`);
        await setUpGuild(guild);
      });

      const ready = new Promise<void>((resolve) => client.once(Events.ClientReady, () => resolve()));
      await client.login(env.DISCORD_TOKEN);
      await ready;
      for (const guild of client.guilds.cache.values()) {
        try {
          await setUpGuild(guild);
        } catch (err) {
          // Kłopot z jednym serwerem nie może wyłączyć bota na wszystkich. Następny start spróbuje znowu.
          log.error({ err, guildId: guild.id }, 'Nie udało się zarejestrować poleceń');
        }
      }
      for (const id of ctx.guildIds) {
        if (!client.guilds.cache.has(id)) log.warn({ guildId: id }, 'Bota nie ma na tym serwerze. Zaproś go albo popraw DISCORD_GUILD_IDS');
      }
      await recoverJournal(ctx);
      for (const feature of features) {
        try {
          await feature.onReady?.();
        } catch (err) {
          log.error({ err, feature: feature.name }, 'Błąd przy starcie funkcji');
        }
      }
      if (withJobs) jobs.start();
      log.info({ guilds: client.guilds.cache.size }, 'Bot działa');
    },
    async stop() {
      // Najpierw przestajemy przyjmować nowe zdarzenia, potem kończymy zaczęte akcje, na końcu baza.
      client.removeAllListeners(Events.InteractionCreate);
      await jobs.stop();
      await ctx.inFlight.idle();
      await client.destroy();
      db.close();
    },
  };
}
