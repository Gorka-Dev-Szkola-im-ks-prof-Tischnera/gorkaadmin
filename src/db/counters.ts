import type { Db } from './open.js';

/**
 * Następny numer ticketu albo sprawy na serwerze. Wywołuj w tej samej transakcji, w której
 * powstaje wiersz: gdy zapis się nie uda, numer wraca i w numeracji nie ma dziur.
 */
export function nextNumber(db: Db, guildId: string, name: 'ticket' | 'case'): number {
  return db
    .prepare(
      `INSERT INTO guild_counters (guild_id, name, value) VALUES (?, ?, 1)
       ON CONFLICT (guild_id, name) DO UPDATE SET value = value + 1 RETURNING value`,
    )
    .pluck()
    .get(guildId, name) as number;
}
