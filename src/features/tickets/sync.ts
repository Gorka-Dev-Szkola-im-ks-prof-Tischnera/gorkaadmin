import { ChannelType, OverwriteType, PermissionFlagsBits as P, RESTJSONErrorCodes as E, type Guild, type OverwriteData, type TextChannel } from 'discord.js';
import { UserError, explainDiscordError, isDiscordError } from '../../core/errors.js';
import { MINUTE } from '../../core/time.js';
import type { AppContext } from '../../core/types.js';
import { card, type CardOptions } from '../../core/ui.js';
import { Bindings } from '../../settings/sections.js';
import { staffRoleFor } from './access.js';
import { getCategory, type Category } from './categories.js';
import { finishOpening, getTicket, markApplied, markGone, memberIds, retryAt, setChannel, setControlMessage, type Answer, type Ticket } from './store.js';
import { answerCards, channelName, controlCard, ticketTitle } from './view.js';

const BACKOFF = [MINUTE, 5 * MINUTE, 30 * MINUTE, 60 * MINUTE] as const;
const MAX_CHILDREN = 50;
const LATER = 'Zapisane, ale Discord ma teraz problem. Bot spróbuje ponownie i dokończy sam za kilka minut.';

export const ticketLock = (id: number) => `ticket:${id}`;

/** Serwery, na których wolno teraz działać. Podczas awarii Discorda serwer jest niedostępny i wygląda, jakby nie miał kanałów. */
export function activeGuilds(ctx: AppContext): Guild[] {
  return [...ctx.client.guilds.cache.values()].filter((guild) => guild.available && ctx.guildIds.includes(guild.id));
}

/**
 * Doprowadza Discorda do stanu z bazy. Można wołać dowolnie wiele razy i po każdej awarii.
 * Nie rzuca: oddaje null, gdy wszystko się zgadza, albo zdanie dla użytkownika, co poszło nie tak.
 */
export function syncTicket(ctx: AppContext, guildId: string, id: number): Promise<string | null> {
  return ctx.locks.run(ticketLock(id), async () => {
    const guild = ctx.client.guilds.cache.get(guildId);
    if (!guild?.available) return LATER;
    // Pętla, bo ticket mógł się zmienić, gdy czekaliśmy na Discorda.
    for (;;) {
      const ticket = getTicket(ctx.db, guildId, id);
      if (!ticket || ticket.appliedRev === ticket.rev) return null;
      try {
        await apply(ctx, guild, ticket);
        markApplied(ctx.db, ticket);
      } catch (err) {
        if (err instanceof UserError) {
          markGone(ctx.db, ticket, 'open_failed');
          return err.message;
        }
        if (isDiscordError(err, E.UnknownChannel)) {
          markGone(ctx.db, ticket, 'channel_gone');
          return 'Kanału tego ticketu już nie ma.';
        }
        retryAt(ctx.db, ticket, Date.now() + (BACKOFF[ticket.attempts] ?? 60 * MINUTE));
        ctx.log.warn({ err, guildId, ticketId: id, status: ticket.status }, 'Nie udało się zaktualizować ticketu, spróbuję ponownie');
        return LATER;
      }
    }
  });
}

async function apply(ctx: AppContext, guild: Guild, ticket: Ticket): Promise<void> {
  if (ticket.status === 'deleted') return removeChannel(guild, ticket);
  const category = getCategory(ctx.db, guild.id, ticket.categoryId);
  if (!category) throw new Error('Ticket bez kategorii'); // klucz obcy w bazie na to nie pozwala
  if (ticket.status === 'opening') return openChannel(ctx, guild, category, ticket);

  const channel = await fetchChannel(guild, ticket);
  await channel.permissionOverwrites.set(overwrites(ctx, guild, category, ticket), ticketTitle(ticket));
  const message = controlCard(ctx, category, ticket);
  try {
    await channel.messages.edit(ticket.controlMessageId ?? '', message);
  } catch (err) {
    if (!isDiscordError(err, E.UnknownMessage)) throw err;
    setControlMessage(ctx.db, ticket, (await channel.send(message)).id);
  }
}

/** Rzuca błąd 10003, gdy kanału na pewno nie ma. Brak w pamięci bota o niczym jeszcze nie świadczy. */
async function fetchChannel(guild: Guild, ticket: Ticket): Promise<TextChannel> {
  const channel = await guild.channels.fetch(ticket.channelId ?? '');
  if (channel?.type !== ChannelType.GuildText) throw new Error('Kanał ticketu nie jest kanałem tekstowym');
  return channel;
}

/** Kanał ticketu albo null, gdy Discord potwierdził, że go nie ma. Wtedy ticket od razu znika też z bazy. */
export async function findChannel(ctx: AppContext, guild: Guild, ticket: Ticket): Promise<TextChannel | null> {
  try {
    return await fetchChannel(guild, ticket);
  } catch (err) {
    if (!isDiscordError(err, E.UnknownChannel)) throw err;
    markGone(ctx.db, ticket, 'channel_gone');
    return null;
  }
}

