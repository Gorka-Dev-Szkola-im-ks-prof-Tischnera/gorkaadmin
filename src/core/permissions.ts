import {
  ChannelFlags,
  PermissionFlagsBits as P,
  PermissionsBitField,
  type Guild,
  type GuildBasedChannel,
  type GuildMember,
  type PermissionsString,
  type Role,
} from 'discord.js';
import { UserError } from './errors.js';

/** Polskie nazwy uprawnień, takie jak w ustawieniach Discorda. */
export const PERMISSION_NAMES: Partial<Record<PermissionsString, string>> = {
  ViewChannel: 'Wyświetlanie kanałów',
  SendMessages: 'Wysyłanie wiadomości',
  SendMessagesInThreads: 'Wysyłanie wiadomości w wątkach',
  CreatePublicThreads: 'Tworzenie publicznych wątków',
  CreatePrivateThreads: 'Tworzenie prywatnych wątków',
  EmbedLinks: 'Wyświetlanie podglądu linku',
  AttachFiles: 'Załączanie plików',
  ReadMessageHistory: 'Czytanie historii czatu',
  ManageMessages: 'Zarządzanie wiadomościami',
  ManageChannels: 'Zarządzanie kanałami',
  ManageRoles: 'Zarządzanie rolami',
  KickMembers: 'Wyrzucanie członków',
  BanMembers: 'Banowanie członków',
  ModerateMembers: 'Wysyłanie członków na przerwę',
  ManageGuild: 'Zarządzanie serwerem',
  ViewAuditLog: 'Wyświetlanie dziennika zdarzeń',
  MentionEveryone: 'Wzmianka @everyone, @here i wszystkie role',
  Administrator: 'Administrator',
};

/** Bez tego bot nie działa poprawnie. Administratora nie potrzebuje i nie powinien go mieć. */
export const REQUIRED_PERMISSIONS: PermissionsString[] = [
  'ViewChannel', 'SendMessages', 'SendMessagesInThreads', 'CreatePublicThreads', 'CreatePrivateThreads', 'EmbedLinks', 'AttachFiles', 'ReadMessageHistory',
  'ManageMessages', 'ManageChannels', 'ManageRoles', 'KickMembers', 'BanMembers', 'ModerateMembers', 'ViewAuditLog', 'ManageGuild',
];

/** Bez tego nie działa tylko ping ról w ogłoszeniach i ticketach. */
export const OPTIONAL_PERMISSIONS: PermissionsString[] = ['MentionEveryone'];

export function inviteUrl(applicationId: string): string {
  const permissions = PermissionsBitField.resolve([...REQUIRED_PERMISSIONS, ...OPTIONAL_PERMISSIONS]);
  return `https://discord.com/oauth2/authorize?client_id=${applicationId}&scope=bot%20applications.commands&permissions=${permissions}`;
}

export function permissionNames(names: readonly PermissionsString[]): string {
  return names.map((name) => `„${PERMISSION_NAMES[name] ?? name}”`).join(', ');
}

/**
 * Sprawdza uprawnienie na całym serwerze. Nie używaj do tego `interaction.memberPermissions`:
 * zawiera ono nadpisania kanału, więc ktoś z prawami do jednego kanału przeszedłby jako moderator serwera.
 */
export function requirePermission(member: GuildMember, permission: PermissionsString): void {
  if (!member.permissions.has(permission)) {
    throw new UserError(`Potrzebujesz do tego uprawnienia ${permissionNames([permission])}.`);
  }
}

/** Sprawdza uprawnienie w kanale, którego dotyczy akcja, a nie w tym, gdzie wpisano polecenie. */
export function requireChannelPermission(member: GuildMember, channel: GuildBasedChannel, ...permissions: PermissionsString[]): void {
  const missing = channel.permissionsFor(member).missing([P.ViewChannel, ...permissions.map((name) => P[name])]);
  if (missing.length) throw new UserError(`Nie masz w kanale <#${channel.id}> uprawnień: ${permissionNames(missing)}.`);
}

export function requireBotPermission(guild: Guild, ...permissions: PermissionsString[]): void {
  const missing = guild.members.me?.permissions.missing(permissions) ?? permissions;
  if (missing.length) throw new UserError(`Botowi brakuje uprawnień: ${permissionNames(missing)}. Nada je administrator w ustawieniach ról.`);
}

export function requireBotInChannel(channel: GuildBasedChannel, ...permissions: PermissionsString[]): void {
  const needed: PermissionsString[] = ['ViewChannel', ...permissions];
  const me = channel.guild.members.me;
  const missing = me ? channel.permissionsFor(me).missing(needed) : needed;
  if (missing.length) throw new UserError(`Botowi brakuje w kanale <#${channel.id}> uprawnień: ${permissionNames(missing)}. Nada je administrator w ustawieniach kanału.`);
}

/** Czy bot może teraz pisać na tym kanale. Do wpisów z zegara, przy których nie ma komu pokazać błędu. */
export function botCanPost(channel: GuildBasedChannel): boolean {
  const { me } = channel.guild.members;
  return me !== null && channel.permissionsFor(me).has(['ViewChannel', 'SendMessages']);
}

