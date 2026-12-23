-- Identyfikatory Discorda są tekstem: nie mieszczą się dokładnie w liczbie JavaScriptu.
-- Czas to milisekundy UTC. Tabele STRICT odrzucają zły typ, zamiast go po cichu zamienić.
--
-- W bazie nie ma nazw użytkowników ani treści wiadomości. Każda kolumna z ID osoby musi mieć
-- swoją regułę w src/features/privacy/tables.ts (pilnuje tego test).

CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE guild_settings (
  guild_id TEXT NOT NULL,
  section TEXT NOT NULL,
  value TEXT NOT NULL CHECK (json_valid(value)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (guild_id, section)
) STRICT;

-- Numery ticketów i spraw. Osobna tabela, żeby po usunięciu starych wierszy numer się nie powtórzył.
CREATE TABLE guild_counters (
  guild_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (name IN ('ticket', 'case')),
  value INTEGER NOT NULL CHECK (value >= 1),
  PRIMARY KEY (guild_id, name)
) STRICT;

-- Wiadomości bota z danymi osób: transkrypty, wpisy o karach, dziennik zdarzeń.
-- Dzięki tej tabeli bot umie je potem usunąć także z Discorda, a nie tylko z bazy.
CREATE TABLE posted_messages (
  message_id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('transcript', 'case', 'event')),
  subject_user_id TEXT,
  ref_number INTEGER,
  created_at INTEGER NOT NULL,
  delete_after INTEGER NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX posted_messages_due ON posted_messages (delete_after);
CREATE INDEX posted_messages_subject ON posted_messages (guild_id, subject_user_id);

-- Zamiar wysłania takiej wiadomości. Gdy bot padnie między wysłaniem a zapisem w posted_messages,
-- po starcie znajdzie po tym wierszu wiadomość, o której nikt nie wie, i ją usunie.
CREATE TABLE journal_intents (
  id INTEGER PRIMARY KEY,
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

-- ---- tickety ----------------------------------------------------------------

CREATE TABLE ticket_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  key TEXT NOT NULL,
  label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 45),
  description TEXT CHECK (length(description) <= 100),
  emoji TEXT,
  -- Rola obsługi. NULL znaczy rolę obsługi ticketów z ustawień.
  role_id TEXT,
  -- Poufna: widzi ją tylko role_id, nie powstaje transkrypt, dziennik nie podaje autora.
  confidential INTEGER NOT NULL DEFAULT 0 CHECK (confidential IN (0, 1)),
  questions TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(questions)),
  position INTEGER NOT NULL DEFAULT 0,
  -- Kategorii nie usuwamy, bo wskazują na nią stare tickety i przyciski.
  archived_at INTEGER,
  UNIQUE (guild_id, id),
  CHECK (confidential = 0 OR role_id IS NOT NULL)
) STRICT;
CREATE UNIQUE INDEX ticket_categories_key ON ticket_categories (guild_id, key) WHERE archived_at IS NULL;

CREATE TABLE tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  number INTEGER NOT NULL,
  category_id INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('opening', 'open', 'closed', 'deleted')),
  opener_id TEXT NOT NULL,
  -- Ta sama interakcja nigdy nie otworzy dwóch ticketów.
  open_interaction_id TEXT NOT NULL UNIQUE,
  channel_id TEXT UNIQUE,
  control_message_id TEXT,
  claimed_by TEXT,
  -- Odpowiedzi z formularza. Czekają tu tylko do wysłania pierwszej wiadomości, potem są kasowane.
  draft TEXT CHECK (draft IS NULL OR json_valid(draft)),
  -- Każda zmiana zwiększa rev. Gdy Discord jest już zgodny z bazą, applied_rev dogania rev.
  rev INTEGER NOT NULL DEFAULT 1,
  applied_rev INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  -- Kto ma teraz odpowiedzieć. Zamykamy z powodu ciszy tylko wtedy, gdy czekamy na autora.
  waiting_on TEXT NOT NULL DEFAULT 'staff' CHECK (waiting_on IN ('staff', 'opener')),
  last_human_at INTEGER NOT NULL,
  last_message_id TEXT,
  warned_at INTEGER,
  transcript TEXT NOT NULL DEFAULT 'none' CHECK (transcript IN ('none', 'posted', 'skipped')),
  created_at INTEGER NOT NULL,
  closed_at INTEGER,
  closed_by TEXT,
  close_cause TEXT CHECK (close_cause IN ('opener', 'staff', 'inactivity')),
  close_reason TEXT CHECK (length(close_reason) <= 300),
  deleted_at INTEGER,
  delete_cause TEXT CHECK (delete_cause IN ('staff', 'expired', 'channel_gone', 'open_failed')),
  UNIQUE (guild_id, number),
  FOREIGN KEY (guild_id, category_id) REFERENCES ticket_categories (guild_id, id),
  CHECK (applied_rev <= rev),
  CHECK (claimed_by IS NULL OR claimed_by <> opener_id),
  CHECK (status <> 'open' OR channel_id IS NOT NULL),
  CHECK (status <> 'closed' OR (channel_id IS NOT NULL AND closed_at IS NOT NULL AND close_cause IS NOT NULL)),
  CHECK ((status = 'deleted') = (deleted_at IS NOT NULL AND delete_cause IS NOT NULL))
) STRICT;
-- Jeden żywy ticket na osobę w kategorii. Pilnuje tego baza, więc podwójne kliknięcie nic nie zepsuje.
CREATE UNIQUE INDEX tickets_one_live ON tickets (guild_id, opener_id, category_id) WHERE status IN ('opening', 'open');
CREATE INDEX tickets_unsynced ON tickets (next_attempt_at) WHERE applied_rev < rev;
CREATE INDEX tickets_status ON tickets (status, last_human_at);

