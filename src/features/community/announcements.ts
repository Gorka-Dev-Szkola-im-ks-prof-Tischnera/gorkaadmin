import { randomBytes } from 'node:crypto';
import {
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  InteractionContextType,
  LabelBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type GuildMember,
  type MessageMentionOptions,
  type ModalSubmitInteraction,
  type NewsChannel,
  type TextChannel,
} from 'discord.js';
import { customId } from '../../core/custom-id.js';
import { UserError } from '../../core/errors.js';
import { requireBotInChannel, requireChannelPermission, requirePermission } from '../../core/permissions.js';
import { respond } from '../../core/respond.js';
import { clean } from '../../core/text.js';
import { MINUTE } from '../../core/time.js';
import type { Command } from '../../core/types.js';
import { card, row, success } from '../../core/ui.js';
import type { EventLog } from './event-log.js';
import { requireCanPost } from './guards.js';

const DRAFT_LIFETIME = 15 * MINUTE;
/** Karta mieści 4000 znaków razem z tytułem i wzmianką. */
const MAX_TITLE = 100;
const MAX_TEXT = 3_500;
const NO_PING = '0';

/** Szkic leży tylko w pamięci. Po restarcie bota trzeba go napisać od nowa. */
interface Draft {
  guildId: string;
  authorId: string;
  channelId: string;
  /** ID roli do powiadomienia. Rola @everyone ma na Discordzie to samo ID co serwer. */
  pingId: string | null;
  title: string;
  text: string;
  expiresAt: number;
}

const command = new SlashCommandBuilder()
  .setName('ogloszenie')
  .setDescription('Wyślij ogłoszenie jako bot. Najpierw zobaczysz podgląd')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addChannelOption((option) =>
    option.setName('kanal').setDescription('Gdzie wysłać ogłoszenie').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setRequired(true),
  )
  .addRoleOption((option) => option.setName('ping').setDescription('Rola, która dostanie powiadomienie'))
  .addBooleanOption((option) => option.setName('wszyscy').setDescription('Powiadom wszystkich na serwerze'));

export function createAnnouncements(eventLog: EventLog) {
  const drafts = new Map<string, Draft>();

  async function execute(interaction: ChatInputCommandInteraction<'cached'>): Promise<void> {
    const { options, guildId } = interaction;
    const role = options.getRole('ping');
    const everyone = options.getBoolean('wszyscy') ?? false;
    if (role && everyone) throw new UserError('Wybierz jedno: rolę w polu `ping` albo wszystkich.');
    const pingId = everyone ? guildId : (role?.id ?? null);
    const channel = requireCanAnnounce(interaction.member, options.getChannel('kanal', true).id, pingId);
    await interaction.showModal(writeForm(channel.id, pingId));
  }

  async function write(interaction: ModalSubmitInteraction<'cached'>, [channelId = '', ping = NO_PING]: string[]): Promise<void> {
    const pingId = ping === NO_PING ? null : ping;
    requireCanAnnounce(interaction.member, channelId, pingId);
    const title = clean(interaction.fields.getTextInputValue('title'), MAX_TITLE);
    const text = clean(interaction.fields.getTextInputValue('text'), MAX_TEXT);
    if (!title || !text) throw new UserError('Ogłoszenie musi mieć tytuł i treść. Uruchom `/ogloszenie` jeszcze raz.');

    for (const [id, draft] of drafts) if (draft.expiresAt <= Date.now()) drafts.delete(id);
    const id = randomBytes(8).toString('hex');
    const draft: Draft = { guildId: interaction.guildId, authorId: interaction.user.id, channelId, pingId, title, text, expiresAt: Date.now() + DRAFT_LIFETIME };
    drafts.set(id, draft);
    await respond(interaction, preview(id, draft));
  }

  function findDraft(interaction: ButtonInteraction<'cached'>, id: string): Draft {
    const draft = drafts.get(id);
    if (!draft || draft.authorId !== interaction.user.id || draft.guildId !== interaction.guildId || draft.expiresAt <= Date.now()) {
      throw new UserError('Tego szkicu już nie ma. Ogłoszenie zostało wysłane, anulowane albo minęło 15 minut. Nowe zaczniesz przez `/ogloszenie`.');
    }
    return draft;
  }

  async function send(interaction: ButtonInteraction<'cached'>, [id = '']: string[]): Promise<void> {
    const draft = findDraft(interaction, id);
    const channel = requireCanAnnounce(interaction.member, draft.channelId, draft.pingId);
    // Szkic znika przed pierwszym `await`, więc drugie kliknięcie nie ma czego wysłać.
    drafts.delete(id);
    await interaction.update(card({ tone: 'neutral', body: 'Wysyłam ogłoszenie.' }));
    let url: string;
    try {
      ({ url } = await channel.send({ ...card(content(draft)), allowedMentions: allowedMentions(draft) }));
    } catch (err) {
      drafts.set(id, draft);
      await interaction.editReply(preview(id, draft));
      throw err;
    }
    eventLog.add(interaction.guild, 'server', null, `Ogłoszenie na kanale <#${channel.id}>, przez <@${interaction.user.id}>`);
    await interaction.editReply(success(`Ogłoszenie wysłane: ${url}`));
  }

  async function cancel(interaction: ButtonInteraction<'cached'>, [id = '']: string[]): Promise<void> {
    findDraft(interaction, id);
    drafts.delete(id);
    await interaction.update(card({ tone: 'neutral', body: 'Anulowano. Ogłoszenie nie zostało wysłane.' }));
  }

  return {
    command: { data: command, execute } satisfies Command,
    modals: { 'announce.write': write },
    buttons: { 'announce.send': send, 'announce.cancel': cancel },
  };
}

