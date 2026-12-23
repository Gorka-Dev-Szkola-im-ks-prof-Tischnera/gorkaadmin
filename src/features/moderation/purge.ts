import { InteractionContextType, PermissionFlagsBits, Routes, SlashCommandBuilder, type GuildTextBasedChannel, type Message } from 'discord.js';
import { UserError, isGone } from '../../core/errors.js';
import { requireBotInChannel, requireChannelPermission } from '../../core/permissions.js';
import { deferPrivate, respond } from '../../core/respond.js';
import { plural } from '../../core/text.js';
import { DAY, MINUTE } from '../../core/time.js';
import type { AppContext, Command } from '../../core/types.js';
import { card } from '../../core/ui.js';
import { logChannelAction, requireOrdinaryChannel } from './channel-checks.js';

const PAGE = 100;
const MAX_SCANNED = 500;
/** Discord odrzuca całą paczkę, jeśli choć jedna wiadomość ma ponad 14 dni. Minuta zapasu na czas wysyłania. */
const MAX_AGE = 14 * DAY - MINUTE;

const TYPES: Record<string, (message: Message) => boolean> = {
  linki: (message) => /https?:\/\//i.test(message.content),
  zalaczniki: (message) => message.attachments.size > 0,
  boty: (message) => message.author.bot,
};

export function createPurge(ctx: AppContext): Command {
  return {
    data: new SlashCommandBuilder()
      .setName('wyczysc')
      .setDescription('Usuń ostatnie wiadomości z tego kanału. Przypięte zostają')
      .setContexts(InteractionContextType.Guild)
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
      .addIntegerOption((option) => option.setName('ilosc').setDescription('Ile wiadomości usunąć').setMinValue(1).setMaxValue(100).setRequired(true))
      .addUserOption((option) => option.setName('osoba').setDescription('Tylko wiadomości tej osoby'))
      .addStringOption((option) => option.setName('zawiera').setDescription('Tylko wiadomości z tym tekstem').setMaxLength(100))
      .addStringOption((option) =>
        option
          .setName('typ')
          .setDescription('Tylko wiadomości tego rodzaju')
          .addChoices({ name: 'z linkami', value: 'linki' }, { name: 'z załącznikami', value: 'zalaczniki' }, { name: 'od botów', value: 'boty' }),
      ),
    async execute(interaction) {
      await deferPrivate(interaction);
      const { channel, member, options } = interaction;
      if (!channel) throw new UserError('Bot nie widzi tego kanału. Dodaj mu dostęp w ustawieniach kanału.');
      requireChannelPermission(member, channel, 'ManageMessages');
      requireOrdinaryChannel(ctx, channel);
      requireBotInChannel(channel, 'ReadMessageHistory', 'ManageMessages');

      const author = options.getUser('osoba');
      const phrase = options.getString('zawiera')?.toLowerCase();
      const isWantedType = TYPES[options.getString('typ') ?? ''];
      const found = await findMessages(channel, options.getInteger('ilosc', true), (message) =>
        (!author || message.author.id === author.id)
        && (!phrase || message.content.toLowerCase().includes(phrase))
        && (!isWantedType || isWantedType(message)));

      await deleteMessages(ctx, channel, found.ids, `Czyszczenie kanału, moderator ${member.id}`);
      const count = plural(found.ids.length, 'wiadomość', 'wiadomości', 'wiadomości');
      if (found.ids.length) await logChannelAction(ctx, member, 'Czyszczenie kanału', `Kanał <#${channel.id}>, usunięto: ${count}.`);
      const notes = [
        found.ids.length ? `Usunięto ${count}.` : 'Nie ma tu wiadomości, które pasują.',
        found.pinned && `Przypięte zostają. Pominięto: ${found.pinned}.`,
        found.end === 'old' && 'Wiadomości starsze niż 14 dni też zostają, bo Discord nie pozwala usuwać ich hurtem.',
        found.end === 'limit' && `Sprawdzono ostatnie ${MAX_SCANNED} wiadomości. Żeby sięgnąć dalej, użyj polecenia jeszcze raz.`,
      ];
      await respond(interaction, card({ tone: found.ids.length ? 'success' : 'neutral', body: notes.filter(Boolean).join('\n') }));
    },
  };
}

interface Found {
  ids: string[];
  pinned: number;
  /** Dlaczego szukanie się skończyło: jest komplet, dalej są za stare, doszliśmy do limitu albo początku kanału. */
  end: 'enough' | 'old' | 'limit' | 'start';
}

/** Idzie od najnowszej wiadomości w tył. */
async function findMessages(channel: GuildTextBasedChannel, wanted: number, matches: (message: Message) => boolean): Promise<Found> {
  const ids: string[] = [];
  let pinned = 0;
  let before: string | undefined;
  for (let scanned = 0; scanned < MAX_SCANNED; scanned += PAGE) {
    const page = await channel.messages.fetch({ limit: PAGE, cache: false, ...(before && { before }) });
    for (const message of page.values()) {
      if (Date.now() - message.createdTimestamp > MAX_AGE) return { ids, pinned, end: 'old' };
      if (!message.deletable || !matches(message)) continue;
      if (message.pinned) pinned++;
      else if (ids.push(message.id) === wanted) return { ids, pinned, end: 'enough' };
    }
    if (page.size < PAGE) return { ids, pinned, end: 'start' };
    before = page.lastKey();
  }
  return { ids, pinned, end: 'limit' };
}

/** Przez REST, bo `bulkDelete` z discord.js nie przyjmuje powodu do dziennika zdarzeń. */
async function deleteMessages(ctx: AppContext, channel: GuildTextBasedChannel, ids: string[], reason: string): Promise<void> {
  const [first] = ids;
  if (ids.length > 1) await ctx.client.rest.post(Routes.channelBulkDelete(channel.id), { body: { messages: ids }, reason });
  else if (first) {
    // Hurtowe usuwanie wymaga co najmniej dwóch wiadomości.
    await ctx.client.rest.delete(Routes.channelMessage(channel.id, first), { reason }).catch((err: unknown) => {
      if (!isGone(err)) throw err;
    });
  }
}
