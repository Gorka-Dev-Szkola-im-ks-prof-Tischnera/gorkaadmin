/** Gotowy serwer do testów funkcji: role, kanały i ustawienia takie, jakie zostawia /konfiguracja start. */
import { ChannelType, OverwriteType, PermissionFlagsBits as P } from 'discord.js';
import { Bindings, General } from '../../src/settings/sections.js';
import type { FakeChannel, FakeDiscord, FakeRole, FakeUser } from './fake-discord.js';
import { startBot, type StartOptions, type TestBot } from './harness.js';

export interface Scene extends TestBot {
  roles: { moderator: FakeRole; tickets: FakeRole; trusted: FakeRole; admin: FakeRole };
  users: {
    /** Zwykli członkowie bez ról. */
    ala: FakeUser;
    olek: FakeUser;
    /** Moderatorka: przerwy, wyrzucanie, bany, wiadomości i kanały. */
    mod: FakeUser;
    /** Obsługa ticketów: rola bez żadnych uprawnień na serwerze. */
    obsluga: FakeUser;
    /** Osoba zaufana od poufnych spraw. */
    zaufana: FakeUser;
    admin: FakeUser;
  };
  channels: { general: FakeChannel; caseLog: FakeChannel; eventLog: FakeChannel; transcripts: FakeChannel; ticketParent: FakeChannel; panel: FakeChannel };
}

export async function startScene(options: StartOptions = {}): Promise<Scene> {
  let made: Pick<Scene, 'roles' | 'users' | 'channels'> | undefined;
  const test = await startBot({
    ...options,
    before(discord) {
      made = build(discord);
      options.before?.(discord);
    },
  });
  if (!made) throw new Error('Scena się nie zbudowała');
  const { roles, channels } = made;
  test.ctx.settings.update(test.guildId, Bindings, {
    moderatorRoleId: roles.moderator.id,
    ticketRoleId: roles.tickets.id,
    trustedRoleId: roles.trusted.id,
    ticketParentId: channels.ticketParent.id,
    ticketPanelChannelId: channels.panel.id,
    caseLogChannelId: channels.caseLog.id,
    eventLogChannelId: channels.eventLog.id,
    transcriptChannelId: channels.transcripts.id,
  });
  test.ctx.settings.update(test.guildId, General, { contact: 'sekretariat, parter' });
  return { ...test, ...made };
}

function build(discord: FakeDiscord): Pick<Scene, 'roles' | 'users' | 'channels'> {
  const roles = {
    admin: discord.addRole('Administracja', { permissions: P.Administrator, position: 40 }),
    moderator: discord.addRole('Moderator', {
      permissions: P.ModerateMembers | P.KickMembers | P.BanMembers | P.ManageMessages | P.ManageChannels,
      position: 30,
    }),
    trusted: discord.addRole('Osoba zaufana', { position: 25 }),
    tickets: discord.addRole('Obsługa ticketów', { position: 20 }),
  };
  const users = {
    ala: discord.addMember('Ala'),
    olek: discord.addMember('Olek'),
    mod: discord.addMember('Marta', [roles.moderator]),
    obsluga: discord.addMember('Ola', [roles.tickets]),
    zaufana: discord.addMember('Pani Ewa', [roles.trusted]),
    admin: discord.addMember('Adam', [roles.admin]),
  };
  const hidden = (...viewers: FakeRole[]) => [
    { id: discord.guild.id, type: OverwriteType.Role, allow: '0', deny: P.ViewChannel.toString() },
    { id: discord.bot.id, type: OverwriteType.Member, allow: (P.ViewChannel | P.SendMessages | P.AttachFiles | P.ReadMessageHistory).toString(), deny: '0' },
    ...viewers.map((role) => ({ id: role.id, type: OverwriteType.Role, allow: P.ViewChannel.toString(), deny: '0' })),
  ];
  const channels = {
    general: discord.addChannel('ogolny'),
    panel: discord.addChannel('pomoc'),
    ticketParent: discord.addChannel('Tickety', { type: ChannelType.GuildCategory, overwrites: hidden() }),
    caseLog: discord.addChannel('log-moderacji', { overwrites: hidden(roles.moderator) }),
    eventLog: discord.addChannel('log-zdarzen', { overwrites: hidden(roles.moderator) }),
    transcripts: discord.addChannel('transkrypty', { overwrites: hidden(roles.tickets) }),
  };
  return { roles, users, channels };
}