function overwrites(ctx: AppContext, guild: Guild, category: Category, ticket: Ticket): OverwriteData[] {
  const write = [P.ViewChannel, P.ReadMessageHistory, P.SendMessages, P.AttachFiles, P.EmbedLinks];
  const people = [ticket.openerId, ...memberIds(ctx.db, ticket)];
  const staffRole = staffRoleFor(ctx, category);
  return [
    // Wątki są zablokowane, bo transkrypt by ich nie objął, a po zamknięciu dałoby się w nich dalej pisać.
    { id: guild.id, type: OverwriteType.Role, deny: [P.ViewChannel, P.CreatePublicThreads, P.CreatePrivateThreads] },
    { id: guild.client.user.id, type: OverwriteType.Member, allow: write },
    ...(staffRole ? [{ id: staffRole, type: OverwriteType.Role, allow: write }] : []),
    ...people.map((id) =>
      ticket.status === 'closed'
        ? { id, type: OverwriteType.Member, allow: [P.ViewChannel, P.ReadMessageHistory], deny: [P.SendMessages] }
        : { id, type: OverwriteType.Member, allow: write },
    ),
  ];
}

/** Powód, dla którego nie ma gdzie utworzyć kanału ticketu, albo null. */
export function noRoomReason(ctx: AppContext, guild: Guild): string | null {
  const { ticketParentId } = ctx.settings.get(guild.id, Bindings);
  if (guild.channels.cache.get(ticketParentId ?? '')?.type !== ChannelType.GuildCategory) {
    return 'Na serwerze nie ma teraz miejsca na kanały ticketów. Administrator musi użyć `/konfiguracja start`.';
  }
  const children = guild.channels.cache.filter((channel) => channel.parentId === ticketParentId).size;
  return children >= MAX_CHILDREN ? 'Jest już tyle ticketów, że nowy się nie zmieści. Obsługa musi najpierw usunąć zamknięte.' : null;
}

async function openChannel(ctx: AppContext, guild: Guild, category: Category, ticket: Ticket): Promise<void> {
  const channel = await openingChannel(ctx, guild, category, ticket);
  setChannel(ctx.db, ticket, channel.id);

  // Bot mógł paść po wysłaniu części wiadomości. Wysyłamy tylko te, których jeszcze nie ma.
  const cards = [controlCard(ctx, category, ticket), ...answerCards(JSON.parse(ticket.draft ?? '[]') as Answer[])];
  const first = await channel.messages.fetch({ after: channel.id, limit: 10, cache: false });
  const sent = [...first.values()].filter((message) => message.author.id === guild.client.user.id).map((message) => message.id).reverse();
  const staffRole = staffRoleFor(ctx, category);
  for (const [index, message] of cards.entries()) {
    if (sent[index]) continue;
    const pings = index === 0 ? { users: [ticket.openerId], roles: staffRole ? [staffRole] : [] } : {};
    sent.push((await channel.send({ ...message, allowedMentions: { parse: [], ...pings } })).id);
  }
  finishOpening(ctx.db, ticket, sent[0] ?? '');
}

async function openingChannel(ctx: AppContext, guild: Guild, category: Category, ticket: Ticket): Promise<TextChannel> {
  if (ticket.channelId) return fetchChannel(guild, ticket);
  const permissionOverwrites = overwrites(ctx, guild, category, ticket);
  const reason = ticketTitle(ticket);

  // Discord nie ma „utwórz, jeśli jeszcze nie ma”. Po awarii rozpoznajemy swój kanał po znaczniku w temacie.
  const marker = `[ticket:${ticket.openInteractionId}]`;
  const existing = guild.channels.cache.find((channel) => channel.type === ChannelType.GuildText && (channel.topic?.includes(marker) ?? false));
  if (existing?.type === ChannelType.GuildText) {
    // Temat może wpisać każdy, kto zarządza kanałami, więc przed wysłaniem odpowiedzi zamykamy kanał przed resztą.
    await existing.permissionOverwrites.set(permissionOverwrites, reason);
    return existing;
  }

  const noRoom = noRoomReason(ctx, guild);
  if (noRoom) throw new UserError(noRoom);
  try {
    return await guild.channels.create({
      name: channelName(ticket),
      type: ChannelType.GuildText,
      parent: ctx.settings.get(guild.id, Bindings).ticketParentId,
      topic: `${ticketTitle(ticket)} ${marker}`,
      permissionOverwrites,
      reason,
    });
  } catch (err) {
    // Awaria Discorda to inny rodzaj błędu. Ten znaczy, że Discord odmówił i odmówi też za minutę.
    if (!isDiscordError(err)) throw err;
    ctx.log.error({ err, guildId: guild.id, ticketId: ticket.id }, 'Discord nie pozwolił utworzyć kanału ticketu');
    throw new UserError(explainDiscordError(err) ?? 'Discord nie pozwolił utworzyć kanału.');
  }
}

async function removeChannel(guild: Guild, ticket: Ticket): Promise<void> {
  try {
    await guild.channels.delete(ticket.channelId ?? '', ticketTitle(ticket));
  } catch (err) {
    if (!isDiscordError(err, E.UnknownChannel)) throw err;
  }
}

/** Krótka informacja w kanale ticketu. Nieudana nie cofa zmiany, o której mówi. */
export async function announce(ctx: AppContext, guild: Guild, ticket: Ticket, body: string, options: Pick<CardOptions, 'tone' | 'rows'> = {}): Promise<void> {
  try {
    const channel = await findChannel(ctx, guild, ticket);
    await channel?.send(card({ tone: 'neutral', body, ...options }));
  } catch (err) {
    ctx.log.warn({ err, guildId: guild.id, ticketId: ticket.id }, 'Nie udało się napisać w kanale ticketu');
  }
}
