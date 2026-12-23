import type { Guild } from 'discord.js';
import type { AppContext } from '../core/types.js';
import { Bindings } from './sections.js';

/** Role obsługi. Bot nigdy nie rozda ich przez panel ról ani jako roli startowej. */
export function staffRoleIds(ctx: AppContext, guildId: string): string[] {
  const { moderatorRoleId, ticketRoleId, trustedRoleId } = ctx.settings.get(guildId, Bindings);
  const categoryRoles = ctx.db.prepare('SELECT DISTINCT role_id FROM ticket_categories WHERE guild_id = ? AND role_id IS NOT NULL').pluck().all(guildId) as string[];
  return [...new Set([moderatorRoleId, ticketRoleId, trustedRoleId, ...categoryRoles].filter((id) => id !== null))];
}

/** Kanały dzienników, kategoria ticketów i same tickety. Nie opisujemy w dzienniku tego, co się w nich dzieje. */
export function privateChannelIds(ctx: AppContext, guild: Guild): string[] {
  const { caseLogChannelId, eventLogChannelId, transcriptChannelId, ticketParentId } = ctx.settings.get(guild.id, Bindings);
  // Usunięte tickety też: Discord przysyła wpis o skasowaniu kanału już po tym, jak ticket zmienił stan.
  const tickets = ctx.db.prepare('SELECT channel_id FROM tickets WHERE guild_id = ? AND channel_id IS NOT NULL').pluck().all(guild.id) as string[];
  return [...new Set([caseLogChannelId, eventLogChannelId, transcriptChannelId, ticketParentId, ...tickets].filter((id) => id !== null))];
}
