import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder, type ButtonInteraction, type ChatInputCommandInteraction } from 'discord.js';
import { UserError } from '../../core/errors.js';
import { assertCanPunish, requirePermission } from '../../core/permissions.js';
import { deferPrivate, respond } from '../../core/respond.js';
import type { AppContext, Command } from '../../core/types.js';
import { success } from '../../core/ui.js';
import { updateCaseLog } from './carry-out.js';
import { caseCard, historyCard } from './case-cards.js';
import { getCase, revoke, setReason, type Case } from './cases.js';
import { numberOption, personOption, readReason, reasonOption } from './options.js';
import { fetchMember } from './punishments.js';

type Interaction = ChatInputCommandInteraction<'cached'>;

export function createCaseCommand(ctx: AppContext): Command {
  const subcommands: Record<string, (interaction: Interaction) => Promise<void>> = {
    async pokaz(interaction) {
      await respond(interaction, caseCard(readCase(interaction)));
    },
    async historia(interaction) {
      await respond(interaction, historyCard(ctx, interaction.guildId, interaction.options.getUser('osoba', true).id, 1));
    },
    async powod(interaction) {
      const item = readCase(interaction);
      requireNotOwn(interaction, item);
      if (item.moderatorId !== interaction.user.id && !interaction.member.permissions.has('ManageGuild')) {
        throw new UserError(`Powód może zmienić osoba, która założyła sprawę, czyli <@${item.moderatorId}>, albo ktoś z uprawnieniem „Zarządzanie serwerem”.`);
      }
      const updated = setReason(ctx.db, item, readReason(interaction, 'tresc'));
      await updateCaseLog(ctx, interaction.guild, updated);
      await respond(interaction, success(`Sprawa #${updated.number} ma nowy powód.`));
    },
    async uchyl(interaction) {
      const item = readCase(interaction);
      requireNotOwn(interaction, item);
      if (item.type !== 'warn') throw new UserError('Uchylić można tylko ostrzeżenie. Przerwę zakończysz przez `/untimeout`, a bana zdejmiesz przez `/unban`.');
      if (item.revokedAt) throw new UserError(`Ostrzeżenie #${item.number} jest już uchylone.`);
      // Cofnięcie kary wymaga tej samej pozycji co jej danie. Inaczej moderatorzy czyściliby sobie nawzajem historię.
      const target = await fetchMember(interaction.guild, item.targetId);
      if (target) assertCanPunish(interaction.member, target, 'warn');
      const updated = revoke(ctx.db, item, interaction.user.id, readReason(interaction));
      await updateCaseLog(ctx, interaction.guild, updated);
      await respond(interaction, success(`Ostrzeżenie #${updated.number} jest uchylone. Zostaje w historii, ale nie liczy się do aktywnych.`));
    },
  };

  function readCase(interaction: Interaction): Case {
    return getCase(ctx.db, interaction.guildId, interaction.options.getInteger('numer', true));
  }

  return {
    data: new SlashCommandBuilder()
      .setName('sprawa')
      .setDescription('Ostrzeżenia, przerwy, wyrzucenia i bany')
      .setContexts(InteractionContextType.Guild)
      .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
      .addSubcommand((sub) => sub.setName('pokaz').setDescription('Pokaż jedną sprawę').addIntegerOption(numberOption))
      .addSubcommand((sub) => sub.setName('historia').setDescription('Pokaż wszystkie sprawy tej osoby').addUserOption(personOption))
      .addSubcommand((sub) =>
        sub
          .setName('powod')
          .setDescription('Popraw powód sprawy')
          .addIntegerOption(numberOption)
          .addStringOption((option) => reasonOption(option).setName('tresc').setDescription('Nowy powód')),
      )
      .addSubcommand((sub) => sub.setName('uchyl').setDescription('Uchyl ostrzeżenie').addIntegerOption(numberOption).addStringOption(reasonOption)),
    async execute(interaction) {
      await deferPrivate(interaction);
      requirePermission(interaction.member, 'ModerateMembers');
      await subcommands[interaction.options.getSubcommand()]?.(interaction);
    },
  };
}

/** Przyciski „Nowsze” i „Starsze” pod historią. */
export async function turnHistoryPage(ctx: AppContext, interaction: ButtonInteraction<'cached'>, [userId = '', page = '']: string[]): Promise<void> {
  requirePermission(interaction.member, 'ModerateMembers');
  await interaction.update(historyCard(ctx, interaction.guildId, userId, Number(page)));
}

function requireNotOwn(interaction: Interaction, item: Case): void {
  if (item.targetId === interaction.user.id) throw new UserError('Ta sprawa dotyczy Ciebie, więc musi się nią zająć ktoś inny.');
}
