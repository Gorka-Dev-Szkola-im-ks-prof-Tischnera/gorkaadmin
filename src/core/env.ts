import { z } from 'zod';

const snowflake = z.string().regex(/^\d{17,20}$/, 'to nie wygląda na ID z Discorda (17-20 cyfr)');

/** Puste `KLUCZ=` w pliku .env znaczy to samo, co brak zmiennej. */
const blankToUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const optional = <T extends z.ZodType>(schema: T) => z.preprocess(blankToUndefined, schema.optional());

const EnvSchema = z.object({
  DISCORD_TOKEN: z.preprocess(blankToUndefined, z.string('brakuje tokenu bota').trim().min(20, 'token jest za krótki')),
  DISCORD_GUILD_IDS: z.preprocess(
    blankToUndefined,
    z
      .string('podaj ID co najmniej jednego serwera')
      .transform((value) => [...new Set(value.split(',').map((id) => id.trim()).filter(Boolean))])
      .pipe(z.array(snowflake).min(1, 'podaj ID co najmniej jednego serwera')),
  ),
  DATABASE_PATH: optional(z.string()).transform((value) => value ?? './data/gorkaadmin.db'),
  LOG_LEVEL: optional(z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])).transform(
    (value) => value ?? 'info',
  ),
  DISCORD_API_URL: optional(z.url()),
});

export type Env = z.infer<typeof EnvSchema>;

/** Zła konfiguracja. Komunikat jest dla człowieka i nie potrzebuje śladu stosu. */
export class ConfigError extends Error {}

/** Czyta i sprawdza zmienne środowiskowe. Rzuca jednym czytelnym błędem ze wszystkimi problemami naraz. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = EnvSchema.safeParse(source);
  if (result.success) return result.data;
  // Wypisujemy nazwę zmiennej i powód, nigdy jej wartość: to może być token.
  const problems = result.error.issues.map((issue) => `  - ${String(issue.path[0])}: ${issue.message}`);
  throw new ConfigError(`Zła konfiguracja. Sprawdź plik .env:\n${[...new Set(problems)].join('\n')}`);
}
