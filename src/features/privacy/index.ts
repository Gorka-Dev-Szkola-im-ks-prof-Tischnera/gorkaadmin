import { Events } from 'discord.js';
import { on } from '../../core/events.js';
import { HOUR } from '../../core/time.js';
import type { FeatureFactory } from '../../core/types.js';
import { createDataCommands } from './commands.js';
import { RetentionSweep } from './retention.js';

export const createPrivacy: FeatureFactory = (ctx) => {
  const sweep = new RetentionSweep(ctx);
  return {
    name: 'privacy',
    ...createDataCommands(ctx),
    register() {
      on(ctx, Events.GuildDelete, () => sweep.trackDepartures());
      on(ctx, Events.GuildCreate, () => sweep.trackDepartures());
    },
    onReady() {
      // Bez czekania: przy dużych zaległościach kasowanie trwa minuty, a reszta bota ma już działać.
      ctx.inFlight.track(sweep.run().catch((err: unknown) => ctx.log.error({ err }, 'Błąd sprzątania po starcie')));
      return Promise.resolve();
    },
    jobs: [{ name: 'retencja', everyMs: HOUR, run: () => sweep.run() }],
  };
};
