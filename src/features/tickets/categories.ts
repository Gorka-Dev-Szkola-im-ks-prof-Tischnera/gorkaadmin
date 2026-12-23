import type { Db } from '../../db/open.js';

/** Pytanie w formularzu ticketu. Discord pozwala na 45 znaków etykiety. */
export interface Question {
  label: string;
  required: boolean;
}

/** Formularz ma 5 miejsc, a jedno zajmuje informacja, kto zobaczy ticket. */
export const MAX_QUESTIONS = 4;
/** Tyle opcji mieści lista na panelu. */
export const MAX_CATEGORIES = 25;

export interface Category {
  id: number;
  guildId: string;
  key: string;
  label: string;
  description: string | null;
  emoji: string | null;
  /** null znaczy: rola obsługi ticketów z ustawień. */
  roleId: string | null;
  confidential: boolean;
  questions: Question[];
  position: number;
  archivedAt: number | null;
}

export type NewCategory = Pick<Category, 'guildId' | 'key' | 'label' | 'description' | 'emoji' | 'roleId' | 'confidential' | 'questions'>;

interface Row {
  id: number;
  guild_id: string;
  key: string;
  label: string;
  description: string | null;
  emoji: string | null;
  role_id: string | null;
  confidential: number;
  questions: string;
  position: number;
  archived_at: number | null;
}

const toCategory = (row: Row): Category => ({
  id: row.id,
  guildId: row.guild_id,
  key: row.key,
  label: row.label,
  description: row.description,
  emoji: row.emoji,
  roleId: row.role_id,
  confidential: row.confidential === 1,
  questions: JSON.parse(row.questions) as Question[],
  position: row.position,
  archivedAt: row.archived_at,
});

/** Kategorie widoczne na panelu, w kolejności. */
export function listCategories(db: Db, guildId: string): Category[] {
  const rows = db.prepare('SELECT * FROM ticket_categories WHERE guild_id = ? AND archived_at IS NULL ORDER BY position, id').all(guildId) as Row[];
  return rows.map(toCategory);
}

/** Zwraca też kategorie zarchiwizowane: stare tickety dalej ich potrzebują. */
export function getCategory(db: Db, guildId: string, id: number): Category | undefined {
  const row = db.prepare('SELECT * FROM ticket_categories WHERE guild_id = ? AND id = ?').get(guildId, id) as Row | undefined;
  return row && toCategory(row);
}

export function findCategory(db: Db, guildId: string, key: string): Category | undefined {
  return listCategories(db, guildId).find((category) => category.key === key);
}

export function createCategory(db: Db, input: NewCategory): Category {
  const row = db
    .prepare(
      `INSERT INTO ticket_categories (guild_id, key, label, description, emoji, role_id, confidential, questions, position)
       VALUES (@guildId, @key, @label, @description, @emoji, @roleId, @confidential, @questions,
         (SELECT COALESCE(MAX(position), 0) + 1 FROM ticket_categories WHERE guild_id = @guildId))
       RETURNING *`,
    )
    .get({ ...input, confidential: input.confidential ? 1 : 0, questions: JSON.stringify(input.questions) }) as Row;
  return toCategory(row);
}

export type CategoryPatch = Partial<Pick<Category, 'key' | 'label' | 'description' | 'emoji' | 'roleId' | 'questions'>>;

/** Po zmianie roli obsługi: stara rola ma stracić dostęp do istniejących ticketów, a nowa go dostać. Zrobi to zadanie `tickets.sync`. */
function resyncTickets(db: Db, guildId: string, categoryId: number): void {
  db.prepare("UPDATE tickets SET rev = rev + 1, attempts = 0, next_attempt_at = 0 WHERE guild_id = ? AND category_id = ? AND status <> 'deleted'").run(guildId, categoryId);
}

/** Zmieniła się ogólna rola obsługi. Kategorie z własną rolą jej nie używają, także te zarchiwizowane. */
export function resyncDefaultRoleTickets(db: Db, guildId: string): void {
  const ids = db.prepare('SELECT id FROM ticket_categories WHERE guild_id = ? AND role_id IS NULL').pluck().all(guildId) as number[];
  for (const id of ids) resyncTickets(db, guildId, id);
}

export function updateCategory(db: Db, guildId: string, id: number, patch: CategoryPatch): void {
  const current = getCategory(db, guildId, id);
  if (!current) return;
  const next = { ...current, ...patch };
  db.transaction(() => {
    db.prepare('UPDATE ticket_categories SET key = ?, label = ?, description = ?, emoji = ?, role_id = ?, questions = ? WHERE guild_id = ? AND id = ?').run(
      next.key, next.label, next.description, next.emoji, next.roleId, JSON.stringify(next.questions), guildId, id,
    );
    if (next.roleId !== current.roleId) {
      resyncTickets(db, guildId, id);
    }
  })();
}

/** Chowa kategorię z panelu. Wiersz zostaje, bo wskazują na niego stare tickety. */
export function archiveCategory(db: Db, guildId: string, id: number): void {
  db.prepare('UPDATE ticket_categories SET archived_at = ? WHERE guild_id = ? AND id = ?').run(Date.now(), guildId, id);
}
