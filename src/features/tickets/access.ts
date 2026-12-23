import { PermissionFlagsBits, type GuildMember } from 'discord.js';
import type { AppContext } from '../../core/types.js';
import { Bindings } from '../../settings/sections.js';
import type { Category } from './categories.js';

/** Rola, która obsługuje tickety z tej kategorii, albo null, gdy nikt jej nie ustawił lub została usunięta. */
export function staffRoleFor(ctx: AppContext, category: Category): string | null {
  const roleId = category.roleId ?? (category.confidential ? null : ctx.settings.get(category.guildId, Bindings).ticketRoleId);
  return roleId && ctx.client.guilds.cache.get(category.guildId)?.roles.cache.has(roleId) ? roleId : null;
}

/** Czy tickety z tej kategorii czyta inna rola niż wspólny kanał transkryptów. */
export function hasOwnReaders(ctx: AppContext, { guildId, roleId, confidential }: Pick<Category, 'guildId' | 'roleId' | 'confidential'>): boolean {
  return !confidential && roleId !== null && roleId !== ctx.settings.get(guildId, Bindings).ticketRoleId;
}

/**
 * Czy ta osoba obsługuje tickety z tej kategorii. Liczone przy każdym kliknięciu z aktualnych ról.
 * Administrator i tak widzi każdy kanał, więc udawanie, że nie ma dostępu, byłoby nieszczere.
 */
export function isTicketStaff(ctx: AppContext, member: GuildMember, category: Category): boolean {
  const roleId = staffRoleFor(ctx, category);
  return member.permissions.has(PermissionFlagsBits.Administrator) || (roleId !== null && member.roles.cache.has(roleId));
}