/** Sprawdzane trzy razy: przy poleceniu, po napisaniu treści i przy wysyłaniu. W tym czasie ktoś mógł stracić uprawnienia. */
function requireCanAnnounce(member: GuildMember, channelId: string, pingId: string | null): TextChannel | NewsChannel {
  requirePermission(member, 'ManageGuild');
  const channel = member.guild.channels.cache.get(channelId);
  if (channel?.type !== ChannelType.GuildText && channel?.type !== ChannelType.GuildAnnouncement) throw new UserError('Tego kanału już nie ma. Wybierz inny.');
  requireCanPost(member, channel);
  if (pingId) {
    const role = member.guild.roles.cache.get(pingId);
    if (!role) throw new UserError('Roli, którą chcesz powiadomić, już nie ma. Wybierz inną.');
    requireChannelPermission(member, channel, 'MentionEveryone');
    // Bez tego Discord wyśle wzmiankę, ale nikt nie dostanie powiadomienia i nikt się o tym nie dowie.
    if (!role.mentionable) requireBotInChannel(channel, 'MentionEveryone');
  }
  return channel;
}

const mention = ({ pingId, guildId }: Draft) => (pingId === guildId ? '@everyone' : `<@&${pingId}>`);

/** Markdown zostaje, bo pisze to administracja. */
const content = (draft: Draft) => ({ title: draft.title, body: draft.pingId ? `${draft.text}\n\n${mention(draft)}` : draft.text });

function allowedMentions({ pingId, guildId }: Draft): MessageMentionOptions {
  if (pingId === guildId) return { parse: ['everyone'] };
  return { parse: [], roles: pingId ? [pingId] : [] };
}

function preview(id: string, draft: Draft) {
  return card({
    ...content(draft),
    footer: `To podgląd, widzisz go tylko Ty. Ogłoszenie trafi na <#${draft.channelId}>. Powiadomienie dostanie: ${draft.pingId ? mention(draft) : 'nikt'}. Na decyzję masz 15 minut.`,
    rows: [
      row(
        new ButtonBuilder().setCustomId(customId('announce.send', id)).setLabel('Wyślij').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(customId('announce.cancel', id)).setLabel('Anuluj').setStyle(ButtonStyle.Secondary),
      ),
    ],
  });
}

function writeForm(channelId: string, pingId: string | null): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(customId('announce.write', channelId, pingId ?? NO_PING))
    .setTitle('Nowe ogłoszenie')
    .addLabelComponents(
      new LabelBuilder().setLabel('Tytuł').setTextInputComponent(new TextInputBuilder().setCustomId('title').setStyle(TextInputStyle.Short).setMaxLength(MAX_TITLE)),
      new LabelBuilder()
        .setLabel('Treść')
        .setDescription('Możesz używać formatowania Discorda. Przed wysłaniem zobaczysz podgląd.')
        .setTextInputComponent(new TextInputBuilder().setCustomId('text').setStyle(TextInputStyle.Paragraph).setMaxLength(MAX_TEXT)),
    );
}
