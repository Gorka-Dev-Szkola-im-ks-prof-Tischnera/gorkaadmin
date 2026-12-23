/** Znaki sterujące, zmiana kierunku pisma i znaki o zerowej szerokości. Służą do podszywania się. */
// eslint-disable-next-line no-control-regex
const INVISIBLE = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

/** Skraca tekst do `max` znaków, z wielokropkiem. Nie rozcina emoji na pół. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 0) return '';
  let cut = text.slice(0, max - 1);
  // Ostatni znak mógł być pierwszą połową pary zastępczej (emoji).
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return `${cut}…`;
}

/** Porządkuje tekst od użytkownika przed zapisem: bez znaków niewidocznych, bez nadmiaru pustych linii. */
export function clean(text: string, max = 1_000): string {
  const tidy = text.normalize('NFC').replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(INVISIBLE, '').replace(/\n{3,}/g, '\n\n').trim();
  return truncate(tidy, max);
}

/**
 * Tekst od użytkownika do wstawienia w wiadomość bota. Wszystko, co Discord mógłby zinterpretować
 * (formatowanie, linki pod tekstem, wzmianki, nagłówki), pokazuje się dosłownie.
 *
 * Nie używamy `escapeMarkdown` z discord.js: domyślnie przepuszcza `[tekst](adres)`,
 * a z opcją `maskedLink` da się ją obejść ukośnikiem na początku.
 */
export function safe(text: string, max = 1_000): string {
  return clean(text, max)
    .replace(/[\\`*_~|<>[\]()#@:]/g, '\\$&')
    .replace(/^[-+]/gm, '\\$&')
    .replace(/^(\d+)\./gm, '$1\\.');
}

/** Jak `safe`, ale w jednej linii: do tytułów, nazw i list. */
export function safeLine(text: string, max = 200): string {
  return safe(clean(text, max).replace(/\s+/g, ' '), max);
}

/** Odmiana przez liczby: plural(5, 'ticket', 'tickety', 'ticketów') -> „5 ticketów”. */
export function plural(count: number, one: string, few: string, many: string): string {
  const tens = Math.abs(count) % 100;
  const ones = tens % 10;
  if (Math.abs(count) === 1) return `${count} ${one}`;
  if (ones >= 2 && ones <= 4 && (tens < 12 || tens > 14)) return `${count} ${few}`;
  return `${count} ${many}`;
}

const POLISH: Record<string, string> = { ą: 'a', ć: 'c', ę: 'e', ł: 'l', ń: 'n', ó: 'o', ś: 's', ź: 'z', ż: 'z' };

/** „Pomoc techniczna” -> „pomoc-techniczna”. Do nazw kanałów i kluczy. */
export function slugify(text: string, max = 32): string {
  return text
    .toLowerCase()
    .replace(/[ąćęłńóśźż]/g, (letter) => POLISH[letter] ?? letter)
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, max)
    .replace(/^-+|-+$/g, '');
}
