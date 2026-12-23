import { readFileSync } from 'node:fs';
import { ButtonBuilder, ButtonStyle, ChannelType, InteractionContextType, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { UserError } from '../../core/errors.js';
import { respond } from '../../core/respond.js';
import { safeLine } from '../../core/text.js';
import { discordTime, formatDuration } from '../../core/time.js';
import type { Command } from '../../core/types.js';
import { card, row } from '../../core/ui.js';

type Interaction = ChatInputCommandInteraction<'cached'>;

const REPO = 'https://github.com/Gorka-Dev-Szkola-im-ks-prof-Tischnera/gorkaadmin';
const MAX_ROLES = 20;
const { version } = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string };

export const info: Command = {
  data: new SlashCommandBuilder()
    .setName('info')
    .setDescription('Informacje o serwerze, osobie albo bocie')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) => sub.setName('serwer').setDescription('Pokaż informacje o tym serwerze'))
    .addSubcommand((sub) =>
      sub
        .setName('osoba')
        .setDescription('Pokaż, od kiedy ktoś jest na serwerze i jakie ma role')
        .addUserOption((option) => option.setName('osoba').setDescription('Kogo sprawdzić').setRequired(true)),
    )
    .addSubcommand((sub) => sub.setName('bot').setDescription('Pokaż wersję bota i to, jakie dane trzyma')),
  async execute(interaction) {
    switch (interaction.options.getSubcommand()) {
      case 'serwer':
        return showServer(interaction);
      case 'osoba':
        return showMember(interaction);
      case 'bot':
        return showBot(interaction);
    }
  },
};

async function showServer(interaction: Interaction): Promise<void> {
  const { guild, member } = interaction;
  // Liczba wszystkich kanałów zdradzałaby, że są ukryte. Każdy widzi tyle, ile ma na swojej liście.
  const channels = guild.channels.cache.filter((channel) => !channel.isThread() && channel.type !== ChannelType.GuildCategory && channel.permissionsFor(member).has('ViewChannel'));
  await respond(
    interaction,
    card({
      title: safeLine(guild.name),
      body: [
        `Założony: ${discordTime(guild.createdTimestamp, 'D')}`,
        `Właściciel: <@${guild.ownerId}>`,
        `Członkowie: ${guild.memberCount}`,
        `Kanały, które widzisz: ${channels.size}`,
        `Role: ${guild.roles.cache.size - 1}`,
      ].join('\n'),
    }),
  );
}

async function showMember(interaction: Interaction): Promise<void> {
  const member = interaction.options.getMember('osoba');
  if (!member) throw new UserError('Tej osoby nie ma na serwerze.');
  const roles = [...member.roles.cache.values()].filter((role) => role.id !== interaction.guildId).sort((a, b) => b.comparePositionTo(a));
  const shown = roles.slice(0, MAX_ROLES).map((role) => `<@&${role.id}>`).join(' ');
  await respond(
    interaction,
    card({
      title: safeLine(member.displayName),
      body: [
        `Osoba: <@${member.id}>`,
        `Konto założone: ${discordTime(member.user.createdTimestamp, 'D')}`,
        member.joinedTimestamp && `Na serwerze od: ${discordTime(member.joinedTimestamp, 'D')}`,
        `Role: ${shown || 'brak'}${roles.length > MAX_ROLES ? ` i ${roles.length - MAX_ROLES} więcej` : ''}`,
      ].filter(Boolean).join('\n'),
      thumbnailUrl: member.displayAvatarURL(),
    }),
  );
}

async function showBot(interaction: Interaction): Promise<void> {
  await respond(
    interaction,
    card({
      title: 'gorkaadmin',
      body: [
        `Wersja: ${version}`,
        `Czas działania: ${formatDuration(interaction.client.uptime)}`,
        'Bot zapisuje ID osób, numery ticketów, kary z powodami i ustawienia serwera, a po terminie je usuwa. Treści wiadomości nie trzyma w swojej bazie.',
        'Swoje dane zobaczysz przez `/moje-dane`.',
      ].join('\n'),
      rows: [row(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(REPO).setLabel('Kod źródłowy'))],
    }),
  );
}
