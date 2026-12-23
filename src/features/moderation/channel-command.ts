import {
  ChannelType,
  InteractionContextType,
  PermissionFlagsBits,
  PermissionsBitField,
  Routes,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
  type Message,
  type NewsChannel,
  type SlashCommandChannelOption,
  type TextChannel,
} from 'discord.js';
import { UserError, explainDiscordError } from '../../core/errors.js';
import { permissionNames, requireBotInChannel, requireChannelPermission } from '../../core/permissions.js';
import { deferPrivate, respond } from '../../core/respond.js';
import { safe } from '../../core/text.js';
import { HOUR, MINUTE, SECOND, formatDuration } from '../../core/time.js';
import type { AppContext, Command } from '../../core/types.js';
import { card, success } from '../../core/ui.js';
import { Bindings } from '../../settings/sections.js';
import { logChannelAction, requireOrdinaryChannel } from './channel-checks.js';
import { applyLock, planLock, planUnlock, readSnapshot, writeSnapshot, type Change, type LockStep, type Overwrites } from './lock-plan.js';
import { readReason, reasonOption } from './options.js';

type Interaction = ChatInputCommandInteraction<'cached'>;
type LockableChannel = TextChannel | NewsChannel;

const TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement] as const;
const SLOWMODES = [5 * SECOND, 10 * SECOND, 30 * SECOND, MINUTE, 5 * MINUTE, 15 * MINUTE, HOUR, 6 * HOUR];

const channelOption = (option: SlashCommandChannelOption) => option.setName('kanal').setDescription('Domyślnie ten kanał').addChannelTypes(...TYPES);

export function createChannelCommand(ctx: AppContext): Command {
  const subcommands: Record<string, (interaction: Interaction, channel: LockableChannel) => Promise<void>> = {
    zablokuj: (interaction, channel) => lock(ctx, interaction, channel),
    odblokuj: (interaction, channel) => unlock(ctx, interaction, channel),
    powolny: (interaction, channel) => setSlowmode(ctx, interaction, channel),
  };
  return {
    data: new SlashCommandBuilder()
      .setName('kanal')
      .setDescription('Blokada pisania i tryb powolny')
      .setContexts(InteractionContextType.Guild)
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
      .addSubcommand((sub) =>
        sub
          .setName('zablokuj')
          .setDescription('Zablokuj pisanie. Pisać może dalej tylko moderacja')
          .addStringOption((option) => reasonOption(option).setDescription('Powód. Bot pokaże go na kanale').setRequired(false))
          .addChannelOption(channelOption),
      )
      .addSubcommand((sub) => sub.setName('odblokuj').setDescription('Przywróć uprawnienia sprzed blokady').addChannelOption(channelOption))
      .addSubcommand((sub) =>
        sub
          .setName('powolny')
          .setDescription('Ustaw przerwę między wiadomościami jednej osoby')
          .addIntegerOption((option) =>
            option
              .setName('czas')
              .setDescription('Co ile można pisać')
              .setRequired(true)
              .addChoices({ name: 'wyłącz', value: 0 }, ...SLOWMODES.map((ms) => ({ name: formatDuration(ms), value: ms / SECOND }))),
          )
          .addChannelOption(channelOption),
      ),
    async execute(interaction) {
      await deferPrivate(interaction);
      const channel = interaction.options.getChannel('kanal', false, TYPES) ?? interaction.channel;
      if (channel?.type !== ChannelType.GuildText && channel?.type !== ChannelType.GuildAnnouncement) {
        throw new UserError('To działa tylko na zwykłych kanałach tekstowych. Wskaż taki kanał w opcji `kanal`.');
      }
      requireChannelPermission(interaction.member, channel, 'ManageChannels');
      await ctx.locks.run(`channel:${channel.id}`, async () => subcommands[interaction.options.getSubcommand()]?.(interaction, channel));
    },
  };
}

