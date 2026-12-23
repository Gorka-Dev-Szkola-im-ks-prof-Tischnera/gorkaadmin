import { UserError } from '../../core/errors.js';
import type { DmState } from '../../core/dm.js';
import { nextNumber } from '../../db/counters.js';
import type { Db } from '../../db/open.js';

export type CaseType = 'warn' | 'timeout' | 'untimeout' | 'kick' | 'ban' | 'unban';
export type CaseState = 'pending' | 'done' | 'failed' | 'unknown';

export interface Case {
  guildId: string;
  number: number;
  type: CaseType;
  state: CaseState;
  targetId: string;
  moderatorId: string;
  reason: string;
  durationMs: number | null;
  dmState: DmState | 'none';
  createdAt: number;
  endedAt: number | null;
  revokedAt: number | null;
  revokedBy: string | null;
  revokeReason: string | null;
}

const COLUMNS = `guild_id AS guildId, number, type, state, target_id AS targetId, moderator_id AS moderatorId, reason, duration_ms AS durationMs,
  dm_state AS dmState, created_at AS createdAt, ended_at AS endedAt, revoked_at AS revokedAt, revoked_by AS revokedBy, revoke_reason AS revokeReason`;

export type NewCase = Pick<Case, 'guildId' | 'type' | 'targetId' | 'moderatorId' | 'reason' | 'durationMs'>;

/** Zapisuje zamiar, zanim cokolwiek stanie się na Discordzie. Na jedną osobę może trwać jedna akcja naraz. */
export function openCase(db: Db, data: NewCase): Case {
  return db
    .transaction(() => {
      const busy = db.prepare("SELECT 1 FROM cases WHERE guild_id = ? AND target_id = ? AND state = 'pending'").get(data.guildId, data.targetId);
      if (busy) throw new UserError('Inna akcja wobec tej osoby właśnie trwa. Poczekaj chwilę i sprawdź jej historię przez `/sprawa historia`.');
      return db
        .prepare(
          `INSERT INTO cases (guild_id, number, type, state, target_id, moderator_id, reason, duration_ms, created_at)
           VALUES (@guildId, @number, @type, 'pending', @targetId, @moderatorId, @reason, @durationMs, @createdAt) RETURNING ${COLUMNS}`,
        )
        .get({ ...data, number: nextNumber(db, data.guildId, 'case'), createdAt: Date.now() }) as Case;
    })
    .immediate();
}

export function setState(db: Db, { guildId, number }: Case, state: CaseState): Case {
  return db.prepare(`UPDATE cases SET state = ? WHERE guild_id = ? AND number = ? RETURNING ${COLUMNS}`).get(state, guildId, number) as Case;
}

export function setDmState(db: Db, { guildId, number }: Case, dmState: DmState): Case {
  return db.prepare(`UPDATE cases SET dm_state = ? WHERE guild_id = ? AND number = ? RETURNING ${COLUMNS}`).get(dmState, guildId, number) as Case;
}

export function setReason(db: Db, { guildId, number }: Case, reason: string): Case {
  return db.prepare(`UPDATE cases SET reason = ? WHERE guild_id = ? AND number = ? RETURNING ${COLUMNS}`).get(reason, guildId, number) as Case;
}

export function revoke(db: Db, { guildId, number }: Case, by: string, reason: string): Case {
  return db
    .prepare(`UPDATE cases SET revoked_at = ?, revoked_by = ?, revoke_reason = ? WHERE guild_id = ? AND number = ? RETURNING ${COLUMNS}`)
    .get(Date.now(), by, reason, guildId, number) as Case;
}

export function getCase(db: Db, guildId: string, number: number): Case {
  const row = db.prepare(`SELECT ${COLUMNS} FROM cases WHERE guild_id = ? AND number = ?`).get(guildId, number) as Case | undefined;
  if (!row) throw new UserError(`Nie ma sprawy #${number}. Numery znajdziesz przez \`/sprawa historia\`.`);
  return row;
}

/** Sprawy przerwane w połowie, bo bot padł między zapisem a odpowiedzią Discorda. */
export function pendingCases(db: Db): Case[] {
  return db.prepare(`SELECT ${COLUMNS} FROM cases WHERE state = 'pending'`).all() as Case[];
}

/** Nieudane pomijamy: nic się nie stało, więc nie mogą obciążać tej osoby. */
export function countCases(db: Db, guildId: string, targetId: string): number {
  return db.prepare("SELECT count(*) FROM cases WHERE guild_id = ? AND target_id = ? AND state <> 'failed'").pluck().get(guildId, targetId) as number;
}

export function listCases(db: Db, guildId: string, targetId: string, limit: number, offset: number): Case[] {
  return db
    .prepare(`SELECT ${COLUMNS} FROM cases WHERE guild_id = ? AND target_id = ? AND state <> 'failed' ORDER BY number DESC LIMIT ? OFFSET ?`)
    .all(guildId, targetId, limit, offset) as Case[];
}

export function countActiveWarnings(db: Db, guildId: string, targetId: string): number {
  return db
    .prepare("SELECT count(*) FROM cases WHERE guild_id = ? AND target_id = ? AND type = 'warn' AND state = 'done' AND revoked_at IS NULL")
    .pluck()
    .get(guildId, targetId) as number;
}

/**
 * Zapisuje koniec bana. Wywołuj zawsze, gdy Discord mówi, że bana nie ma: także przed nowym banem,
 * bo ktoś mógł zdjąć poprzedni ręcznie, gdy bot nie działał. Dzięki temu aktywny jest najwyżej jeden.
 */
export function closeBan(db: Db, guildId: string, targetId: string): void {
  db.prepare("UPDATE cases SET ended_at = ? WHERE guild_id = ? AND target_id = ? AND type = 'ban' AND state IN ('done', 'unknown') AND ended_at IS NULL").run(Date.now(), guildId, targetId);
}
