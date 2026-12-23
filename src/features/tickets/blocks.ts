import { InteractionContextType, PermissionFlagsBits, RESTJSONErrorCodes, SlashCommandBuilder, type ChatInputCommandInteraction, type User } from 'discord.js';
import { UserError, isDiscordError } from '../../core/errors.js';
import { assertCanPunish, requirePermission } from '../../core/permissions.js';
import { deferPrivate, respond } from '../../core/respond.js';
import { clean, safe, safeLine } from '../../core/text.js';
import { DAY, discordTime } from '../../core/time.js';
import type { AppContext, Command } from '../../core/types.js';
import { card, success } from '../../core/ui.js';
import type { Db } from '../../db/open.js';

export interface Block {
  userId: string;
  blockedBy: string;
  reason: string;
  expiresAt: number;
}

const COLUMNS = 'user_id AS userId, blocked_by AS blockedBy, reason, expires_at AS expiresAt';

/** Trwająca blokada tej osoby albo undefined. */
export function activeBlock(db: Db, guildId: string, userId: string): Block | undefined {
  return db.prepare(`SELECT ${COLUMNS} FROM ticket_blocks WHERE guild_id = ? AND user_id = ? AND expires_at > ?`).get(guildId, userId, Date.now()) as Block | undefined;
}

function activeBlocks(db: Db, guildId: string): Block[] {
  return db.prepare(`SELECT ${COLUMNS} FROM ticket_blocks WHERE guild_id = ? AND expires_at > ? ORDER BY created_at DESC`).all(guildId, Date.now()) as Block[];
}

/** false, gdy ta osoba ma już trwającą blokadę. Nie nadpisujemy po cichu cudzej decyzji, tylko wygasłe wiersze. */
function addBlock(db: Db, guildId: string, block: Block): boolean {
  const result = db
    .prepare(
      `INSERT INTO ticket_blocks (guild_id, user_id, blocked_by, reason, created_at, expires_at)
       VALUES (@guildId, @userId, @blockedBy, @reason, @now, @expiresAt)
       ON CONFLICT (guild_id, user_id) DO UPDATE SET
         blocked_by = excluded.blocked_by, reason = excluded.reason, created_at = excluded.created_at, expires_at = excluded.expires_at
       WHERE ticket_blocks.expires_at <= excluded.created_at`,
    )
    .run({ ...block, guildId, now: Date.now() });
  return result.changes === 1;
}

const DEFAULT_DAYS = 30;
/** Tyle blokad mieści się na jednej karcie. */
const LIST_LIMIT = 20;

const data = new SlashCommandBuilder()
  .setName('blokada-ticketow')
  .setDescription('Kto przez jakiś czas nie może otwierać ticketów')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .addSubcommand((sub) =>
    sub
      .setName('dodaj')
      .setDescription('Zablokuj komuś otwieranie nowych ticketów')
      .addUserOption((option) => option.setName('osoba').setDescription('Kogo zablokować').setRequired(true))
      .addStringOption((option) => option.setName('powod').setDescription('Zobaczy go zablokowana osoba').setRequired(true).setMaxLength(300))
      .addIntegerOption((option) => option.setName('dni').setDescription(`Na ile dni, domyślnie ${DEFAULT_DAYS}`).setMinValue(1).setMaxValue(365)),
  )
  .addSubcommand((sub) =>
    sub
      .setName('zdejmij')
      .setDescription('Zdejmij blokadę przed czasem')
      .addUserOption((option) => option.setName('osoba').setDescription('Komu zdjąć blokadę').setRequired(true)),
  )
  .addSubcommand((sub) => sub.setName('lista').setDescription('Pokaż trwające blokady'));

export function createBlockCommand(ctx: AppContext): Command {
  /** Blokada to kara, więc obowiązuje ta sama hierarchia co przy ostrzeżeniu. Dzięki temu nikt też nie zdejmie jej sobie. */
  async function requirePunishable(interaction: ChatInputCommandInteraction<'cached'>, user: User): Promise<void> {
    try {
      assertCanPunish(interaction.member, await interaction.guild.members.fetch({ user, force: true }), 'warn');
    } catch (err) {
      // Tylko ten błąd znaczy, że osoba wyszła z serwera. Przy każdym innym nie wolno pominąć hierarchii.
      if (!isDiscordError(err, RESTJSONErrorCodes.UnknownMember)) throw err;
    }
  }

  async function add(interaction: ChatInputCommandInteraction<'cached'>): Promise<void> {
    const user = interaction.options.getUser('osoba', true);
    const reason = clean(interaction.options.getString('powod', true), 300);
    const expiresAt = Date.now() + (interaction.options.getInteger('dni') ?? DEFAULT_DAYS) * DAY;
    await requirePunishable(interaction, user);
    if (!addBlock(ctx.db, interaction.guildId, { userId: user.id, blockedBy: interaction.user.id, reason, expiresAt })) {
      throw new UserError(`<@${user.id}> ma już blokadę. Jeśli chcesz ją zmienić, najpierw użyj \`/blokada-ticketow zdejmij\`.`);
    }
    await respond(
      interaction,
      card({
        tone: 'success',
        body: `<@${user.id}> nie otworzy nowych ticketów do ${discordTime(expiresAt)}. Kategorie poufne zostają dostępne, a otwarte tickety działają dalej.`,
        fields: [{ name: 'Powód', value: safe(reason) }],
      }),
    );
  }

  async function remove(interaction: ChatInputCommandInteraction<'cached'>): Promise<void> {
    const user = interaction.options.getUser('osoba', true);
    await requirePunishable(interaction, user);
    const removed = ctx.db.prepare('DELETE FROM ticket_blocks WHERE guild_id = ? AND user_id = ? AND expires_at > ?').run(interaction.guildId, user.id, Date.now()).changes;
    if (!removed) throw new UserError(`<@${user.id}> nie ma teraz blokady.`);
    await respond(interaction, success(`<@${user.id}> znowu może otwierać tickety.`));
  }

  async function list(interaction: ChatInputCommandInteraction<'cached'>): Promise<void> {
    const blocks = activeBlocks(ctx.db, interaction.guildId);
    const lines = blocks.slice(0, LIST_LIMIT).map((block) => `<@${block.userId}> do ${discordTime(block.expiresAt, 'd')}, od <@${block.blockedBy}>\n-# ${safeLine(block.reason, 100)}`);
    await respond(
      interaction,
      card({
        tone: 'neutral',
        title: 'Blokady ticketów',
        body: lines.join('\n') || 'Nikt nie ma teraz blokady.',
        ...(blocks.length > LIST_LIMIT && { footer: `Najnowsze ${LIST_LIMIT} z ${blocks.length}.` }),
      }),
    );
  }

  return {
    data,
    async execute(interaction) {
      requirePermission(interaction.member, 'ModerateMembers');
      await deferPrivate(interaction);
      const subcommand = interaction.options.getSubcommand();
      if (subcommand === 'dodaj') await add(interaction);
      else if (subcommand === 'zdejmij') await remove(interaction);
      else await list(interaction);
    },
  };
}
