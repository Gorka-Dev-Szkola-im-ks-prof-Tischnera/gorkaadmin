import { ComponentType, PermissionFlagsBits, type AnySelectMenuInteraction, type ButtonInteraction, type ChatInputCommandInteraction, type Guild, type ModalSubmitInteraction } from 'discord.js';
import { sendDm } from '../../core/dm.js';
import { UserError } from '../../core/errors.js';
import { requirePermission } from '../../core/permissions.js';
import { deferPrivate, respond, type Repliable } from '../../core/respond.js';
import { clean, safe, safeLine } from '../../core/text.js';
import { SECOND, discordTime } from '../../core/time.js';
import type { AppContext } from '../../core/types.js';
import { card, row, success } from '../../core/ui.js';
import { General, Tickets } from '../../settings/sections.js';
import { isTicketStaff, staffRoleFor } from './access.js';
import { activeBlock } from './blocks.js';
import { getCategory, type Category } from './categories.js';
import * as store from './store.js';
import type { CloseCause, Ticket } from './store.js';
import { announce, findChannel, noRoomReason, syncTicket, ticketLock } from './sync.js';
import { postTranscript } from './transcript.js';
import { closeForm, closedText, confirmDeleteButton, deletionTime, forceDeleteButton, questionsOf, ticketForm, ticketTitle } from './view.js';

type Button = ButtonInteraction<'cached'>;
type Modal = ModalSubmitInteraction<'cached'>;
type SlashCommand = ChatInputCommandInteraction<'cached'>;

// ---- otwieranie -------------------------------------------------------------

/**
 * Wszystko, co musi być prawdą, żeby otworzyć ticket. Sprawdzamy to dwa razy: po wyborze z listy
 * i po wysłaniu formularza, bo między nimi może minąć dużo czasu. Czyta tylko bazę i pamięć bota,
 * bo formularz musi pokazać się w 3 sekundy.
 */
function checkOpening(ctx: AppContext, guild: Guild, userId: string, categoryId: number): Category {
  const { contact } = ctx.settings.get(guild.id, General);
  const elsewhere = contact ? ` Możesz też zgłosić się tutaj: ${safeLine(contact)}.` : '';

  const category = getCategory(ctx.db, guild.id, categoryId);
  if (!category || category.archivedAt !== null) throw new UserError('Tej kategorii już nie ma. Wybierz inną z listy.');
  if (!staffRoleFor(ctx, category)) throw new UserError(`Nikt teraz nie obsługuje tej kategorii, więc nikt nie zobaczyłby Twojego ticketu.${elsewhere}`);

  const live = store.liveTicketsOf(ctx.db, guild.id, userId);
  const same = live.find((ticket) => ticket.categoryId === category.id);
  if (same) throw new UserError(same.status === 'open' ? `Masz już otwarty ticket w tej kategorii: <#${same.channelId}>.` : 'Twój ticket w tej kategorii właśnie się otwiera. Poczekaj chwilę.');

  // Skarga ma dojść nawet wtedy, gdy osoba, której dotyczy, zablokowała autora.
  const block = category.confidential ? undefined : activeBlock(ctx.db, guild.id, userId);
  if (block) throw new UserError(`Nie możesz teraz otwierać ticketów. Blokada kończy się ${discordTime(block.expiresAt)}.${elsewhere}\n**Powód:** ${safe(block.reason)}`);

  const { maxPerUser, cooldownSeconds } = ctx.settings.get(guild.id, Tickets);
  if (live.length >= maxPerUser) {
    const links = live.map((ticket) => (ticket.channelId ? `<#${ticket.channelId}>` : ticketTitle(ticket))).join(', ');
    throw new UserError(`Masz już maksymalną liczbę otwartych ticketów: ${links}. Zamknij któryś, żeby otworzyć nowy.`);
  }
  const readyAt = store.lastOpenedAt(ctx.db, guild.id, userId) + cooldownSeconds * SECOND;
  if (readyAt > Date.now()) throw new UserError(`Między ticketami trzeba chwilę odczekać. Następny możesz otworzyć ${discordTime(readyAt, 'R')}.`);

  const noRoom = noRoomReason(ctx, guild);
  if (noRoom) throw new UserError(`${noRoom}${elsewhere}`);
  return category;
}

