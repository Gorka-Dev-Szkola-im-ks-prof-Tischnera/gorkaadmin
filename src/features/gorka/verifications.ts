import { createHash } from 'node:crypto';
import type { Guild } from 'discord.js';
import { isDiscordError, isGone } from '../../core/errors.js';
import { DAY } from '../../core/time.js';
import type { AppContext } from '../../core/types.js';
import type { Db } from '../../db/open.js';
import { Bindings } from '../../settings/sections.js';

/** Po roku trzeba potwierdzić konto jeszcze raz, bo ktoś mógł skończyć szkołę. */
export const VALID_FOR = 365 * DAY;

export const verifiedAt = (db: Db, guildId: string, userId: string) =>
  db.prepare('SELECT verified_at FROM verifications WHERE guild_id = ? AND user_id = ?').pluck().get(guildId, userId) as number | undefined;

/** Oddaje false, gdy to konto szkolne potwierdziło już kogoś innego na tym serwerze. */
export function saveVerification(db: Db, guildId: string, userId: string, account: string): boolean {
  const hash = createHash('sha256').update(`${guildId}:${account}`).digest('hex');
  return db.transaction(() => {
    const owner = db.prepare('SELECT user_id FROM verifications WHERE guild_id = ? AND account_hash = ?').pluck().get(guildId, hash);
    if (owner !== undefined && owner !== userId) return false;
    db.prepare(
      `INSERT INTO verifications (guild_id, user_id, account_hash, verified_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (guild_id, user_id) DO UPDATE SET account_hash = excluded.account_hash, verified_at = excluded.verified_at`,
    ).run(guildId, userId, hash, Date.now());
    return true;
  })();
}

/** Najpierw rola, potem wiersz. W odwrotnej kolejności awaria zostawiłaby rolę, o której nikt nie pamięta. */
export async function dropVerification(ctx: AppContext, guild: Guild, userId: string): Promise<void> {
  const { verifiedRoleId } = ctx.settings.get(guild.id, Bindings);
  if (verifiedRoleId && guild.roles.cache.has(verifiedRoleId)) {
    try {
      await guild.members.removeRole({ user: userId, role: verifiedRoleId, reason: 'Koniec weryfikacji' });
    } catch (err) {
      if (!isGone(err)) throw err;
    }
  }
  ctx.db.prepare('DELETE FROM verifications WHERE guild_id = ? AND user_id = ?').run(guild.id, userId);
}

/** Sprzątanie: weryfikacje starsze niż rok i osoby, których już nie ma na serwerze. */
export async function sweepVerifications(ctx: AppContext, guild: Guild): Promise<void> {
  const rows = ctx.db.prepare('SELECT user_id AS userId, verified_at AS at FROM verifications WHERE guild_id = ?').all(guild.id) as { userId: string; at: number }[];
  for (const { userId, at } of rows) {
    try {
      if (at + VALID_FOR <= Date.now() || !(await isMember(guild, userId))) await dropVerification(ctx, guild, userId);
    } catch (err) {
      if (!isDiscordError(err)) throw err;
      ctx.log.warn({ err, guildId: guild.id }, 'Nie udało się zakończyć weryfikacji, spróbuję później');
    }
  }
}

async function isMember(guild: Guild, userId: string): Promise<boolean> {
  if (guild.members.cache.has(userId)) return true;
  try {
    await guild.members.fetch({ user: userId, force: true });
    return true;
  } catch (err) {
    if (isGone(err)) return false;
    throw err;
  }
}
