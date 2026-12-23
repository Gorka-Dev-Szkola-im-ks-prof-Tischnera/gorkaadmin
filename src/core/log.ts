import { pino, type DestinationStream, type Logger } from 'pino';

export type { Logger } from 'pino';

/**
 * Do logów trafiają tylko identyfikatory i nazwy akcji. Treść wiadomości, odpowiedzi
 * z formularzy i powody kar zostają na Discordzie: logi czyta każdy, kto ma dostęp do hostingu.
 */
const REDACT = ['token', '*.token', 'DISCORD_TOKEN', '*.DISCORD_TOKEN', 'content', '*.content', 'requestBody', '*.requestBody'];

export function createLogger(level: string, destination?: DestinationStream): Logger {
  const options = { level, base: undefined, redact: { paths: REDACT, censor: '[ukryte]' }, serializers: { err: serializeError, error: serializeError } };
  return destination ? pino(options, destination) : pino(options);
}

/**
 * DiscordAPIError niesie całe ciało żądania (`requestBody`), a w adresie potrafi mieć token
 * interakcji. Domyślny serializer pino wypisałby jedno i drugie.
 */
export function serializeError(err: unknown): unknown {
  if (!(err instanceof Error)) return { message: String(err) };
  const { code, status, method } = err as Error & { code?: unknown; status?: unknown; method?: unknown };
  return {
    type: err.name,
    message: err.message,
    stack: err.stack,
    ...(code !== undefined && { code }),
    ...(status !== undefined && { status }),
    ...(method !== undefined && { method }),
    ...(err.cause !== undefined && { cause: serializeError(err.cause) }),
  };
}