export type Punishment = 'warn' | 'timeout' | 'kick' | 'ban';

/**
 * Czy `actor` może ukarać `target`. Discord pilnuje tylko hierarchii bota, bo to bot wykonuje akcję.
 * Hierarchia moderatora jest po naszej stronie: bez tego bot pozwalałby ominąć własne uprawnienia.
 *
 * Przed wywołaniem pobierz `target` z `force: true`, bo role mogły się zmienić przed chwilą.
 */
export function assertCanPunish(actor: GuildMember, target: GuildMember, action: Punishment): void {
  const { guild } = actor;
  const me = guild.members.me;
  const isOwner = guild.ownerId === actor.id;
  if (target.id === actor.id) throw new UserError('Nie możesz zrobić tego sobie.');
  if (target.id === me?.id) throw new UserError('Nie zrobię tego sobie.');
  if (target.id === guild.ownerId) throw new UserError('To właściciel serwera. Jego nie da się ukarać.');
  if (target.user.bot && (action === 'warn' || action === 'timeout')) throw new UserError('To bot. Można go tylko wyrzucić albo zbanować.');
  if (!isOwner && actor.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
    throw new UserError(`Ta osoba ma rolę <@&${target.roles.highest.id}>, która stoi co najmniej tak wysoko jak Twoja.`);
  }
  if (action === 'warn') return;
  if (!me || me.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
    throw new UserError(`Rola bota stoi za nisko: ta osoba ma <@&${target.roles.highest.id}>. Administrator musi przesunąć rolę bota wyżej.`);
  }
  if (action === 'timeout' && target.permissions.has(P.Administrator)) {
    throw new UserError('Discord nie pozwala wysłać administratora na przerwę.');
  }
}

/** Uprawnienia, które może mieć zwykły członek. Lista dozwolonych, a nie zakazanych: nowe uprawnienie Discorda nie przejdzie samo. */
const HARMLESS = PermissionsBitField.resolve([
  'ViewChannel', 'SendMessages', 'SendMessagesInThreads', 'AddReactions', 'EmbedLinks', 'AttachFiles', 'ReadMessageHistory', 'UseExternalEmojis',
  'UseExternalStickers', 'UseApplicationCommands', 'Connect', 'Speak', 'Stream', 'UseVAD', 'UseSoundboard', 'UseExternalSounds', 'SendVoiceMessages',
  'SendPolls', 'ChangeNickname', 'CreateInstantInvite', 'CreatePublicThreads', 'CreatePrivateThreads', 'RequestToSpeak', 'UseEmbeddedActivities', 'UseExternalApps',
]);

/**
 * Powód, dla którego bot nie rozda tej roli sam (panel ról, rola startowa), albo null.
 * Sprawdzaj przy ustawianiu I przy każdym nadaniu: ktoś mógł później dodać roli uprawnienia.
 *
 * `privateChannelIds` to kanały, których taka rola nigdy nie może otwierać (logi, transkrypty, tickety).
 */
export function whyRoleIsUnsafe(role: Role, options: { staffRoleIds: readonly string[]; privateChannelIds: readonly string[] }): string | null {
  const { guild } = role;
  if (role.id === guild.id) return 'To rola @everyone.';
  if (role.managed || role.tags) return 'Tą rolą zarządza Discord albo inny bot.';
  if (options.staffRoleIds.includes(role.id)) return 'To rola obsługi serwera.';
  const me = guild.members.me;
  if (!me || me.roles.highest.comparePositionTo(role) <= 0) return 'Ta rola stoi nad rolą bota, więc bot nie może jej nadać.';
  const extra = role.permissions.bitfield & ~guild.roles.everyone.permissions.bitfield & ~HARMLESS;
  if (extra) return `Ta rola daje uprawnienia: ${permissionNames(new PermissionsBitField(extra).toArray()) || 'nieznane botowi'}.`;
  for (const channel of guild.channels.cache.values()) {
    // Kanał, którego bot nie widzi, ma w pamięci zmyślone nadpisania.
    if (channel.flags.has(ChannelFlags.ChannelObfuscated) || !('permissionOverwrites' in channel)) continue;
    const allow = channel.permissionOverwrites.cache.get(role.id)?.allow.bitfield ?? 0n;
    if (allow & ~HARMLESS) return `Ta rola ma dodatkowe uprawnienia w kanale <#${channel.id}>.`;
    if (allow & P.ViewChannel && options.privateChannelIds.includes(channel.id)) return `Ta rola otwiera prywatny kanał <#${channel.id}>.`;
  }
  return null;
}

/** Kto ustawia rolę do rozdawania, musi móc nadać ją sam: „Zarządzanie rolami” i wyższa pozycja. */
export function assertCanGrantRole(actor: GuildMember, role: Role): void {
  requirePermission(actor, 'ManageRoles');
  if (actor.guild.ownerId !== actor.id && actor.roles.highest.comparePositionTo(role) <= 0) {
    throw new UserError(`Rola <@&${role.id}> stoi co najmniej tak wysoko jak Twoja, więc nie możesz jej rozdawać.`);
  }
}
