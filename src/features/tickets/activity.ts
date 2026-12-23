import { Events, RESTJSONErrorCodes, type Guild, type Message } from 'discord.js';
import { sendDm } from '../../core/dm.js';
import { isDiscordError } from '../../core/errors.js';
import { on } from '../../core/events.js';
import { DAY, HOUR, discordTime } from '../../core/time.js';
import type { AppContext } from '../../core/types.js';
import { card, failure, row } from '../../core/ui.js';
import { Tickets } from '../../settings/sections.js';
import { closeTicket, prepareDeletion } from './service.js';
import * as store from './store.js';
import type { Ticket } from './store.js';
import { activeGuilds, announce, findChannel, syncTicket } from './sync.js';
import { deleteButton, ticketTitle } from './view.js';

/** Błąd przy jednym tickecie nie może zatrzymać pozostałych. */
async function forEach(ctx: AppContext, tickets: Ticket[], action: (ticket: Ticket) => Promise<unknown>): Promise<void> {
  for (const ticket of tickets) {
    try {
      await action(ticket);
    } catch (err) {
      ctx.log.error({ err, guildId: ticket.guildId, ticketId: ticket.id }, 'Błąd przy sprawdzaniu ticketu');
    }
  }
}

// ---- zdarzenia --------------------------------------------------------------

const isPerson = (message: Message) => !message.author.bot && !message.system;

const record = (ctx: AppContext, ticket: Ticket, message: Message) =>
  store.recordMessage(ctx.db, ticket, { id: message.id, authorId: message.author.id, at: message.createdTimestamp });

export function registerTicketEvents(ctx: AppContext): void {
  on(ctx, Events.MessageCreate, (message) => {
    if (!message.inGuild() || !isPerson(message)) return;
    const ticket = store.ticketInChannel(ctx.db, message.guildId, message.channelId);
    if (ticket) record(ctx, ticket, message);
  });

  // Gdy kanał kasuje bot, ticket jest już oznaczony jako usunięty i nic się tu nie zmienia.
  on(ctx, Events.ChannelDelete, (channel) => {
    if (channel.isDMBased()) return;
    const ticket = store.ticketInChannel(ctx.db, channel.guild.id, channel.id);
    if (ticket) store.markGone(ctx.db, ticket, 'channel_gone');
  });

  on(ctx, Events.GuildMemberRemove, async (member) => {
    const open = store.ticketsWithChannel(ctx.db, member.guild.id).filter((ticket) => ticket.status === 'open');
    for (const ticket of open) {
      if (ticket.openerId === member.id) {
        await announce(ctx, member.guild, ticket, 'Autor ticketu wyszedł z serwera. Jeśli sprawa jest załatwiona, zamknij ticket.');
      }
      if (ticket.claimedBy === member.id && store.release(ctx.db, ticket)) {
        await syncTicket(ctx, ticket.guildId, ticket.id);
        await announce(ctx, member.guild, ticket, 'Osoba, która prowadziła ticket, wyszła z serwera. Ticket czeka na kogoś z obsługi.');
      }
    }
  });

  // Po powrocie na serwer autor ma znowu widzieć swój kanał.
  on(ctx, Events.GuildMemberAdd, async (member) => {
    for (const ticket of store.ticketsWithChannel(ctx.db, member.guild.id)) {
      if (ticket.openerId === member.id && store.touch(ctx.db, ticket)) await syncTicket(ctx, ticket.guildId, ticket.id);
    }
  });
}

// ---- dokańczanie po awarii --------------------------------------------------

/** Dokańcza to, czego Discord jeszcze nie przyjął. */
export async function retryUnsynced(ctx: AppContext, dueBy = Date.now()): Promise<void> {
  for (const guild of activeGuilds(ctx)) {
    await forEach(ctx, store.unsyncedTickets(ctx.db, guild.id, dueBy), async (ticket) => {
      const problem = await syncTicket(ctx, guild.id, ticket.id);
      const failed = ticket.status === 'opening' && store.getTicket(ctx.db, guild.id, ticket.id)?.status === 'deleted';
      // Autor usłyszał wcześniej, że kanał powstanie za chwilę. Teraz wiemy, że nie powstanie.
      if (failed) await sendDm(ctx, await ctx.client.users.fetch(ticket.openerId), failure(`${ticketTitle(ticket)} nie powstał. ${problem ?? ''} Daj znać administracji serwera.`));
    });
  }
}

