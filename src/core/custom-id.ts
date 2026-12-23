/**
 * custom_id przycisków i formularzy. Format: `ga1:<akcja>:<arg>:<arg>`.
 *
 * Panel wysłany dziś ma działać także po aktualizacji bota, dlatego id ma numer wersji:
 * gdy zmieni się znaczenie argumentów, podbijamy wersję, a stary przycisk odpowie „odśwież panel”
 * zamiast zrobić coś innego, niż obiecuje.
 *
 * custom_id przychodzi od klienta. Traktuj argumenty jak dane z zewnątrz: zawsze sprawdzaj,
 * czy ticket albo panel należy do serwera, z którego przyszła interakcja.
 */
const VERSION = 'ga1';
const MAX_LENGTH = 100;

export function customId(action: string, ...args: (string | number)[]): string {
  const parts = [VERSION, action, ...args.map(String)];
  if (parts.some((part) => part.includes(':') || part === '')) {
    throw new Error(`Niedozwolony fragment w custom_id akcji ${action}`);
  }
  const id = parts.join(':');
  if (id.length > MAX_LENGTH) throw new Error(`custom_id akcji ${action} ma ${id.length} znaków, limit to ${MAX_LENGTH}`);
  return id;
}

export type ParsedCustomId =
  | { status: 'ok'; action: string; args: string[] }
  /** Nasz przycisk, ale z innej wersji bota. */
  | { status: 'outdated' }
  | { status: 'foreign' };

export function parseCustomId(id: string): ParsedCustomId {
  const [version, action, ...args] = id.split(':');
  if (version === VERSION && action) return { status: 'ok', action, args };
  return version && /^ga\d+$/.test(version) ? { status: 'outdated' } : { status: 'foreign' };
}
