import { Events, InteractionContextType, PermissionFlagsBits, SlashCommandBuilder, type ChatInputCommandInteraction, type GuildMember } from 'discord.js';
import { isGone, UserError } from '../../core/errors.js';
import { on } from '../../core/events.js';
import { assertCanGrantRole, requireBotPermission, requirePermission } from '../../core/permissions.js';
import { respond } from '../../core/respond.js';
import type { AppContext, Command } from '../../core/types.js';
import { card, success } from '../../core/ui.js';
import { Welcome } from '../../settings/sections.js';
import type { EventLog } from './event-log.js';
import { unsafeReason } from './guards.js';

const command = new SlashCommandBuilder()
  .setName('autorola')
  .setDescription('Rola, którą dostaje każda nowa osoba')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
  .addSubcommand((sub) =>
    sub
      .setName('ustaw')
      .setDescription('Wybierz rolę dla nowych osób')
      .addRoleOption((option) => option.setName('rola').setDescription('Rola bez dodatkowych uprawnień').setRequired(true)),
  )
  .addSubcommand((sub) => sub.setName('wylacz').setDescription('Przestań nadawać rolę nowym osobom'))
  .addSubcommand((sub) => sub.setName('sprawdz').setDescription('Sprawdź, czy bot może nadawać ustawioną rolę'));

export function createAutorole(ctx: AppContext, eventLog: EventLog) {
  async function execute(interaction: ChatInputCommandInteraction<'cached'>): Promise<void> {
    requirePermission(interaction.member, 'ManageRoles');
    switch (interaction.options.getSubcommand()) {
      case 'ustaw': {
        const role = interaction.options.getRole('rola', true);
        assertCanGrantRole(interaction.member, role);
        requireBotPermission(interaction.guild, 'ManageRoles');
        const problem = unsafeReason(ctx, role);
        if (problem) throw new UserError(`${problem} Wybierz zwykłą rolę bez dodatkowych uprawnień.`);
        ctx.settings.update(interaction.guildId, Welcome, { autoroleId: role.id });
        await respond(interaction, success(`Nowe osoby dostaną rolę <@&${role.id}>. Jeśli serwer ma regulamin do zaakceptowania, dostaną ją dopiero po akceptacji.`));
        return;
      }
      case 'wylacz':
        ctx.settings.update(interaction.guildId, Welcome, { autoroleId: null });
        await respond(interaction, success('Nowe osoby nie dostaną już roli od bota. Kto już ją ma, ten ją zachowa.'));
        return;
      case 'sprawdz':
        await respond(interaction, status(interaction));
    }
  }

  function status(interaction: ChatInputCommandInteraction<'cached'>) {
    const { autoroleId } = ctx.settings.get(interaction.guildId, Welcome);
    if (!autoroleId) return card({ tone: 'neutral', body: 'Rola dla nowych osób jest wyłączona. Włączysz ją przez `/autorola ustaw`.' });
    const role = interaction.guild.roles.cache.get(autoroleId);
    if (!role) return card({ tone: 'warning', body: 'Ustawionej roli już nie ma na serwerze. Wybierz nową przez `/autorola ustaw`.' });
    requireBotPermission(interaction.guild, 'ManageRoles');
    const problem = unsafeReason(ctx, role);
    if (problem) return card({ tone: 'warning', body: `Bot nie nadaje teraz roli <@&${role.id}>. ${problem} Popraw rolę albo wybierz inną przez \`/autorola ustaw\`.` });
    return success(`Wszystko działa. Nowe osoby dostają rolę <@&${role.id}>.`);
  }

  async function grant(member: GuildMember): Promise<void> {
    const { autoroleId } = ctx.settings.get(member.guild.id, Welcome);
    const role = autoroleId ? member.guild.roles.cache.get(autoroleId) : undefined;
    if (!role || member.user.bot || member.pending) return;
    if (unsafeReason(ctx, role)) {
      eventLog.warnUnsafeRole(role);
      return;
    }
    try {
      await member.roles.add(role, 'Rola startowa');
    } catch (err) {
      // Ktoś wszedł i od razu wyszedł.
      if (!isGone(err)) throw err;
    }
  }

  return {
    command: { data: command, execute } satisfies Command,
    register(): void {
      on(ctx, Events.GuildMemberAdd, grant);
      on(ctx, Events.GuildMemberUpdate, async (before, after) => {
        if (before.pending && !after.pending) await grant(after);
      });
    },
  };
}
