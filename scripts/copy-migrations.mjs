// tsc kopiuje tylko .ts, a migracje to zwykłe pliki .sql czytane w czasie działania.
import { cpSync } from 'node:fs';

cpSync('src/db/migrations', 'dist/db/migrations', { recursive: true });
