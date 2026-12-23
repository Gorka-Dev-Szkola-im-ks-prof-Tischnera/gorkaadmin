import {
  InteractionContextType,
  PermissionFlagsBits as P,
  RESTJSONErrorCodes,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type Guild,
  type GuildBan,
  type GuildMember,
} from 'discord.js';
import { UserError, isDiscordError } from '../../core/errors.js';
import { assertCanPunish, requireBotPermission, requirePermission, type Punishment } from '../../core/permissions.js';
import { deferPrivate } from '../../core/respond.js';
import { clean, safeLine } from '../../core/text.js';
import { DAY, HOUR, MINUTE, SECOND, formatDuration, parseDuration } from '../../core/time.js';
import type { AppContext, Command } from '../../core/types.js';
import { carryOut } from './carry-out.js';
import { closeBan } from './cases.js';
import { personOption, readReason, reasonOption, sharedReasonOption } from './options.js';

type Interaction = ChatInputCommandInteraction<'cached'>;

const MAX_TIMEOUT = 28 * DAY;
/** Discord odrzuca przerwę dłuższą niż 28 dni nawet o sekundę, a zegary bota i Discorda trochę się różnią. */
const CLOCK_MARGIN = 5 * SECOND;
const COMMON_DURATIONS = ['10m', '30m', '1h', '2h', '6h', '12h', '1d', '3d', '7d', '14d', '28d'];

const command = (name: string, description: string, permission: bigint) =>
  new SlashCommandBuilder().setName(name).setDescription(description).setContexts(InteractionContextType.Guild).setDefaultMemberPermissions(permission);

export function createPunishments(ctx: AppContext): Command[] {
  return [
    {
      data: command('warn', 'Daj ostrzeżenie', P.ModerateMembers).addUserOption(personOption).addStringOption(sharedReasonOption),
      async execute(interaction) {
        await deferPrivate(interaction);
        const { user } = await punishableMember(interaction, 'warn');
        await carryOut(ctx, interaction, { type: 'warn', target: user, reason: readReason(interaction), notify: 'after' });
      },
    },
    {
      data: command('timeout', 'Wyślij na przerwę: bez pisania i rozmów przez podany czas', P.ModerateMembers)
        .addUserOption(personOption)
        .addStringOption((option) => option.setName('czas').setDescription('Na przykład 30m, 2h albo 1d. Najwyżej 28 dni').setRequired(true).setAutocomplete(true))
        .addStringOption(sharedReasonOption),
      async execute(interaction) {
        await deferPrivate(interaction);
        const member = await punishableMember(interaction, 'timeout');
        const durationMs = readDuration(interaction.options.getString('czas', true));
        await carryOut(ctx, interaction, {
          type: 'timeout',
          target: member.user,
          reason: readReason(interaction),
          durationMs,
          notify: 'after',
          perform: (auditReason) => member.timeout(Math.min(durationMs, MAX_TIMEOUT - CLOCK_MARGIN), auditReason),
        });
      },
      async autocomplete(interaction) {
        const typed = clean(interaction.options.getFocused(), 20).toLowerCase();
        const values = new Set([typed, ...COMMON_DURATIONS.filter((value) => value.startsWith(typed))]);
        const choices = [...values].flatMap((value) => {
          const ms = parseDuration(value);
          return ms !== null && isAllowedTimeout(ms) ? [{ name: formatDuration(ms), value }] : [];
        });
        await interaction.respond(choices);
      },
    },
    {
      data: command('untimeout', 'Zakończ przerwę przed czasem', P.ModerateMembers).addUserOption(personOption).addStringOption(reasonOption),
      async execute(interaction) {
        await deferPrivate(interaction);
        const member = await punishableMember(interaction, 'timeout');
        if (!member.isCommunicationDisabled()) throw new UserError('Ta osoba nie jest teraz na przerwie.');
        await carryOut(ctx, interaction, {
          type: 'untimeout',
          target: member.user,
          reason: readReason(interaction),
          perform: (auditReason) => member.timeout(null, auditReason),
        });
      },
    },
    {
      data: command('kick', 'Wyrzuć z serwera', P.KickMembers).addUserOption(personOption).addStringOption(sharedReasonOption),
      async execute(interaction) {
        await deferPrivate(interaction);
        const member = await punishableMember(interaction, 'kick');
        await carryOut(ctx, interaction, {
          type: 'kick',
          target: member.user,
          reason: readReason(interaction),
          notify: 'before',
          perform: (auditReason) => member.kick(auditReason),
        });
      },
    },
    {
      data: command('ban', 'Zbanuj, także osobę spoza serwera', P.BanMembers)
        .addUserOption(personOption)
        .addStringOption(sharedReasonOption)
        .addIntegerOption((option) =>
          option
            .setName('usun-wiadomosci')
            .setDescription('Które wiadomości tej osoby usunąć. Domyślnie żadnych')
            .addChoices(
              { name: 'nic', value: 0 },
              { name: 'ostatnia godzina', value: HOUR / SECOND },
              { name: 'ostatnia doba', value: DAY / SECOND },
              { name: 'ostatnie 7 dni', value: (7 * DAY) / SECOND },
            ),
        ),
      async execute(interaction) {
        await deferPrivate(interaction);
        const { guild, options } = interaction;
        const target = options.getUser('osoba', true);
        const member = await fetchMember(guild, target.id);
        requirePermission(interaction.member, 'BanMembers');
        requireBotPermission(guild, 'BanMembers');
        // Kto jest na serwerze, nie ma bana. Resztę trzeba sprawdzić, żeby nie zakładać drugiej sprawy.
        if (member) assertCanPunish(interaction.member, member, 'ban');
        else if (await fetchBan(guild, target.id)) throw new UserError('Ta osoba ma już bana.');
        closeBan(ctx.db, guild.id, target.id);
        await carryOut(ctx, interaction, {
          type: 'ban',
          target,
          reason: readReason(interaction),
          // Do osoby spoza serwera bot nie może napisać.
          ...(member && { notify: 'before' }),
          perform: (reason) => guild.bans.create(target, { reason, deleteMessageSeconds: options.getInteger('usun-wiadomosci') ?? 0 }),
        });
      },
    },
    {
      data: command('unban', 'Zdejmij bana', P.BanMembers)
        .addStringOption((option) => option.setName('osoba').setDescription('Wybierz z listy albo wklej ID').setRequired(true).setAutocomplete(true))
        .addStringOption(reasonOption),
      async execute(interaction) {
        await deferPrivate(interaction);
        const { guild } = interaction;
        requirePermission(interaction.member, 'BanMembers');
        requireBotPermission(guild, 'BanMembers');
        const id = interaction.options.getString('osoba', true).trim();
        if (!/^\d{17,20}$/.test(id)) throw new UserError('Wybierz osobę z listy podpowiedzi albo wklej jej ID, czyli od 17 do 20 cyfr.');
        const ban = await fetchBan(guild, id);
        if (!ban) {
          closeBan(ctx.db, guild.id, id);
          throw new UserError('Ta osoba nie ma bana.');
        }
        await carryOut(ctx, interaction, {
          type: 'unban',
          target: ban.user,
          reason: readReason(interaction),
          async perform(auditReason) {
            await guild.bans.remove(id, auditReason);
            closeBan(ctx.db, guild.id, id);
          },
        });
      },
      async autocomplete(interaction) {
        // Lista zbanowanych to dane osób, więc podpowiedzi też wymagają uprawnienia.
        if (!interaction.member.permissions.has('BanMembers')) return interaction.respond([]);
        const typed = interaction.options.getFocused().toLowerCase();
        const bans = await interaction.guild.bans.fetch({ limit: 1_000, cache: false });
        const found = bans.filter(({ user }) => user.id.startsWith(typed) || user.username.includes(typed) || user.displayName.toLowerCase().includes(typed));
        await interaction.respond(found.first(25).map(({ user }) => ({ name: `${user.username} (${user.id})`, value: user.id })));
      },
    },
  ];
}

