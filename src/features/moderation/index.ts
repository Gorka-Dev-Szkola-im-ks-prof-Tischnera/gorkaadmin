import { Events } from 'discord.js';
import { on } from '../../core/events.js';
import type { FeatureFactory } from '../../core/types.js';
import { logCase } from './carry-out.js';
import { createCaseCommand, turnHistoryPage } from './case-command.js';
import { closeBan, pendingCases, setState, type Case } from './cases.js';
import { createChannelCommand } from './channel-command.js';
import { createPunishments } from './punishments.js';
import { createPurge } from './purge.js';

export const createModeration: FeatureFactory = (ctx) => {
  let interrupted: Case[] = [];
  return {
    name: 'moderation',
    commands: [...createPunishments(ctx), createCaseCommand(ctx), createPurge(ctx), createChannelCommand(ctx)],
    buttons: { 'case.history': (interaction, args) => turnHistoryPage(ctx, interaction, args) },
    register() {
      // Przed połączeniem: później w tabeli mogą być już sprawy, które właśnie trwają.
      interrupted = pendingCases(ctx.db);
      on(ctx, Events.GuildBanRemove, (ban) => closeBan(ctx.db, ban.guild.id, ban.user.id));
      on(ctx, Events.ChannelDelete, (channel) => {
        if (!channel.isDMBased()) ctx.db.prepare('DELETE FROM channel_locks WHERE guild_id = ? AND channel_id = ?').run(channel.guildId, channel.id);
      });
    },
    async onReady() {
      for (const item of interrupted) {
        const guild = ctx.client.guilds.cache.get(item.guildId);
        if (guild) await logCase(ctx, guild, setState(ctx.db, item, 'unknown'));
      }
    },
  };
};