CREATE TRIGGER tickets_legal_moves BEFORE UPDATE OF status ON tickets
WHEN OLD.status <> NEW.status
  AND OLD.status || '>' || NEW.status NOT IN
    ('opening>open', 'opening>deleted', 'open>closed', 'open>deleted', 'closed>open', 'closed>deleted')
BEGIN
  SELECT RAISE(ABORT, 'niedozwolona zmiana stanu ticketu');
END;

CREATE TABLE ticket_members (
  ticket_id INTEGER NOT NULL REFERENCES tickets (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  added_by TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (ticket_id, user_id)
) STRICT;

CREATE TABLE ticket_blocks (
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  blocked_by TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(reason) <= 300),
  created_at INTEGER NOT NULL,
  -- NOT NULL celowo: nie ma blokad na zawsze.
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
  PRIMARY KEY (guild_id, user_id)
) STRICT;

-- ---- moderacja --------------------------------------------------------------

CREATE TABLE cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  number INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('warn', 'timeout', 'untimeout', 'kick', 'ban', 'unban')),
  -- pending: zapisana przed akcją. unknown: bot padł w trakcie i nie wie, czy Discord ją wykonał.
  state TEXT NOT NULL CHECK (state IN ('pending', 'done', 'failed', 'unknown')),
  target_id TEXT NOT NULL,
  moderator_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(reason) <= 400),
  duration_ms INTEGER CHECK (duration_ms > 0),
  dm_state TEXT NOT NULL DEFAULT 'none' CHECK (dm_state IN ('none', 'sent', 'blocked', 'error')),
  created_at INTEGER NOT NULL,
  -- Koniec bana. Dopóki trwa, sprawa nie podlega usunięciu po czasie.
  ended_at INTEGER,
  revoked_at INTEGER,
  revoked_by TEXT,
  revoke_reason TEXT CHECK (length(revoke_reason) <= 400),
  UNIQUE (guild_id, number),
  CHECK ((type = 'timeout') = (duration_ms IS NOT NULL)),
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
) STRICT;
CREATE INDEX cases_target ON cases (guild_id, target_id, number DESC);
-- Dwóch moderatorów nie ukarze tej samej osoby w tej samej chwili.
CREATE UNIQUE INDEX cases_one_pending ON cases (guild_id, target_id) WHERE state = 'pending';

CREATE TABLE channel_locks (
  channel_id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  locked_by TEXT NOT NULL,
  locked_at INTEGER NOT NULL,
  -- Uprawnienia sprzed blokady, żeby odblokowanie przywróciło dokładnie to, co było.
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot))
) STRICT;

-- ---- panele ról -------------------------------------------------------------

CREATE TABLE role_panels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  description TEXT CHECK (length(description) <= 300),
  single INTEGER NOT NULL DEFAULT 0 CHECK (single IN (0, 1)),
  channel_id TEXT,
  message_id TEXT,
  UNIQUE (guild_id, name)
) STRICT;

CREATE TABLE role_panel_items (
  panel_id INTEGER NOT NULL REFERENCES role_panels (id) ON DELETE CASCADE,
  role_id TEXT NOT NULL,
  label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
  emoji TEXT,
  position INTEGER NOT NULL,
  PRIMARY KEY (panel_id, role_id)
) STRICT;