/** Po starcie nie czekamy na termin kolejnej próby i sprawdzamy, czy ktoś nie usunął kanałów, gdy bot nie działał. */
export async function recoverTickets(ctx: AppContext): Promise<void> {
  await retryUnsynced(ctx, Number.MAX_SAFE_INTEGER);
  for (const guild of activeGuilds(ctx)) {
    await forEach(ctx, store.ticketsWithChannel(ctx.db, guild.id), async (ticket) => {
      if (await findChannel(ctx, guild, ticket)) await releaseIfGone(ctx, guild, ticket);
    });
  }
}

/** O wyjściu osoby, która prowadziła ticket, bot nie dowie się, jeśli był wtedy wyłączony. */
async function releaseIfGone(ctx: AppContext, guild: Guild, ticket: Ticket): Promise<void> {
  if (!ticket.claimedBy) return;
  try {
    await guild.members.fetch({ user: ticket.claimedBy, force: true });
  } catch (err) {
    if (!isDiscordError(err, RESTJSONErrorCodes.UnknownMember)) throw err;
    if (store.release(ctx.db, ticket)) await syncTicket(ctx, guild.id, ticket.id);
  }
}

// ---- cisza i sprzątanie -----------------------------------------------------

/** Przypomina autorowi o ciszy, zamyka porzucone tickety i usuwa dawno zamknięte. */
export async function sweepTickets(ctx: AppContext): Promise<void> {
  for (const guild of activeGuilds(ctx)) {
    const { inactivityHours, graceHours, deleteAfterHours } = ctx.settings.get(guild.id, Tickets);
    const now = Date.now();
    if (inactivityHours > 0) {
      const silent = store.silentTickets(ctx.db, guild.id, now - inactivityHours * HOUR, now - graceHours * HOUR);
      await forEach(ctx, silent, (ticket) => handleSilence(ctx, guild, ticket, graceHours * HOUR));
    }
    await forEach(ctx, store.expiredTickets(ctx.db, guild.id, now - deleteAfterHours * HOUR), (ticket) => expire(ctx, guild, ticket));
  }
}

async function handleSilence(ctx: AppContext, guild: Guild, ticket: Ticket, grace: number): Promise<void> {
  const channel = await findChannel(ctx, guild, ticket);
  if (!channel) return;
  // Ktoś mógł napisać, gdy bot był wyłączony. O takich wiadomościach wie tylko Discord.
  const recent = await channel.messages.fetch({ limit: 100, cache: false });
  const newest = recent.find(isPerson);
  if (newest && BigInt(newest.id) > BigInt(ticket.lastMessageId ?? 0)) return record(ctx, ticket, newest);

  if (ticket.warnedAt !== null) {
    if (isUnchanged(ctx, ticket)) await closeTicket(ctx, guild, ticket, 'inactivity', null, null);
    return;
  }
  await channel.send({
    ...card({
      tone: 'warning',
      body: `<@${ticket.openerId}>, obsługa czeka na Twoją odpowiedź. Jeśli nic nie napiszesz, ticket zamknie się ${discordTime(Date.now() + grace, 'R')}.`,
    }),
    allowedMentions: { parse: [], users: [ticket.openerId] },
  });
  // Dopiero po wysłaniu: termin zamknięcia liczymy od przypomnienia, które autor naprawdę dostał.
  if (isUnchanged(ctx, ticket)) store.markWarned(ctx.db, ticket);
}

/** Czy nikt nic nie napisał, gdy czekaliśmy na Discorda. */
function isUnchanged(ctx: AppContext, ticket: Ticket): boolean {
  return store.getTicket(ctx.db, ticket.guildId, ticket.id)?.lastMessageId === ticket.lastMessageId;
}

async function expire(ctx: AppContext, guild: Guild, ticket: Ticket): Promise<void> {
  const refusal = await prepareDeletion(ctx, guild, ticket, { cause: 'expired', by: null });
  if (!refusal) {
    await syncTicket(ctx, guild.id, ticket.id);
    return;
  }
  // Raz na dobę wystarczy: co 5 minut ta sama wiadomość zasypałaby kanał.
  store.retryAt(ctx.db, ticket, Date.now() + DAY);
  await announce(ctx, guild, ticket, `Nie usuwam jeszcze tego ticketu, bo nie udało się zapisać rozmowy. ${refusal} Spróbuję znowu za dobę.`, {
    tone: 'warning',
    rows: [row(deleteButton(ticket))],
  });
}
