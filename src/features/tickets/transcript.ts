import { ComponentType, cleanContent, type Guild, type Message, type TextChannel } from 'discord.js';
import { explainDiscordError } from '../../core/errors.js';
import { explainJournal, writeJournal } from '../../core/journal.js';
import { clean, safeLine } from '../../core/text.js';
import type { AppContext } from '../../core/types.js';
import { card } from '../../core/ui.js';
import type { Category } from './categories.js';
import type { Ticket } from './store.js';
import { channelName, ticketTitle } from './view.js';

const MAX_MESSAGES = 5_000;
/** Szwedzki zapis daty to dokładnie RRRR-MM-DD GG:MM. */
const WARSAW = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw', dateStyle: 'short', timeStyle: 'short' });

/**
 * Zapisuje rozmowę w dzienniku transkryptów. Oddaje null, gdy się udało, albo powód dla obsługi.
 * Kanał ticketu wolno usunąć dopiero po null.
 */
export async function postTranscript(ctx: AppContext, guild: Guild, channel: TextChannel, category: Category, ticket: Ticket, deletedBy: string | null): Promise<string | null> {
  try {
    const messages = await newestMessages(channel);
    const people = messages.filter((message) => !message.author.bot && !message.system);
    if (people.length > 0 && people.every(isBlank)) {
      return 'Bot widzi puste wiadomości, więc zapis byłby bezużyteczny. Opiekun bota musi włączyć „Message Content Intent” w Discord Developer Portal.';
    }
    // Karta z przyciskami powtarza to, co jest w nagłówku.
    const kept = messages.slice(0, MAX_MESSAGES).reverse().filter((message) => !message.system && message.id !== ticket.controlMessageId);
    const header = [
      ticketTitle(ticket),
      `Kategoria: ${oneLine(category.label)}`,
      `Otwarty: ${WARSAW.format(ticket.createdAt)}`,
      `Zamknięty: ${WARSAW.format(ticket.closedAt ?? Date.now())}`,
      `Usunięcie: ${deletedBy ? nameOf(guild, deletedBy) : 'automatyczne, po upływie czasu'}`,
      'Godziny według czasu w Polsce. Linia zaczynająca się od „    | ” to dalszy ciąg wiadomości nad nią.',
      ...(messages.length > MAX_MESSAGES ? [`Uwaga: ticket miał więcej wiadomości. Tu jest ${MAX_MESSAGES} najnowszych.`] : []),
    ];
    const text = [...header, '', ...kept.map(entry), ''].join('\n');
    const result = await writeJournal(
      ctx,
      guild,
      'transcript',
      card({
        tone: 'neutral',
        title: `Zapis rozmowy: ${ticketTitle(ticket)}`,
        body: `**Kategoria:** ${safeLine(category.label)}\n**Autor:** <@${ticket.openerId}>\n**Wiadomości:** ${kept.length}`,
        files: [{ name: `${channelName(ticket)}.txt`, data: Buffer.from(text, 'utf8') }],
      }),
      { userId: ticket.openerId, number: ticket.number },
    );
    return result.ok ? null : explainJournal(result);
  } catch (err) {
    ctx.log.error({ err, guildId: guild.id, ticketId: ticket.id }, 'Nie udało się zapisać transkryptu');
    return explainDiscordError(err) ?? 'Discord nie przyjął pliku z zapisem rozmowy. Spróbuj ponownie za kilka minut.';
  }
}

/** Od najnowszej. Czyta o jedną stronę za daleko, żeby było wiadomo, czy coś się nie zmieściło. */
async function newestMessages(channel: TextChannel): Promise<Message<true>[]> {
  const found: Message<true>[] = [];
  while (found.length <= MAX_MESSAGES) {
    const before = found.at(-1)?.id;
    const page = await channel.messages.fetch({ limit: 100, cache: false, ...(before && { before }) });
    found.push(...page.values());
    if (page.size < 100) break;
  }
  return found;
}

/** Tak wygląda każda cudza wiadomość, gdy bot nie ma dostępu do treści. */
const isBlank = (message: Message<true>) =>
  !message.content && !message.attachments.size && !message.stickers.size && !message.messageSnapshots.size && !message.poll;

const oneLine = (text: string) => clean(text).replace(/\s+/g, ' ');

/** Sam pseudonim da się podrobić, a nazwa konta jest jedna na całym Discordzie. Dwukropek udawałby początek treści. */
function nameOf(guild: Guild, userId: string, author = guild.client.users.cache.get(userId)): string {
  const name = guild.members.cache.get(userId)?.displayName ?? author?.displayName ?? userId;
  return `${oneLine(name.replaceAll(':', ' '))}${author ? ` (${author.username})` : ''}`;
}

/**
 * Jeden wpis. Dalsze linie wiadomości mają wcięcie z kreską, żeby nikt nie dopisał linijki,
 * która wygląda jak wypowiedź kogoś innego.
 */
function entry(message: Message<true>): string {
  const text = [
    clean(cleanContent(message.content, message.channel), Infinity),
    ...(message.author.id === message.client.user.id ? [cardText(message)] : []),
    ...message.attachments.map(() => '[załącznik: nie zapisujemy plików]'),
  ].filter(Boolean).join('\n');
  const [first, ...rest] = (text || '[wiadomość bez tekstu]').split(/[\n\u2028\u2029]/);
  const head = `[${WARSAW.format(message.createdAt)}] ${nameOf(message.guild, message.author.id, message.author)}: ${first}`;
  return [head, ...rest.map((line) => `    | ${line}`)].join('\n');
}

/** Tekst karty bota bez przycisków i bez formatowania Discorda. */
function cardText(message: Message<true>): string {
  const texts = message.components
    .flatMap((component) => (component.type === ComponentType.Container ? component.components : []))
    .flatMap((component) => (component.type === ComponentType.TextDisplay ? [component.content] : []));
  return cleanContent(texts.join('\n'), message.channel)
    .replace(/<t:(\d+):\w>/g, (_match, seconds: string) => WARSAW.format(Number(seconds) * 1_000))
    .replace(/^(#{1,3}|-#) /gm, '')
    .replace(/(?<!\\)\*\*/g, '')
    .replace(/\\([^\w\s])/g, '$1')
    .replace(/\n{2,}/g, '\n');
}
