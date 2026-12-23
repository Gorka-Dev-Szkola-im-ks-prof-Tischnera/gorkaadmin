import { Events, type Guild } from 'discord.js';
import { on } from '../../core/events.js';
import type { FeatureFactory } from '../../core/types.js';
import { createAnnouncements } from './announcements.js';
import { createAutomod } from './automod.js';
import { createAutorole } from './autorole.js';
import { createEventLog } from './event-log.js';
import { createRolePanelCommands } from './role-panel-commands.js';
import { createRolePanels } from './role-panels.js';
import { createWelcome } from './welcome.js';

/** Bez pełnej listy discord.js milczy, gdy wyjdzie albo zaakceptuje regulamin ktoś, kogo bot jeszcze nie widział. */
async function loadMembers(guild: Guild): Promise<void> {
  if (guild.members.cache.size < guild.memberCount) await guild.members.fetch();
}

export const createCommunity: FeatureFactory = (ctx) => {
  const eventLog = createEventLog(ctx);
  const welcome = createWelcome(ctx);
  const autorole = createAutorole(ctx, eventLog);
  const panels = createRolePanels(ctx, eventLog);
  const panelCommands = createRolePanelCommands(ctx, panels);
  const automod = createAutomod(ctx);
  const announcements = createAnnouncements(eventLog);

  return {
    name: 'community',
    commands: [welcome.command, autorole.command, panelCommands.command, automod.command, announcements.command],
    buttons: { ...panels.buttons, ...panelCommands.buttons, ...announcements.buttons },
    selects: panels.selects,
    modals: { ...welcome.modals, ...announcements.modals },
    jobs: [eventLog.job],
    register() {
      for (const part of [eventLog, welcome, autorole, panels]) part.register();
      on(ctx, Events.GuildCreate, loadMembers);
    },
    async onReady() {
      for (const guildId of ctx.guildIds) {
        const guild = ctx.client.guilds.cache.get(guildId);
        if (!guild) continue;
        await panels.forgetDeletedRoles(guild);
        await loadMembers(guild);
      }
    },
  };
};
