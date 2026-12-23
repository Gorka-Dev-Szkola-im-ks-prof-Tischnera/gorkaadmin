import type { GuildBasedChannel, GuildMember } from 'discord.js';
import { UserError } from '../../core/errors.js';
import { writeJournal } from '../../core/journal.js';
import type { AppContext } from '../../core/types.js';
import { card } from '../../core/ui.js';
import { privateChannelIds } from '../../settings/bindings.js';
import { EventLog } from '../../settings/sections.js';

/** Dzienniki i tickety mają własne zasady dostępu i usuwania, więc hurtowe akcje ich nie dotykają. */
export function requireOrdinaryChannel(ctx: AppContext, channel: GuildBasedChannel): void {
  const hidden = privateChannelIds(ctx, channel.guild);
  // Wątek leży w kanale, a kanał w kategorii ticketów.
  const family = [channel.id, channel.parentId, channel.parent?.parentId];
  if (family.some((id) => id && hidden.includes(id))) throw new UserError('To kanał dziennika albo ticket. Tutaj ta akcja jest wyłączona.');
}

/** Wpis o akcji na kanale: kto, gdzie i co. Bez `userId`, żeby moderator nie skasował go przez `/moje-dane`. Akcja już się udała, więc kłopot z dziennikiem trafia tylko do logów. */
export async function logChannelAction(ctx: AppContext, { guild, id }: GuildMember, title: string, body: string): Promise<void> {
  if (!ctx.settings.get(guild.id, EventLog).moderation) return;
  try {
    await writeJournal(ctx, guild, 'event', card({ tone: 'neutral', title, body: `${body}\nModerator: <@${id}>` }));
  } catch (err) {
    ctx.log.warn({ err, guildId: guild.id }, 'Nie udało się zapisać akcji na kanale w dzienniku');
  }
}
