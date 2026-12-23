import { ChannelType, PermissionFlagsBits as P, type Guild, type GuildBasedChannel, type PermissionsString } from 'discord.js';
import type { z } from 'zod';
import type { JournalKind } from '../../core/journal.js';
import type { AppContext } from '../../core/types.js';
import { Bindings } from '../../settings/sections.js';

/** Co bot ma na serwerze: role, kategorie i kanały. Z tych list korzystają /konfiguracja i /ustawienia. */
export type BindingKey = keyof z.infer<typeof Bindings.schema>;

export interface RoleSpec {
  key: BindingKey;
  /** Wartość opcji `rodzaj` w `/ustawienia rola`. */
  choice: string;
  name: string;
  permissions: PermissionsString[];
  about: string;
}

export interface ChannelSpec {
  key: BindingKey;
  name: string;
  type: ChannelType.GuildText | ChannelType.GuildCategory;
  /** Zwykli członkowie nie mogą go widzieć. */
  hidden: boolean;
}

export interface LogSpec extends ChannelSpec {
  kind: JournalKind;
  /** Wartość opcji `rodzaj` w `/ustawienia kanal`. */
  choice: string;
  about: string;
  /** Rola, która czyta ten kanał. */
  reader: RoleSpec;
}

const MODERATOR: RoleSpec = {
  key: 'moderatorRoleId',
  choice: 'moderator',
  name: 'Moderator',
  permissions: ['ModerateMembers', 'KickMembers', 'ManageMessages'],
  about: 'przerwy, wyrzucanie i usuwanie wiadomości',
};
const TICKET_STAFF: RoleSpec = {
  key: 'ticketRoleId',
  choice: 'obsluga-ticketow',
  name: 'Obsługa ticketów',
  permissions: [],
  about: 'widzi tickety, bez uprawnień na serwerze',
};
const TRUSTED: RoleSpec = {
  key: 'trustedRoleId',
  choice: 'zaufana',
  name: 'Osoba zaufana',
  permissions: [],
  about: 'widzi poufne sprawy, bez uprawnień na serwerze',
};

export const ROLES = [MODERATOR, TICKET_STAFF, TRUSTED];

export const TICKET_PARENT: ChannelSpec = { key: 'ticketParentId', name: 'Tickety', type: ChannelType.GuildCategory, hidden: true };
export const PANEL_CHANNEL: ChannelSpec = { key: 'ticketPanelChannelId', name: 'pomoc', type: ChannelType.GuildText, hidden: false };

const log = { type: ChannelType.GuildText, hidden: true } as const;
export const LOGS: LogSpec[] = [
  { ...log, key: 'caseLogChannelId', kind: 'case', choice: 'sprawy', name: 'log-moderacji', about: 'ostrzeżenia i kary', reader: MODERATOR },
  { ...log, key: 'eventLogChannelId', kind: 'event', choice: 'zdarzenia', name: 'log-zdarzen', about: 'dziennik zdarzeń', reader: MODERATOR },
  { ...log, key: 'transcriptChannelId', kind: 'transcript', choice: 'transkrypty', name: 'transkrypty', about: 'zapisy zamkniętych ticketów', reader: TICKET_STAFF },
];

/** Kanał albo kategoria z ustawień, o ile dalej istnieje. */
export function boundChannel(ctx: AppContext, guild: Guild, key: BindingKey): GuildBasedChannel | undefined {
  return guild.channels.cache.get(ctx.settings.get(guild.id, Bindings)[key] ?? '');
}

export function everyoneSees(channel: GuildBasedChannel): boolean {
  return channel.permissionsFor(channel.guild.roles.everyone).has(P.ViewChannel);
}

/** Czy bot może tam robić swoje: w kategorii zakładać kanały, w kanale pisać. */
export function botCanUse(channel: GuildBasedChannel): boolean {
  const needed = channel.type === ChannelType.GuildCategory ? [P.ViewChannel, P.ManageChannels] : [P.ViewChannel, P.SendMessages, P.AttachFiles];
  const { me } = channel.guild.members;
  return me !== null && channel.permissionsFor(me).has(needed);
}
