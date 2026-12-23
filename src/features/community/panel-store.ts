import type { Db } from '../../db/open.js';

/** Tyle opcji mieści lista wyboru na Discordzie. */
export const MAX_ITEMS = 25;

export interface Panel {
  id: number;
  name: string;
  description: string | null;
  /** 1: można mieć tylko jedną rolę z panelu. */
  single: 0 | 1;
  channelId: string | null;
  messageId: string | null;
}

export interface PanelItem {
  roleId: string;
  label: string;
  emoji: string | null;
}

const SELECT = 'SELECT id, name, description, single, channel_id AS channelId, message_id AS messageId FROM role_panels';

export function listPanels(db: Db, guildId: string): Panel[] {
  return db.prepare(`${SELECT} WHERE guild_id = ? ORDER BY name`).all(guildId) as Panel[];
}

export function getPanel(db: Db, guildId: string, id: number): Panel | undefined {
  return db.prepare(`${SELECT} WHERE guild_id = ? AND id = ?`).get(guildId, id) as Panel | undefined;
}

export function findPanel(db: Db, guildId: string, name: string): Panel | undefined {
  return db.prepare(`${SELECT} WHERE guild_id = ? AND name = ?`).get(guildId, name) as Panel | undefined;
}

export function createPanel(db: Db, guildId: string, panel: Pick<Panel, 'name' | 'description' | 'single'>): void {
  db.prepare('INSERT INTO role_panels (guild_id, name, description, single) VALUES (?, ?, ?, ?)').run(guildId, panel.name, panel.description, panel.single);
}

export function deletePanel(db: Db, guildId: string, id: number): void {
  db.prepare('DELETE FROM role_panels WHERE guild_id = ? AND id = ?').run(guildId, id);
}

/** Zapamiętuje, gdzie wisi panel. null, gdy wiadomości już nie ma. */
export function setPanelMessage(db: Db, guildId: string, id: number, message: { channelId: string; messageId: string } | null): void {
  db.prepare('UPDATE role_panels SET channel_id = ?, message_id = ? WHERE guild_id = ? AND id = ?').run(message?.channelId ?? null, message?.messageId ?? null, guildId, id);
}

export function listItems(db: Db, guildId: string, panelId: number): PanelItem[] {
  return db
    .prepare(
      `SELECT role_id AS roleId, label, emoji FROM role_panel_items JOIN role_panels ON role_panels.id = panel_id
       WHERE guild_id = ? AND panel_id = ? ORDER BY position`,
    )
    .all(guildId, panelId) as PanelItem[];
}

export function addItem(db: Db, panelId: number, item: PanelItem): void {
  db.prepare(
    `INSERT INTO role_panel_items (panel_id, role_id, label, emoji, position)
     VALUES (@panelId, @roleId, @label, @emoji, (SELECT COALESCE(MAX(position), 0) + 1 FROM role_panel_items WHERE panel_id = @panelId))`,
  ).run({ panelId, ...item });
}

/** Zdejmuje rolę z jednego panelu albo ze wszystkich na serwerze. Zwraca ID zmienionych paneli. */
export function removeRole(db: Db, guildId: string, roleId: string, panelId: number | null = null): number[] {
  return db
    .prepare(
      `DELETE FROM role_panel_items
       WHERE role_id = @roleId AND panel_id IN (SELECT id FROM role_panels WHERE guild_id = @guildId AND (@panelId IS NULL OR id = @panelId))
       RETURNING panel_id`,
    )
    .pluck()
    .all({ guildId, roleId, panelId }) as number[];
}

export function panelRoleIds(db: Db, guildId: string): string[] {
  return db.prepare('SELECT DISTINCT role_id FROM role_panel_items JOIN role_panels ON role_panels.id = panel_id WHERE guild_id = ?').pluck().all(guildId) as string[];
}
