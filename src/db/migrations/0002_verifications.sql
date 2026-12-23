-- Kto potwierdził konto szkolne przez GorkaAPI. Bez nazwiska, klasy i maila: bot ich nie pobiera.
CREATE TABLE verifications (
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  -- Skrót ID z GorkaAPI. Pilnuje, żeby jedno konto szkolne nie potwierdziło kilku osób.
  account_hash TEXT NOT NULL,
  verified_at INTEGER NOT NULL,
  PRIMARY KEY (guild_id, user_id),
  UNIQUE (guild_id, account_hash)
) STRICT;
