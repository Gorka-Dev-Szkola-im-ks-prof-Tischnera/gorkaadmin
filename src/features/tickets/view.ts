import { ButtonBuilder, ButtonStyle, LabelBuilder, ModalBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle, type Guild } from 'discord.js';
import { customId } from '../../core/custom-id.js';
import { safe, safeLine } from '../../core/text.js';
import { DAY, HOUR, discordTime, formatDuration } from '../../core/time.js';
import type { AppContext } from '../../core/types.js';
import { card, row, type Card, type CardOptions } from '../../core/ui.js';
import { General, Retention, Tickets } from '../../settings/sections.js';
import { hasOwnReaders, staffRoleFor } from './access.js';
import { MAX_QUESTIONS, type Category, type Question } from './categories.js';
import type { Answer, Ticket } from './store.js';

const MAX_ANSWER = 1_000;
const DEFAULT_QUESTION: Question = { label: 'O co chodzi?', required: true };

const number = (ticket: Ticket) => String(ticket.number).padStart(4, '0');
export const ticketTitle = (ticket: Ticket) => `Ticket ${number(ticket)}`;
/** Bez pseudonimu i kategorii: nazwa kanału trafia do dziennika zdarzeń Discorda i do innych botów. */
export const channelName = (ticket: Ticket) => `ticket-${number(ticket)}`;

function recordingNote(ctx: AppContext, category: Category): string {
  if (category.confidential) return 'To poufna kategoria, więc po usunięciu ticketu nie zostaje żaden zapis rozmowy.';
  const { ticketDays } = ctx.settings.get(category.guildId, Retention);
  return `Po usunięciu ticketu tekst rozmowy (bez plików) trafia do zamkniętego kanału${hasOwnReaders(ctx, category) ? ', który czyta też zwykła obsługa ticketów' : ' obsługi'}. Czas przechowywania: ${formatDuration(ticketDays * DAY)}.`;
}

export const questionsOf = (category: Category) => (category.questions.length ? category.questions.slice(0, MAX_QUESTIONS) : [DEFAULT_QUESTION]);

export function ticketForm(ctx: AppContext, guild: Guild, category: Category): ModalBuilder {
  const roleName = guild.roles.cache.get(staffRoleFor(ctx, category) ?? '')?.name ?? '';
  const { contact } = ctx.settings.get(guild.id, General);
  const intro = [
    `**Kto zobaczy ticket:** Ty, rola „${safeLine(roleName)}”, administratorzy serwera i osoby, które doda obsługa.`,
    recordingNote(ctx, category),
    contact && `**Wolisz porozmawiać na żywo?** ${safeLine(contact)}`,
    'Nie podawaj haseł ani danych o zdrowiu. Gdy ktoś jest w niebezpieczeństwie, dzwoń pod 112. Bezpłatny telefon zaufania dla młodzieży: 116 111.',
  ];
  return new ModalBuilder()
    .setCustomId(customId('ticket.form', category.id))
    .setTitle(category.label)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(intro.filter(Boolean).join('\n\n')))
    .addLabelComponents(
      ...questionsOf(category).map(({ label, required }, index) =>
        new LabelBuilder()
          .setLabel(label)
          .setTextInputComponent(new TextInputBuilder().setCustomId(String(index)).setStyle(TextInputStyle.Paragraph).setMaxLength(MAX_ANSWER).setRequired(required)),
      ),
    );
}

export const closeForm = (ticket: Ticket) =>
  new ModalBuilder()
    .setCustomId(customId('ticket.close', ticket.id))
    .setTitle(`Zamknięcie: ${ticketTitle(ticket)}`)
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Powód (możesz zostawić pusty)')
        .setDescription('Zobaczy go autor ticketu i wszyscy w tym kanale.')
        .setTextInputComponent(new TextInputBuilder().setCustomId('reason').setStyle(TextInputStyle.Paragraph).setMaxLength(300).setRequired(false)),
    );

const button = (action: string, ticket: Ticket, label: string, style: ButtonStyle.Primary | ButtonStyle.Secondary | ButtonStyle.Danger) =>
  new ButtonBuilder().setCustomId(customId(action, ticket.id)).setLabel(label).setStyle(style);

