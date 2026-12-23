import { ApplicationCommandOptionType, InteractionContextType, PermissionFlagsBits as P, SlashCommandBuilder, type ChatInputCommandInteraction, type RESTPostAPIChatInputApplicationCommandsJSONBody } from 'discord.js';
import { respond } from '../../core/respond.js';
import { safeLine } from '../../core/text.js';
import type { AppContext, Command } from '../../core/types.js';
import { card } from '../../core/ui.js';
import { General, Tickets } from '../../settings/sections.js';

const FOR_ADMINS = P.Administrator | P.ManageGuild | P.ManageRoles;

/** Działy bierzemy z uprawnienia polecenia, więc nowe polecenie samo trafia we właściwe miejsce. */
function areaOf(needed: bigint): string {
  if (!needed) return 'Dla każdego';
  return needed & FOR_ADMINS ? 'Administracja' : 'Moderacja';
}

export function createHelp(ctx: AppContext): Command {
  return {
    data: new SlashCommandBuilder().setName('pomoc').setDescription('Co potrafi bot i jak otworzyć ticket').setContexts(InteractionContextType.Guild),
    async execute(interaction) {
      const areas = new Map<string, string[]>([['Dla każdego', []], ['Moderacja', []], ['Administracja', []]]);
      for (const command of ctx.commandList()) {
        const needed = BigInt(command.default_member_permissions ?? 0);
        if (interaction.member.permissions.has(needed)) areas.get(areaOf(needed))?.push(describe(command));
      }
      const sections = [...areas].filter(([, lines]) => lines.length).map(([name, lines]) => `**${name}**\n${lines.join('\n')}`);
      await respond(interaction, card({ title: 'Pomoc', body: [howToAsk(ctx, interaction), ...sections].join('\n\n') }));
    },
  };
}

function howToAsk(ctx: AppContext, { guildId }: ChatInputCommandInteraction<'cached'>): string {
  const { panelChannelId } = ctx.settings.get(guildId, Tickets);
  const { contact } = ctx.settings.get(guildId, General);
  return [
    panelChannelId ? `Potrzebujesz pomocy? Otwórz ticket na kanale <#${panelChannelId}>. Zobaczą go: Ty, obsługa, administratorzy serwera i osoby, które doda obsługa.` : 'Ticketów nie da się jeszcze otworzyć, bo administracja nie wysłała panelu.',
    contact && `Kontakt poza Discordem: ${safeLine(contact)}`,
    'Co bot o Tobie zapisał, pokaże `/moje-dane`.',
  ].filter(Boolean).join('\n');
}

function describe({ name, description, options = [] }: RESTPostAPIChatInputApplicationCommandsJSONBody): string {
  const subcommands = options.flatMap((option) => {
    if (option.type === ApplicationCommandOptionType.Subcommand) return option.name;
    if (option.type === ApplicationCommandOptionType.SubcommandGroup) return (option.options ?? []).map((sub) => `${option.name} ${sub.name}`);
    return [];
  });
  return `\`/${name}\` ${description}${subcommands.length ? `\n-# ${subcommands.join(', ')}` : ''}`;
}
