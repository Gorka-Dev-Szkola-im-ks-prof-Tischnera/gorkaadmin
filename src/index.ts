import { Events } from 'discord.js';
import { createBot } from './bot.js';
import { ConfigError, loadEnv } from './core/env.js';
import { createLogger } from './core/log.js';

const bootLog = createLogger('info');

try {
  const env = loadEnv();
  const log = createLogger(env.LOG_LEVEL);
  const bot = createBot(env, log);

  // Domyślny wydruk Node pokazałby całe ciało żądania, czyli tekst napisany przez ucznia.
  process.on('unhandledRejection', (err) => log.error({ err }, 'Nieobsłużony błąd'));
  process.on('uncaughtException', (err) => {
    log.fatal({ err }, 'Błąd krytyczny, kończę pracę');
    process.exit(1);
  });

  // discord.js wysyła to tylko wtedy, gdy nie połączy się już sam, np. po zmianie tokenu.
  // Bez wyjścia proces wisiałby bez połączenia, a hosting myślałby, że wszystko działa.
  bot.ctx.client.on(Events.ShardDisconnect, ({ code }) => {
    log.fatal({ code }, 'Discord rozłączył bota na stałe, kończę pracę');
    process.exit(1);
  });

  let stopping = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      log.info({ signal }, 'Zamykam bota');
      void bot.stop().then(
        () => process.exit(0),
        (err: unknown) => {
          log.error({ err }, 'Błąd przy zamykaniu');
          process.exit(1);
        },
      );
    });
  }

  await bot.start();
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof ConfigError) {
    process.stderr.write(`${message}\n`);
  } else if (/disallowed intents/i.test(message)) {
    bootLog.fatal('Discord odrzucił połączenie. W Developer Portal > Bot włącz „Server Members Intent” i „Message Content Intent”.');
  } else if (/invalid token/i.test(message)) {
    bootLog.fatal('Discord odrzucił token. Sprawdź DISCORD_TOKEN albo wygeneruj nowy w Developer Portal > Bot.');
  } else {
    bootLog.fatal({ err }, message);
  }
  process.exit(1);
}
