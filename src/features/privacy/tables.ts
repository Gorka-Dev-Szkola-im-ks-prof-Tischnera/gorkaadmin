import type { Db } from '../../db/open.js';

/** Kolumna z ID osoby. Test pilnuje, żeby żadna nowa migracja nie ominęła tej listy. */
export interface PersonalColumn {
  table: string;
  column: string;
  /** Nazwa dla ludzi. Trafia do pliku z `/moje-dane pokaz`. */
  label: string;
  /** rows: wiersz opisuje tę osobę, więc dostaje go w całości. count: opisuje kogoś innego, więc podajemy tylko liczbę. */
  shown: 'rows' | 'count';
  /** Czy `/moje-dane usun` kasuje to od razu. */
  erasable: boolean;
  /** Kiedy znika samo. „Nigdy” nie jest dozwoloną odpowiedzią. */
  expires: string;
  /** Których wierszy dotyczy wpis, jeśli nie wszystkich z tego serwera. */
  where?: string;
}

export const PERSONAL_COLUMNS: readonly PersonalColumn[] = [
  { table: 'tickets', column: 'opener_id', label: 'Tickety', shown: 'rows', erasable: true, expires: 'po terminie dla ticketów, licząc od usunięcia kanału' },
  { table: 'ticket_members', column: 'user_id', label: 'Dodanie do cudzych ticketów', shown: 'rows', erasable: false, expires: 'razem z ticketem' },
  { table: 'ticket_blocks', column: 'user_id', label: 'Blokada ticketów', shown: 'rows', erasable: false, expires: 'gdy blokada się skończy' },
  { table: 'cases', column: 'target_id', label: 'Sprawy moderacyjne', shown: 'rows', erasable: false, expires: 'po terminie dla spraw, a w przypadku bana licząc od jego końca' },
  { table: 'verifications', column: 'user_id', label: 'Potwierdzone konto szkolne', shown: 'rows', erasable: false, expires: 'po roku, po wyjściu z serwera albo od razu, gdy cofniesz weryfikację przez /weryfikacja' },
  // Dwa wpisy na jedną kolumnę: transkrypt znika na życzenie, a wpis o karze dopiero razem z karą.
  { table: 'posted_messages', column: 'subject_user_id', label: 'Transkrypty i wpisy w dzienniku zdarzeń', shown: 'rows', erasable: true, expires: 'w dniu podanym przy wiadomości', where: "kind <> 'case'" },
  { table: 'posted_messages', column: 'subject_user_id', label: 'Wpisy o sprawach moderacyjnych', shown: 'rows', erasable: false, expires: 'w dniu podanym przy wiadomości, najpóźniej razem ze sprawą', where: "kind = 'case'" },

  { table: 'tickets', column: 'claimed_by', label: 'Przejęte tickety', shown: 'count', erasable: false, expires: 'razem z ticketem' },
  // Własny ticket zamknięty przez autora jest już w całości na liście ticketów.
  { table: 'tickets', column: 'closed_by', label: 'Zamknięte cudze tickety', shown: 'count', erasable: false, expires: 'razem z ticketem', where: 'opener_id <> closed_by' },
  { table: 'ticket_members', column: 'added_by', label: 'Osoby dodane do ticketów', shown: 'count', erasable: false, expires: 'razem z ticketem' },
  { table: 'ticket_blocks', column: 'blocked_by', label: 'Nałożone blokady ticketów', shown: 'count', erasable: false, expires: 'gdy blokada się skończy' },
  { table: 'cases', column: 'moderator_id', label: 'Wystawione sprawy', shown: 'count', erasable: false, expires: 'razem ze sprawą' },
  { table: 'cases', column: 'revoked_by', label: 'Uchylone sprawy', shown: 'count', erasable: false, expires: 'razem ze sprawą' },
  { table: 'channel_locks', column: 'locked_by', label: 'Zablokowane kanały', shown: 'count', erasable: false, expires: 'gdy ktoś odblokuje kanał albo go usunie' },
];

/** Ile razy ta osoba działała jako obsługa. Pomija zera. */
export function countStaffActions(db: Db, guildId: string, userId: string): { label: string; count: number }[] {
  return PERSONAL_COLUMNS.filter((item) => item.shown === 'count')
    .map(({ table, column, label, where = '1' }) => {
      // Jedyna tabela bez guild_id: serwer zna przez ticket.
      const onGuild = table === 'ticket_members' ? 'ticket_id IN (SELECT id FROM tickets WHERE guild_id = ?)' : 'guild_id = ?';
      const count = db.prepare(`SELECT count(*) FROM ${table} WHERE ${onGuild} AND ${column} = ? AND ${where}`).pluck().get(guildId, userId) as number;
      return { label, count };
    })
    .filter(({ count }) => count > 0);
}

/**
 * Tylko taki ticket wolno usunąć z bazy. Gdy `applied_rev` nie dogoniło `rev`, kanał jeszcze istnieje
 * i bez tego wiersza nikt by go już nie posprzątał.
 */
export const TICKET_FINISHED = "(status = 'deleted' AND applied_rev = rev)";

/** Od kiedy liczymy termin sprawy. NULL znaczy, że sprawa jeszcze trwa: ban bez końca albo akcja w toku. */
export const CASE_CLOCK = "(CASE WHEN state = 'pending' THEN NULL WHEN type = 'ban' AND state <> 'failed' THEN ended_at ELSE created_at END)";