/**
 * Aplikacja Discorda zapamiętuje wybór na liście i drugi raz tej samej kategorii nie wyśle, np. po zamknięciu
 * formularza. Edycja wiadomości czyści wybór. Nie czekamy na nią, bo odpowiedź ma tylko 3 sekundy.
 */
function clearSelection(ctx: AppContext, { message, guildId }: AnySelectMenuInteraction<'cached'>): void {
  const edited = message.edit({ components: message.components }).catch((err: unknown) => {
    ctx.log.warn({ err, guildId }, 'Nie udało się wyczyścić wyboru na panelu ticketów');
  });
  ctx.inFlight.track(edited);
}

/** Wybór kategorii na panelu. Formularz musi być pierwszą odpowiedzią. */
export async function chooseCategory(ctx: AppContext, interaction: AnySelectMenuInteraction<'cached'>): Promise<void> {
  try {
    const category = checkOpening(ctx, interaction.guild, interaction.user.id, Number(interaction.values[0]));
    await interaction.showModal(ticketForm(ctx, interaction.guild, category));
  } finally {
    clearSelection(ctx, interaction);
  }
}

export async function submitTicket(ctx: AppContext, interaction: Modal, args: string[]): Promise<void> {
  await deferPrivate(interaction);
  const { guild, user } = interaction;
  const id = ctx.db
    .transaction(() => {
      const category = checkOpening(ctx, guild, user.id, Number(args[0]));
      const questions = questionsOf(category);
      const answers = [...interaction.fields.fields.values()]
        .map((field, index) => ({
          // Ktoś mógł zmienić pytania, gdy formularz był otwarty. Odpowiedź i tak ma dojść.
          label: questions[index]?.label ?? `Pytanie ${index + 1}`,
          answer: field.type === ComponentType.TextInput ? clean(field.value) : '',
        }))
        .filter(({ answer }) => answer);
      return store.insertTicket(ctx.db, { guildId: guild.id, categoryId: category.id, openerId: user.id, interactionId: interaction.id, answers });
    })
    .immediate();

  const problem = await syncTicket(ctx, guild.id, id);
  const ticket = store.getTicket(ctx.db, guild.id, id);
  if (ticket?.status === 'deleted') throw new UserError(`Nie udało się otworzyć ticketu. ${problem ?? ''} Daj znać administracji serwera.`);
  await finish(interaction, problem, `Twój ticket jest gotowy: <#${ticket?.channelId}>`);
}

// ---- co wolno w kanale ticketu ----------------------------------------------

interface Here {
  ticket: Ticket;
  category: Category;
}

/**
 * Ticket z kanału, w którym ktoś kliknął albo wpisał polecenie. `args` z przycisku to dane od klienta,
 * więc służą tylko do sprawdzenia, czy przycisk naprawdę należy do tego kanału.
 */
function ticketHere(ctx: AppContext, interaction: Repliable, args?: string[]): Here & { isStaff: boolean } {
  const ticket = store.ticketInChannel(ctx.db, interaction.guildId, interaction.channelId ?? '');
  const category = ticket && getCategory(ctx.db, ticket.guildId, ticket.categoryId);
  if (!ticket || !category || (args && args[0] !== String(ticket.id))) {
    throw new UserError(args ? 'Ten przycisk nie należy do tego kanału. Użyj przycisków z pierwszej wiadomości w swoim tickecie.' : 'To polecenie działa tylko w kanale ticketu.');
  }
  const isStaff = isTicketStaff(ctx, interaction.member, category);
  if (!isStaff && interaction.user.id !== ticket.openerId) throw new UserError('Może to zrobić tylko autor ticketu albo obsługa.');
  return { ticket, category, isStaff };
}

function ticketForStaff(ctx: AppContext, interaction: Repliable, args?: string[]): Here {
  const { isStaff, ...here } = ticketHere(ctx, interaction, args);
  if (!isStaff) throw new UserError('Może to zrobić tylko obsługa ticketów.');
  return here;
}

