import type { ClientEvents } from 'discord.js';
import type { AppContext } from './types.js';

/**
 * Podpina zdarzenie tak, żeby odrzucona obietnica trafiła do logów. Bez tego jeden błąd
 * w obsłudze zdarzenia kończy cały proces (unhandledRejection).
 */
export function on<K extends keyof ClientEvents>(
  ctx: AppContext,
  event: K,
  handler: (...args: ClientEvents[K]) => Promise<void> | void,
): void {
  ctx.client.on(event, (...args) => {
    const task = (async () => handler(...args))();
    ctx.inFlight.track(task.catch((err: unknown) => ctx.log.error({ err, event }, 'Błąd w obsłudze zdarzenia')));
  });
}
