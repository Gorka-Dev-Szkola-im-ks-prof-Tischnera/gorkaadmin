import { Routes } from 'discord.js';
import { isGone } from '../../core/errors.js';
import type { AppContext } from '../../core/types.js';

/** Tyle wiadomości usuwamy za jednym razem. Stare trzeba kasować pojedynczo, a Discord mocno to ogranicza. */
export const BATCH = 100;

export interface PostedMessage {
  messageId: string;
  channelId: string;
}

/**
 * Usuwa wiadomości bota z Discorda i dopiero wtedy z bazy. Wiersz, którego nie udało się usunąć,
 * zostaje: bez niego nikt by już tej wiadomości nie znalazł. Zwraca liczbę usuniętych i nieudanych.
 */
export async function deletePosted(ctx: AppContext, messages: readonly PostedMessage[]): Promise<{ deleted: number; failed: number }> {
  let failed = 0;
  for (const { messageId, channelId } of messages) {
    try {
      // Prosto przez REST: kanału może nie być w pamięci bota, a dalej istnieć.
      await ctx.client.rest.delete(Routes.channelMessage(channelId, messageId));
    } catch (err) {
      if (!isGone(err)) {
        ctx.db.prepare('UPDATE posted_messages SET failures = failures + 1 WHERE message_id = ?').run(messageId);
        failed++;
        continue;
      }
    }
    ctx.db.prepare('DELETE FROM posted_messages WHERE message_id = ?').run(messageId);
  }
  return { deleted: messages.length - failed, failed };
}

/** Przepisuje dziennik WAL do głównego pliku, bo do tego czasu usunięte dane dalej leżą na dysku. */
export function forgetDeleted(ctx: AppContext): void {
  ctx.db.pragma('wal_checkpoint(TRUNCATE)');
}
