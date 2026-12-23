import { nextNumber } from '../../db/counters.js';
import type { Db } from '../../db/open.js';

export type CloseCause = 'opener' | 'staff' | 'inactivity';

export interface Ticket {
  id: number;
  /** ID interakcji, która otworzyła ticket. W odróżnieniu od `id` nie powtórzy się nawet po przywróceniu bazy z kopii. */
  openInteractionId: string;
  guildId: string;
  number: number;
  categoryId: number;
  status: 'opening' | 'open' | 'closed' | 'deleted';
  openerId: string;
  channelId: string | null;
  controlMessageId: string | null;
  claimedBy: string | null;
  draft: string | null;
  rev: number;
  appliedRev: number;
  attempts: number;
  lastMessageId: string | null;
  warnedAt: number | null;
  createdAt: number;
  closedAt: number | null;
  closedBy: string | null;
  closeCause: CloseCause | null;
  closeReason: string | null;
}

/** Odpowiedź z formularza razem z pytaniem, na które odpowiada. */
export interface Answer {
  label: string;
  answer: string;
}

// ---- odczyt -----------------------------------------------------------------

function find(db: Db, guildId: string, where: string, params: Record<string, string | number>): Ticket[] {
  return db
    .prepare(
      `SELECT id, open_interaction_id AS openInteractionId, guild_id AS guildId, number, category_id AS categoryId, status, opener_id AS openerId, channel_id AS channelId,
         control_message_id AS controlMessageId, claimed_by AS claimedBy, draft, rev, applied_rev AS appliedRev, attempts,
         last_message_id AS lastMessageId, warned_at AS warnedAt, created_at AS createdAt,
         closed_at AS closedAt, closed_by AS closedBy, close_cause AS closeCause, close_reason AS closeReason
       FROM tickets WHERE guild_id = @guildId AND ${where} ORDER BY id`,
    )
    .all({ ...params, guildId }) as Ticket[];
}

export const getTicket = (db: Db, guildId: string, id: number) => find(db, guildId, 'id = @id', { id })[0];

export const ticketInChannel = (db: Db, guildId: string, channelId: string) => find(db, guildId, 'channel_id = @channelId', { channelId })[0];

/** Tickety, które liczą się do limitu tej osoby. */
export const liveTicketsOf = (db: Db, guildId: string, userId: string) => find(db, guildId, "opener_id = @userId AND status IN ('opening', 'open')", { userId });

/** Tickety, które powinny mieć kanał na Discordzie. */
export const ticketsWithChannel = (db: Db, guildId: string) => find(db, guildId, "status IN ('open', 'closed')", {});

/** Tickety, w których Discord nie zgadza się jeszcze z bazą. */
export const unsyncedTickets = (db: Db, guildId: string, dueBy: number) => find(db, guildId, 'applied_rev < rev AND next_attempt_at <= @dueBy', { dueBy });

/** Otwarte tickety, w których autor milczy od `silentSince`, a przypomnienia nie było albo przyszło przed `warnedBefore`. */
export const silentTickets = (db: Db, guildId: string, silentSince: number, warnedBefore: number) =>
  find(db, guildId, "status = 'open' AND waiting_on = 'opener' AND last_human_at <= @silentSince AND (warned_at IS NULL OR warned_at <= @warnedBefore)", { silentSince, warnedBefore });

/** Zamknięte tickety do usunięcia. Po nieudanym transkrypcie `next_attempt_at` odkłada kolejną próbę. */
export const expiredTickets = (db: Db, guildId: string, closedBefore: number) =>
  find(db, guildId, "status = 'closed' AND closed_at <= @closedBefore AND applied_rev = rev AND next_attempt_at <= @now", { closedBefore, now: Date.now() });

/** Osoby dodane do ticketu przez obsługę. */
export function memberIds(db: Db, ticket: Ticket): string[] {
  return db.prepare('SELECT user_id FROM ticket_members WHERE ticket_id = ? ORDER BY added_at').pluck().all(ticket.id) as string[];
}

/** Kiedy ta osoba ostatnio otworzyła ticket. Nieudane próby się nie liczą. */
export function lastOpenedAt(db: Db, guildId: string, userId: string): number {
  return db
    .prepare("SELECT COALESCE(MAX(created_at), 0) FROM tickets WHERE guild_id = ? AND opener_id = ? AND delete_cause IS NOT 'open_failed'")
    .pluck()
    .get(guildId, userId) as number;
}

// ---- zapis ------------------------------------------------------------------

/** Nazwy kolumn i warunki są stałymi z tego pliku, więc wklejanie ich do SQL jest bezpieczne. */
function update(db: Db, ticket: Ticket, where: string, values: Record<string, string | number | null>, extra: string[] = []): boolean {
  const set = [...Object.keys(values).map((column) => `${column} = @${column}`), ...extra].join(', ');
  const { changes } = db.prepare(`UPDATE tickets SET ${set} WHERE guild_id = @guildId AND id = @ticketId AND ${where}`).run({ ...values, guildId: ticket.guildId, ticketId: ticket.id });
  return changes === 1;
}

/**
 * Zmiana, którą trzeba pokazać na Discordzie: podbija `rev`, a resztę robi sync.
 * false znaczy, że ktoś był szybszy i ticket jest już w innym stanie.
 */
const change = (db: Db, ticket: Ticket, where: string, values: Record<string, string | number | null> = {}) =>
  update(db, ticket, where, { ...values, attempts: 0, next_attempt_at: 0 }, ['rev = rev + 1']);

