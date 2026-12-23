import type { FeatureFactory } from '../core/types.js';
import { createCommunity } from './community/index.js';
import { createGorka } from './gorka/index.js';
import { createModeration } from './moderation/index.js';
import { createPrivacy } from './privacy/index.js';
import { createSetup } from './setup/index.js';
import { createTickets } from './tickets/index.js';

/** Wszystkie funkcje bota. Nową dopisz tutaj, resztę podepnie src/bot.ts. */
export const features: readonly FeatureFactory[] = [createTickets, createModeration, createSetup, createCommunity, createGorka, createPrivacy];
