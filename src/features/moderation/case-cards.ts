import { ButtonBuilder, ButtonStyle, type Guild } from 'discord.js';
import { customId } from '../../core/custom-id.js';
import { plural, safe, safeLine } from '../../core/text.js';
import { discordTime, formatDuration } from '../../core/time.js';
import type { AppContext } from '../../core/types.js';
import { card, row, type Card, type CardOptions, type Tone } from '../../core/ui.js';
import { General } from '../../settings/sections.js';
import { countActiveWarnings, countCases, listCases, type Case, type CaseState, type CaseType } from './cases.js';

export const CASE_NAMES: Record<CaseType, string> = {
  warn: 'ostrzeżenie',
  timeout: 'przerwa',
  untimeout: 'koniec przerwy',
  kick: 'wyrzucenie',
  ban: 'ban',
  unban: 'zdjęcie bana',
};

const TONES: Record<CaseType, Tone> = { warn: 'warning', timeout: 'warning', untimeout: 'success', kick: 'danger', ban: 'danger', unban: 'success' };

const STATES: Record<CaseState, string> = { pending: 'w toku', done: 'wykonana', failed: 'nieudana', unknown: 'bez potwierdzenia' };

const DM_STATES: Record<Case['dmState'], string> = {
  none: 'Nie wysyłano.',
  sent: 'Dostarczona.',
  blocked: 'Nie dotarła, bo ta osoba nie przyjmuje wiadomości od bota.',
  error: 'Nie wiadomo, czy dotarła.',
};

const PAGE_SIZE = 10;

export function caseTitle(item: Case): string {
  return `Sprawa #${item.number}: ${CASE_NAMES[item.type]}`;
}

export function dmField(item: Case): { name: string; value: string } {
  return { name: 'Wiadomość prywatna', value: DM_STATES[item.dmState] };
}

export function warningsText(ctx: AppContext, guildId: string, userId: string): string {
  return plural(countActiveWarnings(ctx.db, guildId, userId), 'aktywne ostrzeżenie', 'aktywne ostrzeżenia', 'aktywnych ostrzeżeń');
}

/** Czas trwania mają tylko przerwy. */
export function durationFields({ durationMs, createdAt }: Case): { name: string; value: string }[] {
  return durationMs === null ? [] : [{ name: 'Czas trwania', value: `${formatDuration(durationMs)}, do ${discordTime(createdAt + durationMs)}` }];
}

/** Pełny opis sprawy: w dzienniku moderacji i w `/sprawa pokaz`. */
export function caseCard(item: Case): Card {
  return card({
    tone: item.state === 'done' ? TONES[item.type] : 'neutral',
    title: caseTitle(item),
    ...(item.state === 'unknown' && { body: 'Bot nie wie, czy Discord wykonał tę akcję. Niech ktoś z moderacji sprawdzi to na serwerze.' }),
    fields: [
      { name: 'Osoba', value: `<@${item.targetId}>` },
      { name: 'Moderator', value: `<@${item.moderatorId}>` },
      { name: 'Powód', value: safe(item.reason) },
      ...durationFields(item),
      { name: 'Stan', value: `${STATES[item.state]}, ${discordTime(item.createdAt)}` },
      dmField(item),
      ...(item.endedAt ? [{ name: 'Ban zdjęty', value: discordTime(item.endedAt) }] : []),
      ...(item.revokedAt ? [{ name: 'Uchylone', value: `${discordTime(item.revokedAt)} przez <@${item.revokedBy ?? ''}>\n${safe(item.revokeReason ?? '')}` }] : []),
    ],
  });
}

const NOTICES: Partial<Record<CaseType, (server: string) => Pick<CardOptions, 'title' | 'body'>>> = {
  warn: (server) => ({ title: 'Ostrzeżenie', body: `Dostajesz ostrzeżenie na serwerze **${server}**.` }),
  timeout: (server) => ({ title: 'Przerwa', body: `Jesteś na przerwie na serwerze **${server}**. Do jej końca nie możesz tam pisać ani rozmawiać.` }),
  kick: (server) => ({ title: 'Wyrzucenie z serwera', body: `Moderacja usuwa Cię z serwera **${server}**. Możesz wrócić, jeśli dostaniesz nowe zaproszenie.` }),
  ban: (server) => ({ title: 'Ban', body: `Masz bana na serwerze **${server}**, więc nie możesz na niego wrócić.` }),
};

/**
 * Wiadomość do ukaranej osoby. Nie ma w niej moderatora: to uczeń z tej samej szkoły
 * i nikt nie powinien mieć do niego pretensji na korytarzu.
 */
export function noticeCard(ctx: AppContext, guild: Guild, item: Case): Card {
  const contact = ctx.settings.get(guild.id, General).contact;
  return card({
    tone: TONES[item.type],
    ...NOTICES[item.type]?.(safeLine(guild.name)),
    fields: [
      { name: 'Powód', value: safe(item.reason) },
      ...durationFields(item),
      { name: 'Nie zgadzasz się?', value: `Powołaj się na numer sprawy #${item.number}. Kontakt: ${contact ? safeLine(contact) : 'administracja serwera'}.` },
    ],
  });
}

/** Sprostowanie, gdy wiadomość o karze już dotarła, a Discord odmówił jej wykonania. */
export function correctionCard(guild: Guild, item: Case): Card {
  return card({
    tone: 'neutral',
    title: 'Sprostowanie',
    body: `Poprzednia wiadomość z serwera **${safeLine(guild.name)}** (sprawa #${item.number}) jest nieaktualna. Kara nie doszła do skutku i nic się nie zmieniło.`,
  });
}

function historyLine(item: Case): string {
  const notes = [item.revokedAt && 'uchylone', item.endedAt && 'zakończony', item.state !== 'done' && STATES[item.state]].filter(Boolean).join(', ');
  return `**#${item.number}** ${CASE_NAMES[item.type]}${notes && ` (${notes})`}, ${discordTime(item.createdAt, 'd')}\n${safeLine(item.reason, 120)}`;
}

/** Strona historii. Numer strony przychodzi z przycisku, więc może być dowolny: przycinamy go do zakresu. */
export function historyCard(ctx: AppContext, guildId: string, userId: string, wantedPage: number): Card {
  const total = countCases(ctx.db, guildId, userId);
  if (total === 0) return card({ tone: 'neutral', title: 'Historia spraw', body: `<@${userId}> nie ma żadnych spraw.` });
  const pages = Math.ceil(total / PAGE_SIZE);
  const page = Math.min(Math.max(1, Math.trunc(wantedPage) || 1), pages);
  const go = (to: number, label: string) => new ButtonBuilder().setCustomId(customId('case.history', userId, to)).setLabel(label).setStyle(ButtonStyle.Secondary);
  const buttons = [...(page > 1 ? [go(page - 1, 'Nowsze')] : []), ...(page < pages ? [go(page + 1, 'Starsze')] : [])];
  return card({
    title: 'Historia spraw',
    body: [`<@${userId}> ma ${warningsText(ctx, guildId, userId)}.`, ...listCases(ctx.db, guildId, userId, PAGE_SIZE, (page - 1) * PAGE_SIZE).map(historyLine)].join('\n\n'),
    footer: `Strona ${page} z ${pages}, razem ${plural(total, 'sprawa', 'sprawy', 'spraw')}`,
    ...(buttons.length && { rows: [row(...buttons)] }),
  });
}
