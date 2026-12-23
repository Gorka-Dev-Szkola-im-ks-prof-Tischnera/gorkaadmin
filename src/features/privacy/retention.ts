import { Routes, type Guild } from 'discord.js';
import { isGone } from '../../core/errors.js';
import { DAY } from '../../core/time.js';
import type { AppContext } from '../../core/types.js';
import type { Db } from '../../db/open.js';
import { Retention } from '../../settings/sections.js';
import { sweepVerifications } from '../gorka/verifications.js';
import { closeBan } from '../moderation/cases.js';
import { BATCH, deletePosted, forgetDeleted, type PostedMessage } from './posted.js';
import { CASE_CLOCK, TICKET_FINISHED } from './tables.js';

/** Tyle czekamy z usunięciem danych serwera, z którego wyrzucono bota. Pomyłkę da się w tym czasie cofnąć. */
const GRACE_AFTER_LEAVING = 7 * DAY;
/** Po tylu nieudanych próbach zakładamy, że samo się nie naprawi i ktoś musi zajrzeć. */
const STUCK_AFTER = 5;

/** Bierzemy je ze schematu bazy, żeby nowa tabela sama trafiła do sprzątania. */
function guildTables(db: Db): string[] {
  return db.prepare("SELECT t.name FROM sqlite_schema t JOIN pragma_table_info(t.name) c ON c.name = 'guild_id' WHERE t.type = 'table'").pluck().all() as string[];
}

function guildsInDatabase(db: Db): string[] {
  return db.prepare(guildTables(db).map((table) => `SELECT guild_id FROM ${table}`).join(' UNION ')).pluck().all() as string[];
}

/** Sprzątanie: kasuje z bazy i z Discorda to, czemu minął termin. */
export class RetentionSweep {
  private readonly warnedAt = new Map<string, number>();

  constructor(private readonly ctx: AppContext) {}

  /** Przebieg po starcie i przebieg z zegara mogą się spotkać, dlatego idą po kolei. */
  run(): Promise<void> {
    return this.ctx.locks.run('retencja', async () => {
      this.trackDepartures();
      this.eraseLeftGuilds();
      for (const guildId of guildsInDatabase(this.ctx.db)) {
        this.expireRows(guildId);
        const guild = this.ctx.client.guilds.cache.get(guildId);
        // W czasie awarii każda próba by się nie udała i nabiła licznik błędów.
        if (!guild?.available) continue;
        await this.deleteDueMessages(guild);
        await this.dropOrphanedLocks(guild);
        await this.closeLiftedBans(guild);
        await sweepVerifications(this.ctx, guild);
      }
      forgetDeleted(this.ctx);
    });
  }

  /**
   * Zaczyna odliczanie dla serwerów, na których bota już nie ma, i kasuje je, gdy bot wrócił.
   * Serwer w czasie awarii Discorda zostaje w pamięci klienta jako niedostępny, więc nie wygląda na opuszczony.
   * Porównanie całej listy wykrywa też wyrzucenie w czasie, gdy bot był wyłączony.
   */
  trackDepartures(): void {
    const { client, db } = this.ctx;
    for (const guildId of guildsInDatabase(db)) {
      if (client.guilds.cache.has(guildId)) db.prepare('DELETE FROM meta WHERE key = ?').run(`left:${guildId}`);
      else db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').run(`left:${guildId}`, String(Date.now()));
    }
  }

  private eraseLeftGuilds(): void {
    const { db, log } = this.ctx;
    const due = db.prepare("SELECT substr(key, 6) FROM meta WHERE key LIKE 'left:%' AND CAST(value AS INTEGER) <= ?").pluck().all(Date.now() - GRACE_AFTER_LEAVING) as string[];
    for (const guildId of due) {
      db.transaction(() => {
        // Tabele wskazują na siebie nawzajem. Zgodność sprawdzi dopiero koniec transakcji, więc kolejność nie ma znaczenia.
        db.pragma('defer_foreign_keys = ON');
        for (const table of guildTables(db)) db.prepare(`DELETE FROM ${table} WHERE guild_id = ?`).run(guildId);
        db.prepare('DELETE FROM meta WHERE key IN (?, ?)').run(`left:${guildId}`, `commands:${guildId}`);
      })();
      log.info({ guildId }, 'Bota nie ma na serwerze od 7 dni. Usunięto wszystkie dane tego serwera');
    }
  }

