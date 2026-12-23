/**
 * Pakuje zbudowanego bota dla IceHost (panel uruchamia `npm install`, a potem `node index.js`).
 * Najpierw `npm run build`. Wynik: out/gorkaadmin.tar.gz, bez pliku .env.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';

const target = 'out/icehost';
rmSync('out', { recursive: true, force: true });
mkdirSync(target, { recursive: true });
for (const item of ['dist', 'package.json', 'package-lock.json', 'LICENSE']) cpSync(item, `${target}/${item}`, { recursive: true });
// Na serwerze nie potrzebujemy narzędzi do testów i budowania.
writeFileSync(`${target}/.npmrc`, 'omit=dev\nfund=false\naudit=false\nupdate-notifier=false\n');
writeFileSync(`${target}/index.js`, "// Panel IceHost uruchamia ten plik.\nprocess.chdir(import.meta.dirname);\nprocess.loadEnvFile('.env');\nawait import('./dist/index.js');\n");
execFileSync('tar', ['-czf', '../gorkaadmin.tar.gz', '.'], { cwd: target, stdio: 'inherit' });