async function lock(ctx: AppContext, interaction: Interaction, channel: LockableChannel): Promise<void> {
  const { guild, user } = interaction;
  requireOrdinaryChannel(ctx, channel);
  // Druga blokada zapamiętałaby stan zablokowany jako pierwotny i odblokowanie już nigdy by nie zadziałało.
  if (findSnapshot(ctx, channel)) throw new UserError(`Kanał <#${channel.id}> jest już zablokowany. Odblokujesz go przez \`/kanal odblokuj\`.`);
  requireBotInChannel(channel, 'SendMessages', 'ManageRoles');
  const reason = interaction.options.getString('powod') === null ? null : readReason(interaction);

  const { moderatorRoleId } = ctx.settings.get(guild.id, Bindings);
  const me = await guild.members.fetchMe();
  const overwrites = await fetchOverwrites(channel);
  // Moderacja ma móc pisać dalej, a nie zacząć pisać tam, gdzie dotąd nie mogła.
  const staffRole = guild.roles.cache.get(moderatorRoleId ?? '');
  const staffWrites = staffRole && channel.permissionsFor(staffRole).has('SendMessages');
  // Zakaz wpisany przy osobie jest silniejszy niż zgoda roli, więc uciszyłby moderatora z własnym nadpisaniem.
  const moderatorIds = staffRole ? [...overwrites.keys()].filter((id) => guild.members.cache.get(id)?.roles.cache.has(staffRole.id)) : [];
  const steps = planLock(overwrites, {
    everyoneId: guild.id,
    staffRoleId: staffWrites ? staffRole.id : null,
    keepIds: [me.id, ...(me.roles.botRole ? [me.roles.botRole.id] : []), ...moderatorIds],
  });
  const changes = applyLock(overwrites, steps);
  assertBotHolds(me, channel, changes);

  ctx.db
    .prepare('INSERT INTO channel_locks (channel_id, guild_id, locked_by, locked_at, snapshot) VALUES (?, ?, ?, ?, ?)')
    .run(channel.id, guild.id, user.id, Date.now(), writeSnapshot(steps));
  let notice: Message | undefined;
  try {
    // Komunikat idzie pierwszy, bo blokada ucisza też bota.
    notice = await channel.send(
      card({ tone: 'warning', title: 'Kanał zablokowany', body: 'Na razie pisać może tu tylko moderacja.', ...(reason && { fields: [{ name: 'Powód', value: safe(reason) }] }) }),
    );
    await apply(ctx, channel, changes, `Blokada kanału, moderator ${user.id}`);
  } catch (err) {
    ctx.log.warn({ err, guildId: guild.id, channelId: channel.id }, 'Blokada kanału nie powiodła się, przywracam uprawnienia');
    await notice?.delete().catch(() => undefined);
    await restore(ctx, channel, steps, 'Cofnięcie nieudanej blokady');
    throw new UserError(`Nie udało się zablokować kanału, więc uprawnienia są takie jak wcześniej. ${explainDiscordError(err) ?? 'Spróbuj ponownie za chwilę.'}`);
  }
  await logChannelAction(ctx, interaction.member, 'Blokada kanału', `Kanał <#${channel.id}>.`);
  await respond(interaction, success(`Kanał <#${channel.id}> jest zablokowany. Odblokujesz go przez \`/kanal odblokuj\`.`));
}

async function unlock(ctx: AppContext, interaction: Interaction, channel: LockableChannel): Promise<void> {
  const { guild, user } = interaction;
  const steps = findSnapshot(ctx, channel);
  if (!steps) throw new UserError(`Kanał <#${channel.id}> nie jest zablokowany przez bota.`);
  requireBotInChannel(channel, 'ManageRoles');
  await restore(ctx, channel, steps, `Odblokowanie kanału, moderator ${user.id}`);
  await channel.send(card({ tone: 'success', title: 'Kanał odblokowany', body: 'Możecie znowu pisać.' })).catch((err: unknown) => {
    ctx.log.warn({ err, guildId: guild.id, channelId: channel.id }, 'Nie udało się napisać o odblokowaniu kanału');
  });
  await logChannelAction(ctx, interaction.member, 'Odblokowanie kanału', `Kanał <#${channel.id}>.`);
  await respond(interaction, success(`Kanał <#${channel.id}> jest odblokowany i ma uprawnienia sprzed blokady.`));
}