const PERMISSIONS = { warn: 'ModerateMembers', timeout: 'ModerateMembers', kick: 'KickMembers' } as const;

/** Osoba z polecenia, o ile ten moderator może ją ukarać. Pobieramy ją od nowa, bo role mogły się zmienić przed chwilą. */
async function punishableMember(interaction: Interaction, action: Exclude<Punishment, 'ban'>): Promise<GuildMember> {
  const target = await fetchMember(interaction.guild, interaction.options.getUser('osoba', true).id);
  requirePermission(interaction.member, PERMISSIONS[action]);
  if (!target) throw new UserError('Tej osoby nie ma na serwerze.');
  if (action !== 'warn') requireBotPermission(interaction.guild, PERMISSIONS[action]);
  assertCanPunish(interaction.member, target, action);
  return target;
}

/** Tylko błąd 10007 znaczy „nie ma jej na serwerze”. Każdy inny przerywa akcję, bo bez ról nie da się sprawdzić hierarchii. */
export async function fetchMember(guild: Guild, userId: string): Promise<GuildMember | null> {
  try {
    return await guild.members.fetch({ user: userId, force: true });
  } catch (err) {
    if (isDiscordError(err, RESTJSONErrorCodes.UnknownMember)) return null;
    throw err;
  }
}

async function fetchBan(guild: Guild, userId: string): Promise<GuildBan | null> {
  try {
    return await guild.bans.fetch({ user: userId, force: true, cache: false });
  } catch (err) {
    if (isDiscordError(err, RESTJSONErrorCodes.UnknownBan, RESTJSONErrorCodes.UnknownUser)) return null;
    throw err;
  }
}

function isAllowedTimeout(ms: number): boolean {
  return ms >= MINUTE && ms <= MAX_TIMEOUT;
}

function readDuration(input: string): number {
  const ms = parseDuration(input);
  if (ms === null) throw new UserError(`Nie rozumiem czasu „${safeLine(input, 30)}”. Wpisz na przykład 30m, 2h albo 1d.`);
  if (!isAllowedTimeout(ms)) throw new UserError('Przerwa może trwać od 1 minuty do 28 dni.');
  return ms;
}
