import {
  ChannelType,
  Events,
  InteractionContextType,
  LabelBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ChatInputCommandInteraction,
  type GuildMember,
  type ModalSubmitInteraction,
} from 'discord.js';
import { customId } from '../../core/custom-id.js';
import { UserError } from '../../core/errors.js';
import { on } from '../../core/events.js';
import { requirePermission } from '../../core/permissions.js';
import { respond } from '../../core/respond.js';
import { clean, safeLine } from '../../core/text.js';
import { MINUTE } from '../../core/time.js';
import type { AppContext, Command } from '../../core/types.js';
import { card, success } from '../../core/ui.js';
import { Welcome } from '../../settings/sections.js';
import { requireCanPost } from './guards.js';

const MAX_TEXT = 1_000;
const PLACEHOLDERS = ['{osoba}', '{serwer}', '{liczba}'];
/** Powyżej tylu wejść w minutę to najazd albo zaproszona klasa. Osobne powitania zalałyby kanał. */
const MAX_JOINS_PER_MINUTE = 10;

const command = new SlashCommandBuilder()
  .setName('powitanie')
  .setDescription('Wiadomość dla nowych osób na serwerze')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub
      .setName('ustaw')
      .setDescription('Wybierz kanał i napisz treść powitania')
      .addChannelOption((option) => option.setName('kanal').setDescription('Kanał, na którym bot wita nowe osoby').addChannelTypes(ChannelType.GuildText).setRequired(true)),
  )
  .addSubcommand((sub) => sub.setName('podglad').setDescription('Pokaż, jak wygląda powitanie'))
  .addSubcommand((sub) => sub.setName('wylacz').setDescription('Przestań witać nowe osoby'));

export function createWelcome(ctx: AppContext) {
  const joins = new Map<string, number[]>();
  const groupWelcomeAt = new Map<string, number>();

  async function execute(interaction: ChatInputCommandInteraction<'cached'>): Promise<void> {
    requirePermission(interaction.member, 'ManageGuild');
    const { channelId, text } = ctx.settings.get(interaction.guildId, Welcome);
    switch (interaction.options.getSubcommand()) {
      case 'ustaw': {
        const channel = interaction.options.getChannel('kanal', true, [ChannelType.GuildText]);
        requireCanPost(interaction.member, channel);
        await interaction.showModal(textForm(channel.id, text));
        return;
      }
      case 'podglad': {
        const footer = channelId ? `Tak bot wita nowe osoby na kanale <#${channelId}>.` : 'Powitania są teraz wyłączone. Włączysz je przez /powitanie ustaw.';
        await respond(interaction, card({ body: fill(text, interaction.member), footer }));
        return;
      }
      case 'wylacz':
        ctx.settings.update(interaction.guildId, Welcome, { channelId: null });
        await respond(interaction, success('Bot nie wita już nowych osób. Treść powitania została zapisana na później.'));
    }
  }

  async function save(interaction: ModalSubmitInteraction<'cached'>, [channelId = '']: string[]): Promise<void> {
    requirePermission(interaction.member, 'ManageGuild');
    const channel = interaction.guild.channels.cache.get(channelId);
    if (channel?.type !== ChannelType.GuildText) throw new UserError('Tego kanału już nie ma. Wybierz inny przez `/powitanie ustaw`.');
    requireCanPost(interaction.member, channel);

    const text = clean(interaction.fields.getTextInputValue('text'), MAX_TEXT);
    if (!text) throw new UserError('Powitanie jest puste. Uruchom `/powitanie ustaw` jeszcze raz i wpisz treść.');
    const unknown = text.match(/\{[^{}]*\}/g)?.find((placeholder) => !PLACEHOLDERS.includes(placeholder));
    if (unknown) throw new UserError(`Nie znam wstawki ${safeLine(unknown, 50)}. W nawiasach klamrowych mogą być tylko: ${PLACEHOLDERS.join(', ')}.`);

    ctx.settings.update(interaction.guildId, Welcome, { channelId, text });
    await respond(interaction, card({ tone: 'success', title: 'Powitanie zapisane', body: fill(text, interaction.member), footer: `Tak bot przywita nowe osoby na kanale <#${channelId}>.` }));
  }

  async function greet(member: GuildMember): Promise<void> {
    const { guild } = member;
    const { channelId, text } = ctx.settings.get(guild.id, Welcome);
    const channel = channelId ? guild.channels.cache.get(channelId) : undefined;
    if (member.user.bot || !channel?.isSendable()) return;

    const now = Date.now();
    const recent = [...(joins.get(guild.id) ?? []).filter((at) => now - at < MINUTE), now];
    joins.set(guild.id, recent);
    if (recent.length <= MAX_JOINS_PER_MINUTE) {
      await channel.send({ ...card({ body: fill(text, member) }), allowedMentions: { users: [member.id] } });
      return;
    }
    if (now - (groupWelcomeAt.get(guild.id) ?? 0) < MINUTE) return;
    groupWelcomeAt.set(guild.id, now);
    await channel.send(card({ body: `Dołącza teraz dużo osób naraz, więc witamy wszystkich razem. Miło, że jesteście na ${safeLine(guild.name)}.` }));
  }

  return {
    command: { data: command, execute } satisfies Command,
    modals: { 'welcome.save': save },
    register: () => on(ctx, Events.GuildMemberAdd, greet),
  };
}

function fill(text: string, member: GuildMember): string {
  // Jedno przejście, żeby nazwa serwera zawierająca „{liczba}” nie została potraktowana jak wstawka.
  return text.replace(/\{(osoba|serwer|liczba)\}/g, (_, key) => {
    if (key === 'osoba') return `<@${member.id}>`;
    return key === 'serwer' ? safeLine(member.guild.name) : String(member.guild.memberCount);
  });
}

function textForm(channelId: string, text: string): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(customId('welcome.save', channelId))
    .setTitle('Powitanie nowych osób')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Treść powitania')
        .setDescription('{osoba} to nowa osoba, {serwer} to nazwa serwera, {liczba} to liczba osób na serwerze.')
        .setTextInputComponent(new TextInputBuilder().setCustomId('text').setStyle(TextInputStyle.Paragraph).setMaxLength(MAX_TEXT).setValue(text)),
    );
}
