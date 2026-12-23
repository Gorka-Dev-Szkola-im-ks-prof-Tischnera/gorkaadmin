import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';

export type Db = Database.Database;

const MIGRATIONS_DIR = join(import.meta.dirname, 'migrations');

/** Otwiera bazę i doprowadza ją do najnowszej wersji schematu. `:memory:` w testach. */
export function openDatabase(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  // WAL: odczyt nie blokuje zapisu, a po nagłym ubiciu procesu baza zostaje spójna.
  db.pragma('journal_mode = WAL');
  // FULL: nie zgubimy zapisu o kanale, który już powstał na Discordzie. Zapisów jest mało, więc nie boli.
  db.pragma('synchronous = FULL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  // Usunięte dane uczniów nadpisujemy zerami, zamiast zostawiać je w wolnych stronach pliku.
  db.pragma('secure_delete = ON');
  migrate(db);
  return db;
}

/**
 * Uruchamia brakujące pliki z `migrations/` po kolei, każdy w osobnej transakcji.
 * Plik, który trafił na `main`, jest zamrożony: poprawki dopisuje się w kolejnym.
 */
export function migrate(db: Db, dir = MIGRATIONS_DIR): string[] {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL) STRICT');
  const applied = new Set(db.prepare('SELECT name FROM schema_migrations').pluck().all() as string[]);
  const pending = readdirSync(dir)
    .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/.test(name) && !applied.has(name))
    .sort();
  for (const name of pending) {
    db.transaction(() => {
      db.exec(readFileSync(join(dir, name), 'utf8'));
      db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(name, Date.now());
    })();
  }
  return pending;
}