async function setSlowmode(ctx: AppContext, interaction: Interaction, channel: LockableChannel): Promise<void> {
  requireOrdinaryChannel(ctx, channel);
  // Discord nie ma trybu powolnego na kanałach ogłoszeniowych.
  if (channel.type !== ChannelType.GuildText) throw new UserError('Kanały ogłoszeniowe nie mają trybu powolnego. Wybierz zwykły kanał tekstowy.');
  requireBotInChannel(channel, 'ManageChannels');
  const seconds = interaction.options.getInteger('czas', true);
  await channel.setRateLimitPerUser(seconds, `Tryb powolny, moderator ${interaction.user.id}`);
  const result = seconds ? `Na kanale <#${channel.id}> można pisać raz na ${formatDuration(seconds * SECOND)}.` : `Tryb powolny na kanale <#${channel.id}> jest wyłączony.`;
  await logChannelAction(ctx, interaction.member, 'Tryb powolny', result);
  await respond(interaction, success(result));
}

function findSnapshot(ctx: AppContext, channel: LockableChannel): LockStep[] | undefined {
  const snapshot = ctx.db.prepare('SELECT snapshot FROM channel_locks WHERE guild_id = ? AND channel_id = ?').pluck().get(channel.guildId, channel.id) as string | undefined;
  return snapshot === undefined ? undefined : readSnapshot(snapshot);
}

/** Prosto z Discorda, bo pamięć bota po własnej zmianie bywa spóźniona o chwilę. */
async function fetchOverwrites(channel: LockableChannel): Promise<Overwrites> {
  const { permissionOverwrites } = await channel.fetch();
  return new Map(permissionOverwrites.cache.map(({ id, type, allow, deny }) => [id, { id, type, allow: allow.bitfield, deny: deny.bitfield }]));
}

/**
 * Według dokumentacji Discorda bot może wpisać w nadpisanie tylko uprawnienia, które sam ma na serwerze
 * albo w kategorii. Lepiej odmówić od razu, niż przerwać blokadę w połowie.
 */
function assertBotHolds(me: GuildMember, channel: LockableChannel, changes: Change[]): void {
  const own = me.permissions.bitfield | (channel.parent ? me.permissionsIn(channel.parent).bitfield : 0n);
  const foreign = changes.reduce((sum, { allow, deny }) => sum | allow | deny, 0n) & ~own;
  if (foreign) {
    throw new UserError(`W uprawnieniach tego kanału są ustawienia, których bot nie może zmienić, bo sam nie ma: ${permissionNames(new PermissionsBitField(foreign).toArray())}. Nadaj je botowi i spróbuj ponownie.`);
  }
}

async function apply(ctx: AppContext, channel: LockableChannel, changes: Change[], reason: string): Promise<void> {
  for (const { id, type, allow, deny, remove } of changes) {
    const route = Routes.channelPermission(channel.id, id);
    if (remove) await ctx.client.rest.delete(route, { reason });
    else await ctx.client.rest.put(route, { body: { type, allow: allow.toString(), deny: deny.toString() }, reason });
  }
}

/** Cofa blokadę. Wpis w bazie znika dopiero, gdy wszystko wróciło, więc przerwane odblokowanie można powtórzyć. */
async function restore(ctx: AppContext, channel: LockableChannel, steps: LockStep[], reason: string): Promise<void> {
  try {
    await apply(ctx, channel, planUnlock(await fetchOverwrites(channel), steps), reason);
  } catch (err) {
    ctx.log.error({ err, guildId: channel.guildId, channelId: channel.id }, 'Nie udało się przywrócić uprawnień kanału');
    throw new UserError(`Część uprawnień kanału <#${channel.id}> jest nadal zablokowana. ${explainDiscordError(err) ?? 'Discord nie odpowiedział.'} Potem użyj \`/kanal odblokuj\`.`);
  }
  ctx.db.prepare('DELETE FROM channel_locks WHERE guild_id = ? AND channel_id = ?').run(channel.guildId, channel.id);
}