export const deleteButton = (ticket: Ticket) => button('ticket.delete', ticket, 'Usuń', ButtonStyle.Danger);
export const confirmDeleteButton = (ticket: Ticket) => button('ticket.delete-confirm', ticket, 'Usuń na zawsze', ButtonStyle.Danger);
export const forceDeleteButton = (ticket: Ticket) => button('ticket.delete-force', ticket, 'Usuń bez zapisu', ButtonStyle.Danger);

/** Kto i dlaczego zamknął ticket, np. „Ticket zamknięty przez @Ola.” i powód pod spodem. */
export function closedText(ticket: Ticket): string {
  const who = ticket.closedBy ? `Ticket zamknięty przez <@${ticket.closedBy}>.` : 'Ticket zamknięty automatycznie, bo długo nie było odpowiedzi autora.';
  return ticket.closeReason ? `${who}\n**Powód:** ${safe(ticket.closeReason)}` : who;
}

export const deletionTime = (ctx: AppContext, ticket: Ticket) => (ticket.closedAt ?? Date.now()) + ctx.settings.get(ticket.guildId, Tickets).deleteAfterHours * HOUR;

function stateOf(ctx: AppContext, ticket: Ticket, staff: string): Pick<CardOptions, 'tone' | 'body' | 'rows'> {
  const closeButton = button('ticket.close', ticket, 'Zamknij', ButtonStyle.Secondary);
  if (ticket.status === 'closed') {
    return {
      tone: 'neutral',
      body: `${closedText(ticket)}\nMożesz jeszcze czytać rozmowę. Kanał zniknie ${discordTime(deletionTime(ctx, ticket), 'R')}.`,
      rows: [row(button('ticket.reopen', ticket, 'Otwórz ponownie', ButtonStyle.Secondary), deleteButton(ticket))],
    };
  }
  if (ticket.claimedBy) {
    return {
      tone: 'success',
      body: `<@${ticket.openerId}>, Twój ticket prowadzi <@${ticket.claimedBy}>.`,
      rows: [row(button('ticket.release', ticket, 'Oddaj', ButtonStyle.Secondary), closeButton)],
    };
  }
  return {
    tone: 'brand',
    body: `Cześć <@${ticket.openerId}>! Tutaj porozmawiasz z obsługą. Odpowie Ci ${staff}.`,
    rows: [row(button('ticket.claim', ticket, 'Przejmij', ButtonStyle.Primary), closeButton)],
  };
}

/** Pierwsza wiadomość w kanale. Pokazuje stan ticketu i zmienia się razem z nim. */
export function controlCard(ctx: AppContext, category: Category, ticket: Ticket): Card {
  const roleId = staffRoleFor(ctx, category);
  const staff = roleId ? `<@&${roleId}>` : 'administracja serwera';
  return card({
    title: `${ticketTitle(ticket)}: ${safeLine(category.label)}`,
    ...stateOf(ctx, ticket, staff),
    fields: [
      { name: 'Kto widzi ten kanał', value: `<@${ticket.openerId}>, ${staff}, administratorzy serwera i osoby dodane przez obsługę` },
      { name: 'Zapis rozmowy', value: recordingNote(ctx, category) },
    ],
    footer: 'Nie wysyłaj tu haseł ani danych o zdrowiu. Gdy ktoś jest w niebezpieczeństwie, dzwoń pod 112.',
  });
}

/** Odpowiedzi z formularza. Zwykle jedna karta, ale cztery długie odpowiedzi nie mieszczą się w limicie 4000 znaków. */
export function answerCards(answers: Answer[]): Card[] {
  const pages: string[] = [];
  for (const { label, answer } of answers) {
    const text = `**${safeLine(label)}**\n${safe(answer, MAX_ANSWER)}`;
    const last = pages.at(-1);
    if (last !== undefined && last.length + text.length < 3_900) pages[pages.length - 1] = `${last}\n\n${text}`;
    else pages.push(text);
  }
  return pages.map((body) => card({ tone: 'neutral', body }));
}
