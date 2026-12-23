import type { FeatureFactory } from '../../core/types.js';
import { GameApi } from './game-api.js';
import { createGame } from './game.js';
import { createGameNews } from './news.js';
import { createVerification } from './verify.js';

/** Połączenie z innymi projektami Górka Dev: GórkaGuesser i GorkaAPI. */
export const createGorka: FeatureFactory = (ctx) => {
  const api = new GameApi(ctx);
  const game = createGame(ctx, api);
  const verification = createVerification(ctx);
  return {
    name: 'gorka',
    commands: [game.command, verification.command],
    buttons: { ...game.buttons, ...verification.buttons },
    modals: verification.modals,
    register: () => verification.register(),
    jobs: [createGameNews(ctx, api)],
  };
};
