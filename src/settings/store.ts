import type { z } from 'zod';
import type { Db } from '../db/open.js';

/**
 * Ustawienia serwera podzielone na sekcje. Każda ma schemat zod z wartościami domyślnymi,
 * więc dodanie pola nie wymaga migracji.
 */
export interface SettingsSection<T extends object> {
  key: string;
  schema: z.ZodType<T>;
}

export class SettingsStore {
  constructor(private readonly db: Db) {}

  get<T extends object>(guildId: string, section: SettingsSection<T>): T {
    const raw = this.db
      .prepare('SELECT value FROM guild_settings WHERE guild_id = ? AND section = ?')
      .pluck()
      .get(guildId, section.key) as string | undefined;
    return section.schema.parse(raw === undefined ? {} : JSON.parse(raw));
  }

  /** Zmienia tylko podane pola. Zwraca całą sekcję po zmianie. */
  update<T extends object>(guildId: string, section: SettingsSection<T>, patch: Partial<T>): T {
    return this.db.transaction(() => {
      const next = section.schema.parse({ ...this.get(guildId, section), ...patch });
      this.db
        .prepare(
          `INSERT INTO guild_settings (guild_id, section, value, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (guild_id, section) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .run(guildId, section.key, JSON.stringify(next), Date.now());
      return next;
    })();
  }
}