/** Dla kogoś, kto kliknął o chwilę za późno albo w starą wiadomość: co się stało z ticketem. */
function tooLate(ctx: AppContext, stale: Ticket): UserError {
  const ticket = store.getTicket(ctx.db, stale.guildId, stale.id);
  if (ticket?.status === 'opening') return new UserError('Ten ticket dopiero się otwiera. Spróbuj za chwilę.');
  if (ticket?.status === 'closed') return new UserError('Ten ticket jest już zamknięty.');
  if (ticket?.status !== 'open') return new UserError('Ten ticket jest już usunięty.');
  return new UserError(ticket.claimedBy ? `Ten ticket jest otwarty i prowadzi go <@${ticket.claimedBy}>.` : 'Ten ticket jest otwarty i nikt go nie prowadzi.');
}

/** Zmiana jest już w bazie. `problem` mówi, że Discord pokaże ją z opóźnieniem. */
function finish(interaction: Repliable, problem: string | null, done: string): Promise<void> {
  return respond(interaction, problem ? card({ tone: 'warning', body: problem }) : success(done));
}

// ---- przejmowanie -----------------------------------------------------------

export async function claim(ctx: AppContext, interaction: Button, args: string[]): Promise<void> {
  await deferPrivate(interaction);
  const { ticket } = ticketForStaff(ctx, interaction, args);
  if (ticket.openerId === interaction.user.id) throw new UserError('To Twój ticket. Musi go przejąć ktoś inny z obsługi.');
  if (!store.claim(ctx.db, ticket, interaction.user.id)) throw tooLate(ctx, ticket);
  const problem = await syncTicket(ctx, ticket.guildId, ticket.id);
  await announce(ctx, interaction.guild, ticket, `Ticket prowadzi teraz <@${interaction.user.id}>.`);
  await finish(interaction, problem, 'Prowadzisz ten ticket.');
}

export async function release(ctx: AppContext, interaction: Button, args: string[]): Promise<void> {
  await deferPrivate(interaction);
  const { ticket } = ticketForStaff(ctx, interaction, args);
  const isAdmin = interaction.member.permissions.has(PermissionFlagsBits.Administrator);
  if (ticket.claimedBy && ticket.claimedBy !== interaction.user.id && !isAdmin) {
    throw new UserError(`Ten ticket prowadzi <@${ticket.claimedBy}>. Oddać go może ta osoba albo administrator.`);
  }
  if (!store.release(ctx.db, ticket)) throw tooLate(ctx, ticket);
  const problem = await syncTicket(ctx, ticket.guildId, ticket.id);
  await announce(ctx, interaction.guild, ticket, 'Ticket czeka na kogoś z obsługi.');
  await finish(interaction, problem, 'Ticket może teraz przejąć ktoś inny.');
}

// ---- zamykanie i ponowne otwieranie -----------------------------------------

export async function askToClose(ctx: AppContext, interaction: Button, args: string[]): Promise<void> {
  const { ticket } = ticketHere(ctx, interaction, args);
  if (ticket.status !== 'open') throw tooLate(ctx, ticket);
  await interaction.showModal(closeForm(ticket));
}

/** Formularz z przycisku „Zamknij” albo `/ticket zamknij`. */
export async function closeByPerson(ctx: AppContext, interaction: Modal | SlashCommand, reason: string | null, args?: string[]): Promise<void> {
  await deferPrivate(interaction);
  const { ticket } = ticketHere(ctx, interaction, args);
  const cause = ticket.openerId === interaction.user.id ? 'opener' : 'staff';
  const problem = await closeTicket(ctx, interaction.guild, ticket, cause, interaction.user.id, clean(reason ?? '', 300) || null);
  await finish(interaction, problem, 'Ticket jest zamknięty.');
}

