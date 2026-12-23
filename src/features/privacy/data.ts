import { DAY } from '../../core/time.js';
import type { AppContext } from '../../core/types.js';
import type { Db } from '../../db/open.js';
import { Retention } from '../../settings/sections.js';
import { VALID_FOR, verifiedAt } from '../gorka/verifications.js';
import { CASE_NAMES } from '../moderation/case-cards.js';
import type { CaseState, CaseType } from '../moderation/cases.js';
import { activeBlock, type Block } from '../tickets/blocks.js';
import { BATCH, deletePosted, forgetDeleted, type PostedMessage } from './posted.js';
import { CASE_CLOCK, countStaffActions, PERSONAL_COLUMNS, TICKET_FINISHED } from './tables.js';

export interface TicketData {
  number: number;
  category: string;
  confidential: 0 | 1;
  status: 'opening' | 'open' | 'closed' | 'deleted';
  finished: 0 | 1;
  channelId: string | null;
  createdAt: number;
  lastHumanAt: number;
  closedAt: number | null;
  closeCause: 'opener' | 'staff' | 'inactivity' | null;
  closeReason: string | null;
  deletedAt: number | null;
  draft: string | null;
}

interface MembershipData {
  number: number;
  category: string;
  confidential: 0 | 1;
  addedAt: number;
}

interface CaseData {
  number: number;
  type: CaseType;
  state: CaseState;
  reason: string;
  durationMs: number | null;
  createdAt: number;
  endedAt: number | null;
  revokedAt: number | null;
  revokeReason: string | null;
  clock: number | null;
}

interface MessageData extends PostedMessage {
  kind: keyof typeof MESSAGE_KINDS;
  number: number | null;
  createdAt: number;
  deleteAfter: number;
}

export interface PersonalData {
  tickets: TicketData[];
  memberships: MembershipData[];
  cases: CaseData[];
  block: Block | undefined;
  verifiedAt: number | undefined;
  messages: MessageData[];
  staffActions: { label: string; count: number }[];
}

/**
 * Wszystko, co baza wie o tej osobie na tym serwerze.
 *
 * `confidential: false` pomija poufne tickety. Bez tego każdy z „Zarządzaniem serwerem” sprawdziłby,
 * kto złożył poufną skargę, choć samego ticketu nie widzi.
 */
export function readPersonalData(db: Db, guildId: string, userId: string, { confidential }: { confidential: boolean }): PersonalData {
  const tickets = db
    .prepare(
      `SELECT number, label AS category, confidential, status, ${TICKET_FINISHED} AS finished, channel_id AS channelId, created_at AS createdAt,
         last_human_at AS lastHumanAt, closed_at AS closedAt, close_cause AS closeCause, close_reason AS closeReason, deleted_at AS deletedAt, draft
       FROM tickets JOIN ticket_categories c ON c.id = category_id
       WHERE tickets.guild_id = ? AND opener_id = ? ORDER BY number`,
    )
    .all(guildId, userId) as TicketData[];
  const memberships = db
    .prepare(
      `SELECT number, label AS category, confidential, added_at AS addedAt
       FROM ticket_members JOIN tickets t ON t.id = ticket_id JOIN ticket_categories c ON c.id = category_id
       WHERE t.guild_id = ? AND user_id = ? ORDER BY number`,
    )
    .all(guildId, userId) as MembershipData[];
  const cases = db
    .prepare(
      `SELECT number, type, state, reason, duration_ms AS durationMs, created_at AS createdAt, ended_at AS endedAt,
         revoked_at AS revokedAt, revoke_reason AS revokeReason, ${CASE_CLOCK} AS clock
       FROM cases WHERE guild_id = ? AND target_id = ? ORDER BY number`,
    )
    .all(guildId, userId) as CaseData[];
  const messages = db
    .prepare(
      `SELECT message_id AS messageId, channel_id AS channelId, kind, ref_number AS number, created_at AS createdAt, delete_after AS deleteAfter
       FROM posted_messages WHERE guild_id = ? AND subject_user_id = ? ORDER BY created_at`,
    )
    .all(guildId, userId) as MessageData[];
  const allowed = (item: { confidential: 0 | 1 }) => confidential || item.confidential === 0;
  return {
    tickets: tickets.filter(allowed),
    memberships: memberships.filter(allowed),
    cases,
    block: activeBlock(db, guildId, userId),
    verifiedAt: verifiedAt(db, guildId, userId),
    messages,
    staffActions: countStaffActions(db, guildId, userId),
  };
}

export interface EraseResult {
  tickets: number;
  messages: number;
  /** Tych wiadomości Discord nie pozwolił teraz usunąć. */
  failed: number;
  /** Te nie zmieściły się w jednej porcji. */
  waiting: number;
}

