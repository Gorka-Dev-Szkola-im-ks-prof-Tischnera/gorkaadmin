export const SECOND = 1_000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const UNITS: Record<string, number> = { s: SECOND, m: MINUTE, min: MINUTE, h: HOUR, g: HOUR, godz: HOUR, d: DAY, t: 7 * DAY, tyg: 7 * DAY };

/**
 * Czyta czas wpisany przez człowieka: `10m`, `2h`, `1d 12h`, `1t`. Zwraca milisekundy albo null.
 * Sama liczba jest odrzucana, bo „10” dla jednych znaczy minuty, a dla innych dni.
 */
export function parseDuration(input: string): number | null {
  const text = input.trim().toLowerCase();
  if (!/^(\d{1,6}\s*[a-z]+\s*)+$/.test(text)) return null;
  let total = 0;
  for (const [, amount, unit] of text.matchAll(/(\d{1,6})\s*([a-z]+)/g)) {
    const size = UNITS[unit ?? ''];
    if (!size) return null;
    total += Number(amount) * size;
  }
  return total > 0 ? total : null;
}

/** 5400000 -> „1 godz. 30 min”. Skróty, żeby nie odmieniać liczebników. */
export function formatDuration(ms: number): string {
  const parts: string[] = [];
  let rest = Math.max(0, Math.round(ms / SECOND)) * SECOND;
  for (const [size, one, many] of [
    [DAY, 'dzień', 'dni'],
    [HOUR, 'godz.', 'godz.'],
    [MINUTE, 'min', 'min'],
    [SECOND, 's', 's'],
  ] as const) {
    const count = Math.floor(rest / size);
    if (count > 0) parts.push(`${count} ${count === 1 ? one : many}`);
    rest -= count * size;
  }
  return parts.slice(0, 2).join(' ') || '0 s';
}

/** Znacznik czasu Discorda. Każdy widzi go w swojej strefie. */
export function discordTime(ms: number, style: 'f' | 'F' | 'd' | 'D' | 't' | 'T' | 'R' = 'f'): string {
  return `<t:${Math.floor(ms / SECOND)}:${style}>`;
}
