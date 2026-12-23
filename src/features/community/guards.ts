import type { GuildMember, GuildTextBasedChannel, Role } from 'discord.js';
import { requireBotInChannel, requireChannelPermission, whyRoleIsUnsafe } from '../../core/permissions.js';
import type { AppContext } from '../../core/types.js';
import { privateChannelIds, staffRoleIds } from '../../settings/bindings.js';

/** Powód, dla którego bot nie rozda tej roli, albo null. Liczony od nowa przy każdym nadaniu. */
export function unsafeReason(ctx: AppContext, role: Role): string | null {
  return whyRoleIsUnsafe(role, { staffRoleIds: staffRoleIds(ctx, role.guild.id), privateChannelIds: privateChannelIds(ctx, role.guild) });
}

/** Pisać na kanale muszą móc oboje: osoba, która to zleca, i bot. */
export function requireCanPost(member: GuildMember, channel: GuildTextBasedChannel): void {
  requireChannelPermission(member, channel, 'SendMessages');
  requireBotInChannel(channel, 'SendMessages');
}