  private expireRows(guildId: string): void {
    const { db, settings } = this.ctx;
    const now = Date.now();
    const { ticketDays, caseDays, eventDays } = settings.get(guildId, Retention);
    db.transaction(() => {
      // Termin zapisany przy wiadomości jest z dnia wysłania. Skrócenie go w ustawieniach ma objąć też stare wpisy.
      for (const [kind, days] of [['transcript', ticketDays], ['case', caseDays], ['event', eventDays]] as const) {
        db.prepare('UPDATE posted_messages SET delete_after = min(delete_after, created_at + ?) WHERE guild_id = ? AND kind = ?').run(days * DAY, guildId, kind);
      }
      const expire = (table: string, kind: string, expired: string, cutoff: number) => {
        // Wpis w dzienniku nie może przeżyć sprawy ani ticketu, o którym jest.
        db.prepare(
          `UPDATE posted_messages SET delete_after = min(delete_after, ?) WHERE guild_id = ? AND kind = ?
           AND ref_number IN (SELECT number FROM ${table} WHERE guild_id = ? AND ${expired})`,
        ).run(now, guildId, kind, guildId, cutoff);
        db.prepare(`DELETE FROM ${table} WHERE guild_id = ? AND ${expired}`).run(guildId, cutoff);
      };
      expire('tickets', 'transcript', `${TICKET_FINISHED} AND deleted_at <= ?`, now - ticketDays * DAY);
      expire('cases', 'case', `${CASE_CLOCK} <= ?`, now - caseDays * DAY);
      db.prepare('DELETE FROM ticket_blocks WHERE guild_id = ? AND expires_at <= ?').run(guildId, now);
    })();
  }

  private async deleteDueMessages(guild: Guild): Promise<void> {
    const { db, log } = this.ctx;
    const due = db
      // Najpierw te, z którymi nie było kłopotu. Inaczej 100 wiadomości z niedostępnego kanału zatrzymałoby resztę.
      .prepare('SELECT message_id AS messageId, channel_id AS channelId FROM posted_messages WHERE guild_id = ? AND delete_after <= ? ORDER BY failures, delete_after LIMIT ?')
      .all(guild.id, Date.now(), BATCH) as PostedMessage[];
    await deletePosted(this.ctx, due);

    const stuck = db.prepare('SELECT channel_id AS channelId, count(*) AS count FROM posted_messages WHERE guild_id = ? AND failures >= ? GROUP BY channel_id').all(guild.id, STUCK_AFTER);
    if (!stuck.length || Date.now() - (this.warnedAt.get(guild.id) ?? 0) < DAY) return;
    this.warnedAt.set(guild.id, Date.now());
    log.warn({ guildId: guild.id, stuck }, 'Nie mogę usunąć starych wiadomości bota. Sprawdź, czy bot widzi te kanały');
  }

  /** Blokada kanału, którego nie ma, zostałaby w bazie na zawsze razem z ID moderatora. */
  private async dropOrphanedLocks(guild: Guild): Promise<void> {
    const { db } = this.ctx;
    const channelIds = db.prepare('SELECT channel_id FROM channel_locks WHERE guild_id = ?').pluck().all(guild.id) as string[];
    for (const channelId of channelIds.filter((id) => !guild.channels.cache.has(id))) {
      if (await this.isMissing(Routes.channel(channelId))) db.prepare('DELETE FROM channel_locks WHERE guild_id = ? AND channel_id = ?').run(guild.id, channelId);
    }
  }

  /** Ktoś mógł zdjąć bana, gdy bot był wyłączony. Bez tego sprawa wyglądałaby na trwającą i została na zawsze. */
  private async closeLiftedBans(guild: Guild): Promise<void> {
    const { db, settings } = this.ctx;
    const cutoff = Date.now() - settings.get(guild.id, Retention).caseDays * DAY;
    const targetIds = db.prepare(`SELECT DISTINCT target_id FROM cases WHERE guild_id = ? AND type = 'ban' AND state <> 'pending' AND ${CASE_CLOCK} IS NULL AND created_at <= ?`).pluck().all(guild.id, cutoff) as string[];
    for (const targetId of targetIds) {
      if (await this.isMissing(Routes.guildBan(guild.id, targetId))) closeBan(db, guild.id, targetId);
    }
  }

  /** Czy Discord potwierdza, że tego nie ma. Brak dostępu albo awaria niczego nie dowodzi. */
  private async isMissing(route: `/${string}`): Promise<boolean> {
    try {
      await this.ctx.client.rest.get(route);
      return false;
    } catch (err) {
      return isGone(err);
    }
  }
}
