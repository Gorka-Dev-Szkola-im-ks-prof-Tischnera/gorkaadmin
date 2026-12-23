import { RESTJSONErrorCodes, type Guild, type GuildTextBasedChannel } from 'discord.js';
import { isDiscordError, isGone, UserError } from '../../core/errors.js';
import type { AppContext } from '../../core/types.js';
import { Bindings, General, Tickets } from '../../settings/sections.js';
import { ensureDefaultCategories, publishPanel } from '../tickets/panel.js';
import { boundChannel, PANEL_CHANNEL, ROLES, TICKET_PARENT } from './blueprint.js';

/** Kanał, na który można już wysłać panel ticketów. Gdy czegoś brakuje, rzuca zdaniem dla administratora. */
export function readyPanelChannel(ctx: AppContext, guild: Guild): GuildTextBasedChannel {
  const bindings = ctx.settings.get(guild.id, Bindings);
  const channel = boundChannel(ctx, guild, PANEL_CHANNEL.key);
  if (!ctx.settings.get(guild.id, General).contact) throw new UserError('Najpierw ustaw kontakt: `/ustawienia kontakt`.');
  const rolesExist = ROLES.every(({ key }) => guild.roles.cache.has(bindings[key] ?? ''));
  if (!rolesExist || !boundChannel(ctx, guild, TICKET_PARENT.key) || !channel?.isTextBased()) {
    throw new UserError('Brakuje ról albo kanałów do ticketów. Załóż je przez `/konfiguracja start`.');
  }
  return channel;
}

/** Wysyła panel albo odświeża ten, który już jest. Oddaje kanał, na którym stoi. */
export async function sendPanel(ctx: AppContext, guild: Guild): Promise<GuildTextBasedChannel> {
  const channel = readyPanelChannel(ctx, guild);
  ensureDefaultCategories(ctx, guild.id);
  await publishPanel(ctx, guild, channel);
  return channel;
}

/** Kanał, na którym naprawdę wisi panel. Pytamy Discorda, bo ktoś mógł usunąć wiadomość ręcznie. */
export async function livePanelChannel(ctx: AppContext, guild: Guild): Promise<GuildTextBasedChannel | null> {
  const { panelChannelId, panelMessageId } = ctx.settings.get(guild.id, Tickets);
  const channel = guild.channels.cache.get(panelChannelId ?? '');
  if (!panelMessageId || !channel?.isTextBased()) return null;
  try {
    await channel.messages.fetch(panelMessageId);
    return channel;
  } catch (err) {
    if (isGone(err) || isDiscordError(err, RESTJSONErrorCodes.MissingAccess, RESTJSONErrorCodes.MissingPermissions)) return null;
    throw err;
  }
}
