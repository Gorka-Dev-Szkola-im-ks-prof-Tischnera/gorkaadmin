import { PermissionFlagsBits as P, SnowflakeUtil, type Guild, type GuildTextBasedChannel, type Message } from 'discord.js';
import { Bindings, Retention } from '../settings/sections.js';
import { isDiscordError, isGone } from './errors.js';
import { DAY, MINUTE } from './time.js';
import type { AppContext } from './types.js';
import type { Card } from './ui.js';

export type JournalKind = 'transcript' | 'case' | 'event';

const CHANNEL = { transcript: 'transcriptChannelId', case: 'caseLogChannelId', event: 'eventLogChannelId' } as const;
const DAYS = { transcript: 'ticketDays', case: 'caseDays', event: 'eventDays' } as const;

export type JournalResult =
  | { ok: true; message: Message<true> }
  /** unset: nie ustawiono kanału. missing: kanału już nie ma. public: widzą go wszyscy, więc nic tam nie wysyłamy. */
  | { ok: false; reason: 'unset' | 'missing' | 'public' | 'forbidden' };

/** Kanał dziennika, o ile bot może tam pisać, a zwykli członkowie go nie widzą. */
export function journalChannel(ctx: AppContext, guild: Guild, kind: JournalKind): GuildTextBasedChannel | Exclude<JournalResult, { ok: true }> {
  const channelId = ctx.settings.get(guild.id, Bindings)[CHANNEL[kind]];
  if (!channelId) return { ok: false, reason: 'unset' };
  const channel = guild.channels.cache.get(channelId);
  if (!channel?.isTextBased()) return { ok: false, reason: 'missing' };
  if (channel.permissionsFor(guild.roles.everyone).has(P.ViewChannel)) return { ok: false, reason: 'public' };
  const me = guild.members.me;
  if (!me || !channel.permissionsFor(me).has([P.ViewChannel, P.SendMessages, P.AttachFiles])) return { ok: false, reason: 'forbidden' };
  return channel;
}

/**
 * Wysyła wpis do prywatnego dziennika i zapamiętuje go w bazie, żeby zadanie czyszczące
 * usunęło go po terminie, a `/moje-dane usun` umiało go znaleźć po osobie, której dotyczy.
 *
 * Brak kanału to zwykły wynik, a nie wyjątek: moderacja ma działać także bez dziennika.
 */
export async function writeJournal(
  ctx: AppContext,
  guild: Guild,
  kind: JournalKind,
  message: Card,
  about: { userId?: string | null; number?: number } = {},
): Promise<JournalResult> {
  const channel = journalChannel(ctx, guild, kind);
  if ('ok' in channel) return channel;
  const intent = ctx.db.prepare('INSERT INTO journal_intents (guild_id, channel_id, created_at) VALUES (?, ?, ?)').run(guild.id, channel.id, Date.now()).lastInsertRowid;
  const forget = ctx.db.prepare('DELETE FROM journal_intents WHERE id = ?');
  try {
    const sent = await channel.send(message);
    ctx.db.transaction(() => {
      forget.run(intent);
      ctx.db.prepare(
        `INSERT INTO posted_messages (message_id, guild_id, channel_id, kind, subject_user_id, ref_number, created_at, delete_after)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(sent.id, guild.id, channel.id, kind, about.userId ?? null, about.number ?? null, Date.now(), Date.now() + ctx.settings.get(guild.id, Retention)[DAYS[kind]] * DAY);
    })();
    return { ok: true, message: sent };
  } catch (err) {
    // Discord odmówił, więc wiadomości na pewno nie ma. Przy każdym innym błędzie mogła jednak dojść i zamiar zostaje.
    if (isDiscordError(err)) forget.run(intent);
    if (isGone(err)) return { ok: false, reason: 'missing' };
    if (isDiscordError(err, 50_001, 50_013)) return { ok: false, reason: 'forbidden' };
    throw err;
  }
}

/** Po starcie: usuwa wiadomości, które wyszły tuż przed awarią i nie trafiły do bazy. Nikt nie usunąłby ich po terminie. */
export async function recoverJournal(ctx: AppContext): Promise<void> {
  const intents = ctx.db.prepare('SELECT id, channel_id AS channelId, created_at AS createdAt FROM journal_intents').all() as { id: number; channelId: string; createdAt: number }[];
  const isKnown = ctx.db.prepare('SELECT 1 FROM posted_messages WHERE message_id = ?');
  for (const { id, channelId, createdAt } of intents) {
    try {
      const channel = await ctx.client.channels.fetch(channelId);
      if (channel?.isTextBased()) {
        // Minuta zapasu, bo zegar serwera może się spieszyć względem Discorda.
        const after = SnowflakeUtil.generate({ timestamp: createdAt - MINUTE }).toString();
        const recent = await channel.messages.fetch({ after, limit: 100, cache: false });
        for (const message of recent.values()) {
          if (message.author.id === ctx.client.user?.id && !isKnown.get(message.id)) await message.delete();
        }
      }
    } catch (err) {
      if (!isGone(err)) {
        ctx.log.warn({ err, channelId }, 'Nie udało się sprawdzić dziennika po awarii, spróbuję przy następnym starcie');
        continue;
      }
    }
    ctx.db.prepare('DELETE FROM journal_intents WHERE id = ?').run(id);
  }
}

/** Zdanie dla osoby z obsługi, dlaczego wpis nie trafił do dziennika. */
export function explainJournal(result: Exclude<JournalResult, { ok: true }>): string {
  switch (result.reason) {
    case 'unset':
      return 'Nie ustawiono kanału dziennika. Zrób to przez `/ustawienia kanal`.';
    case 'missing':
      return 'Kanału dziennika już nie ma. Ustaw nowy przez `/ustawienia kanal`.';
    case 'public':
      return 'Kanał dziennika widzą wszyscy, więc nic tam nie wysyłam. Ukryj go przed @everyone.';
    case 'forbidden':
      return 'Bot nie może pisać w kanale dziennika. Daj mu tam dostęp do pisania i załączania plików.';
  }
}