export async function closeTicket(ctx: AppContext, guild: Guild, ticket: Ticket, cause: CloseCause, by: string | null, reason: string | null): Promise<string | null> {
  if (!store.close(ctx.db, ticket, cause, by, reason)) throw tooLate(ctx, ticket);
  const problem = await syncTicket(ctx, guild.id, ticket.id);
  const closed = store.getTicket(ctx.db, guild.id, ticket.id) ?? ticket;
  await announce(ctx, guild, closed, closedText(closed));
  // Zamknięte DM-y potrafią trwać kilka sekund, a osoba, która kliknęła, czeka na odpowiedź.
  ctx.inFlight.track(tellOpener(ctx, guild, closed));
  return problem;
}

async function tellOpener(ctx: AppContext, guild: Guild, ticket: Ticket): Promise<void> {
  const opener = await ctx.client.users.fetch(ticket.openerId).catch(() => null);
  if (!opener) return;
  const link = `https://discord.com/channels/${guild.id}/${ticket.channelId}`;
  await sendDm(
    ctx,
    opener,
    card({
      title: `${ticketTitle(ticket)} na serwerze ${safeLine(guild.name)}`,
      body: `${closedText(ticket)}\n\nRozmowę możesz przeczytać tutaj: ${link}\nKanał zniknie ${discordTime(deletionTime(ctx, ticket), 'R')}.`,
    }),
  );
}