/** Usuwa to, co wolno usunąć na życzenie. Liczy wszystko od nowa, bo podgląd mógł się zestarzeć. */
export function erasePersonalData(ctx: AppContext, guildId: string, userId: string): Promise<EraseResult> {
  const { db } = ctx;
  return ctx.locks.run(`dane:${guildId}:${userId}`, async () => {
    const mine = "guild_id = ? AND subject_user_id = ? AND kind IN ('transcript', 'event')";
    const tickets = db.transaction(() => {
      // Od tej chwili wiadomości są po terminie, więc resztę dokończy zadanie czyszczące, nawet po restarcie.
      db.prepare(`UPDATE posted_messages SET delete_after = min(delete_after, ?) WHERE ${mine}`).run(Date.now(), guildId, userId);
      return db.prepare(`DELETE FROM tickets WHERE guild_id = ? AND opener_id = ? AND ${TICKET_FINISHED}`).run(guildId, userId).changes;
    })();
    const messages = db.prepare(`SELECT message_id AS messageId, channel_id AS channelId FROM posted_messages WHERE ${mine} ORDER BY failures`).all(guildId, userId) as PostedMessage[];
    const { deleted, failed } = await deletePosted(ctx, messages.slice(0, BATCH));
    forgetDeleted(ctx);
    return { tickets, messages: deleted, failed, waiting: Math.max(0, messages.length - BATCH) };
  });
}

const TICKET_STATES = { opening: 'otwiera się', open: 'otwarty', closed: 'zamknięty', deleted: 'usunięty' } as const;
const CLOSE_CAUSES = { opener: 'autor ticketu', staff: 'obsługa', inactivity: 'bot, z powodu braku odpowiedzi' } as const;
const CASE_STATES: Record<CaseState, string> = { pending: 'w toku', done: 'wykonana', failed: 'nieudana', unknown: 'nie wiadomo, czy się udała' };
const MESSAGE_KINDS = { transcript: 'transkrypt ticketu', case: 'wpis o sprawie', event: 'dziennik zdarzeń' } as const;

/** Data w pliku. Zawsze UTC, żeby plik znaczył to samo na każdym komputerze. */
const when = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

/** Plik do pobrania. Osoby z obsługi są w nim tylko jako zespół, żeby nikt nie miał pretensji do konkretnego ucznia. */
export function toFile(ctx: AppContext, guildId: string, userId: string, data: PersonalData): Buffer {
  const { ticketDays, caseDays } = ctx.settings.get(guildId, Retention);
  const content = {
    serwer: guildId,
    osoba: userId,
    wygenerowano: when(Date.now()),
    tickety: data.tickets.map((ticket) => ({
      numer: ticket.number,
      kategoria: ticket.category,
      stan: TICKET_STATES[ticket.status],
      otwarto: when(ticket.createdAt),
      ostatniaWiadomosc: when(ticket.lastHumanAt),
      zamknieto: when(ticket.closedAt),
      ktoZamknal: ticket.closeCause && CLOSE_CAUSES[ticket.closeCause],
      powodZamkniecia: ticket.closeReason,
      usunietoKanal: when(ticket.deletedAt),
      znika: ticket.deletedAt === null ? null : when(ticket.deletedAt + ticketDays * DAY),
      ...(ticket.draft !== null && { odpowiedziCzekajaceNaWyslanie: JSON.parse(ticket.draft) as unknown }),
    })),
    dodanieDoCudzychTicketow: data.memberships.map((item) => ({ numer: item.number, kategoria: item.category, dodano: when(item.addedAt) })),
    sprawy: data.cases.map((item) => ({
      numer: item.number,
      rodzaj: CASE_NAMES[item.type],
      stan: CASE_STATES[item.state],
      wystawil: 'zespół moderacji',
      powod: item.reason,
      data: when(item.createdAt),
      ...(item.durationMs !== null && { trwaDo: when(item.createdAt + item.durationMs) }),
      ...(item.type === 'ban' && { koniecBana: when(item.endedAt) }),
      uchylono: when(item.revokedAt),
      powodUchylenia: item.revokeReason,
      znika: item.clock === null ? null : when(item.clock + caseDays * DAY),
    })),
    blokadaTicketow: data.block ? { powod: data.block.reason, nalozyl: 'zespół obsługi', trwaDo: when(data.block.expiresAt) } : null,
    kontoSzkolne: data.verifiedAt === undefined ? null : { potwierdzono: when(data.verifiedAt), znika: when(data.verifiedAt + VALID_FOR) },
    wiadomosciBota: data.messages.map((item) => ({
      rodzaj: MESSAGE_KINDS[item.kind],
      numer: item.number,
      data: when(item.createdAt),
      znika: when(item.deleteAfter),
      link: `https://discord.com/channels/${guildId}/${item.channelId}/${item.messageId}`,
    })),
    pracaWObsludze: Object.fromEntries(data.staffActions.map(({ label, count }) => [label, count])),
    zasady: PERSONAL_COLUMNS.map((item) => ({ dane: item.label, pokazujemy: item.shown === 'rows' ? 'w całości' : 'tylko liczbę', usuwaMojeDaneUsun: item.erasable, znika: item.expires })),
  };
  return Buffer.from(JSON.stringify(content, null, 2), 'utf8');
}