/** Wywołuj w transakcji, która przed chwilą sprawdziła limity. Zwraca id. */
export function insertTicket(db: Db, input: { guildId: string; categoryId: number; openerId: string; interactionId: string; answers: Answer[] }): number {
  const { answers, ...rest } = input;
  return db
    .prepare(
      `INSERT INTO tickets (guild_id, number, category_id, status, opener_id, open_interaction_id, draft, last_human_at, created_at)
       VALUES (@guildId, @number, @categoryId, 'opening', @openerId, @interactionId, @draft, @now, @now) RETURNING id`,
    )
    .pluck()
    .get({ ...rest, number: nextNumber(db, input.guildId, 'ticket'), draft: JSON.stringify(answers), now: Date.now() }) as number;
}

export const setChannel = (db: Db, ticket: Ticket, channelId: string) => update(db, ticket, "status = 'opening'", { channel_id: channelId });

/** Kanał gotowy. Odpowiedzi z formularza są już na Discordzie, więc znikają z bazy. */
export const finishOpening = (db: Db, ticket: Ticket, controlMessageId: string) =>
  update(db, ticket, "status = 'opening'", { status: 'open', control_message_id: controlMessageId, draft: null });

export const claim = (db: Db, ticket: Ticket, userId: string) => change(db, ticket, "status = 'open' AND claimed_by IS NULL", { claimed_by: userId });

export const release = (db: Db, ticket: Ticket) => change(db, ticket, "status = 'open' AND claimed_by IS NOT NULL", { claimed_by: null });

export const close = (db: Db, ticket: Ticket, cause: CloseCause, by: string | null, reason: string | null) =>
  change(db, ticket, "status = 'open'", { status: 'closed', closed_at: Date.now(), closed_by: by, close_cause: cause, close_reason: reason, warned_at: null });

/** Po ponownym otwarciu czekamy na obsługę, żeby bot nie zamknął ticketu od razu z powodu dawnej ciszy. */
export const reopen = (db: Db, ticket: Ticket) =>
  change(db, ticket, "status = 'closed'", {
    status: 'open', closed_at: null, closed_by: null, close_cause: null, close_reason: null, waiting_on: 'staff', last_human_at: Date.now(),
  });

export const markDeleted = (db: Db, ticket: Ticket, cause: 'staff' | 'expired', transcript: 'posted' | 'skipped') =>
  change(db, ticket, "status = 'closed'", { status: 'deleted', deleted_at: Date.now(), delete_cause: cause, transcript });

/** Kanału nie ma: ktoś go usunął ręcznie albo nigdy nie powstał. Na Discordzie nie ma już nic do zrobienia, stąd applied_rev. */
export const markGone = (db: Db, ticket: Ticket, cause: 'channel_gone' | 'open_failed') =>
  change(db, ticket, "status <> 'deleted'", { status: 'deleted', deleted_at: Date.now(), delete_cause: cause, draft: null, applied_rev: ticket.rev + 1 });

/** Każe ułożyć kanał od nowa, np. gdy zmieniła się lista osób. */
export const touch = (db: Db, ticket: Ticket) => change(db, ticket, "status IN ('open', 'closed')");

/** false: ta osoba już jest w tickecie. */
export function addMember(db: Db, ticket: Ticket, userId: string, addedBy: string): boolean {
  return db.transaction(() => {
    const { changes } = db.prepare('INSERT INTO ticket_members (ticket_id, user_id, added_by, added_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING').run(ticket.id, userId, addedBy, Date.now());
    return changes === 1 && touch(db, ticket);
  })();
}

/** false: tej osoby nie ma na liście dodanych. */
export function removeMember(db: Db, ticket: Ticket, userId: string): boolean {
  return db.transaction(() => {
    const { changes } = db.prepare('DELETE FROM ticket_members WHERE ticket_id = ? AND user_id = ?').run(ticket.id, userId);
    return changes === 1 && touch(db, ticket);
  })();
}

export const setControlMessage = (db: Db, ticket: Ticket, messageId: string) => update(db, ticket, 'TRUE', { control_message_id: messageId });

/** Discord pokazuje już stan z `ticket.rev`. Jeśli w międzyczasie coś się zmieniło, sync zrobi jeszcze jedno przejście. */
export const markApplied = (db: Db, ticket: Ticket) => update(db, ticket, 'applied_rev < @applied_rev', { applied_rev: ticket.rev, attempts: 0, next_attempt_at: 0 });

export const retryAt = (db: Db, ticket: Ticket, at: number) => update(db, ticket, 'TRUE', { attempts: ticket.attempts + 1, next_attempt_at: at });

export const markWarned = (db: Db, ticket: Ticket) => update(db, ticket, "status = 'open'", { warned_at: Date.now() });

/** Wiadomość człowieka w tickecie. Gdy pisze obsługa, czekamy na autora. Gdy autor albo dodana osoba, czekamy na obsługę. */
export function recordMessage(db: Db, ticket: Ticket, message: { id: string; authorId: string; at: number }): void {
  const fromGuest = message.authorId === ticket.openerId || memberIds(db, ticket).includes(message.authorId);
  update(db, ticket, "status = 'open'", { last_human_at: message.at, last_message_id: message.id, waiting_on: fromGuest ? 'staff' : 'opener', warned_at: null });
}