export async function reopen(ctx: AppContext, interaction: Button, args: string[]): Promise<void> {
  await deferPrivate(interaction);
  const { ticket } = ticketForStaff(ctx, interaction, args);
  if (ticket.status !== 'closed') throw tooLate(ctx, ticket);
  const newer = store.liveTicketsOf(ctx.db, ticket.guildId, ticket.openerId).find(({ categoryId }) => categoryId === ticket.categoryId);
  if (newer) throw new UserError(`Autor ma już nowszy ticket w tej kategorii: ${newer.channelId ? `<#${newer.channelId}>` : ticketTitle(newer)}. Zamknij go, jeśli chcesz wrócić do tego.`);
  store.reopen(ctx.db, ticket);
  const problem = await syncTicket(ctx, ticket.guildId, ticket.id);
  await announce(ctx, interaction.guild, ticket, `Ticket otwarty ponownie przez <@${interaction.user.id}>.`);
  await finish(interaction, problem, 'Ticket jest znowu otwarty.');
}

// ---- usuwanie ---------------------------------------------------------------

export async function askToDelete(ctx: AppContext, interaction: Button, args: string[]): Promise<void> {
  const { ticket, category } = ticketForStaff(ctx, interaction, args);
  if (ticket.status !== 'closed') throw tooLate(ctx, ticket);
  const record = category.confidential ? 'To poufna kategoria, więc nie zostanie żaden zapis.' : 'Zapis rozmowy trafi do dziennika transkryptów, ale bez załączonych plików.';
  await respond(
    interaction,
    card({ tone: 'warning', title: `Usunąć ${ticketTitle(ticket)}?`, body: `Kanał i wszystkie wiadomości znikną na zawsze. ${record}`, rows: [row(confirmDeleteButton(ticket))] }),
  );
}

/** Druga zgoda na usunięcie. `skipTranscript` to „Usuń bez zapisu”, gdy transkryptu nie da się wysłać. */
export async function deleteByPerson(ctx: AppContext, interaction: Button, args: string[], skipTranscript = false): Promise<void> {
  const { ticket } = ticketForStaff(ctx, interaction, args);
  if (skipTranscript) requirePermission(interaction.member, 'ManageGuild');
  if (ticket.status !== 'closed') throw tooLate(ctx, ticket);
  // Od razu zabieramy przycisk, bo zapis długiej rozmowy trwa, a kolejne kliknięcia nic nie dadzą.
  await interaction.update(card({ tone: 'neutral', body: 'Usuwam ticket. To może chwilę potrwać.' }));

  const refusal = await prepareDeletion(ctx, interaction.guild, ticket, { cause: 'staff', by: interaction.user.id, skipTranscript });
  if (refusal) {
    await interaction.editReply(
      card({
        tone: 'danger',
        title: 'Kanał zostaje, bo nie udało się zapisać rozmowy',
        body: `${refusal}\n\nPotem kliknij „Usuń” jeszcze raz. Jeśli zapis nie jest potrzebny, ticket może usunąć osoba z uprawnieniem „Zarządzanie serwerem”.`,
        rows: [row(forceDeleteButton(ticket))],
      }),
    );
    return;
  }
  const problem = await syncTicket(ctx, ticket.guildId, ticket.id);
  // Gdy się udało, nie ma już kanału, w którym można odpowiedzieć.
  if (problem) await interaction.editReply(card({ tone: 'warning', body: problem }));
}

/**
 * Najpierw zapis rozmowy, dopiero potem ticket wolno oznaczyć jako usunięty. Kanał kasuje sync.
 * Oddaje null albo powód, dla którego ticket musi zostać.
 */
export function prepareDeletion(
  ctx: AppContext,
  guild: Guild,
  ticket: Ticket,
  request: { cause: 'staff' | 'expired'; by: string | null; skipTranscript?: boolean },
): Promise<string | null> {
  return ctx.locks.run(ticketLock(ticket.id), async () => {
    // Dwie osoby mogły potwierdzić naraz. Druga nie wysyła już drugiego zapisu.
    if (store.getTicket(ctx.db, ticket.guildId, ticket.id)?.status !== 'closed') throw tooLate(ctx, ticket);
    const category = getCategory(ctx.db, ticket.guildId, ticket.categoryId);
    const skip = category?.confidential || request.skipTranscript;
    if (category && !skip) {
      const channel = await findChannel(ctx, guild, ticket);
      const refusal = channel && (await postTranscript(ctx, guild, channel, category, ticket, request.by));
      if (refusal) return refusal;
    }
    // Ktoś mógł otworzyć ticket ponownie, gdy zapisywaliśmy rozmowę. Wtedy nic nie usuwamy.
    if (!store.markDeleted(ctx.db, ticket, request.cause, skip ? 'skipped' : 'posted')) throw tooLate(ctx, ticket);
    return null;
  });
}

// ---- osoby w tickecie -------------------------------------------------------

export async function addPerson(ctx: AppContext, interaction: SlashCommand): Promise<void> {
  await deferPrivate(interaction);
  const { ticket, category } = ticketForStaff(ctx, interaction);
  const member = interaction.options.getMember('osoba');
  if (ticket.status !== 'open') throw tooLate(ctx, ticket);
  if (!member) throw new UserError('Tej osoby nie ma na serwerze.');
  if (member.user.bot) throw new UserError('Do ticketu można dodać tylko ludzi.');
  if (member.id === ticket.openerId || isTicketStaff(ctx, member, category)) throw new UserError('Ta osoba już widzi ten ticket.');
  if (!store.addMember(ctx.db, ticket, member.id, interaction.user.id)) throw new UserError('Ta osoba jest już dodana do ticketu.');
  const problem = await syncTicket(ctx, ticket.guildId, ticket.id);
  await announce(ctx, interaction.guild, ticket, `Do ticketu dołącza <@${member.id}>. Dodaje: <@${interaction.user.id}>.`);
  await finish(interaction, problem, `<@${member.id}> widzi teraz ten ticket razem z całą wcześniejszą rozmową. Jeśli to pomyłka, użyj \`/ticket odejmij\`.`);
}

export async function removePerson(ctx: AppContext, interaction: SlashCommand): Promise<void> {
  await deferPrivate(interaction);
  const { ticket } = ticketForStaff(ctx, interaction);
  const user = interaction.options.getUser('osoba', true);
  if (user.id === ticket.openerId) throw new UserError('To autor ticketu, nie da się go odjąć. Możesz zamknąć ticket.');
  if (!store.removeMember(ctx.db, ticket, user.id)) throw new UserError('Nikt nie dodawał tej osoby do ticketu. Obsługa widzi go dzięki swojej roli.');
  const problem = await syncTicket(ctx, ticket.guildId, ticket.id);
  await announce(ctx, interaction.guild, ticket, `<@${user.id}> nie widzi już tego ticketu. Odejmuje: <@${interaction.user.id}>.`);
  await finish(interaction, problem, `<@${user.id}> nie widzi już tego ticketu.`);
}
