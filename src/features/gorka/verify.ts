import {
  ButtonBuilder, ButtonStyle, Events, InteractionContextType, LabelBuilder, ModalBuilder, SlashCommandBuilder, TextInputBuilder, TextInputStyle,
  type ButtonInteraction, type GuildMember, type ModalSubmitInteraction,
} from 'discord.js';
import { customId } from '../../core/custom-id.js';
import { UserError } from '../../core/errors.js';
import { on } from '../../core/events.js';
import { requireBotPermission } from '../../core/permissions.js';
import { deferPrivate, respond } from '../../core/respond.js';
import { discordTime } from '../../core/time.js';
import type { AppContext, Command } from '../../core/types.js';
import { card, row, success, type Card } from '../../core/ui.js';
import { Bindings } from '../../settings/sections.js';
import { unsafeReason } from '../community/guards.js';
import { SchoolAccounts } from './school-account.js';
import { dropVerification, saveVerification, VALID_FOR, verifiedAt } from './verifications.js';

const button = (action: string, label: string, style: ButtonStyle) => new ButtonBuilder().setCustomId(customId(action)).setLabel(label).setStyle(style);

/** `/weryfikacja`: uczeń potwierdza konto szkolne w GorkaAPI i dostaje rolę. */
export function createVerification(ctx: AppContext) {
  const accounts = new SchoolAccounts(ctx);
  const person = ({ guild, id }: GuildMember) => `${guild.id}:${id}`;

  /** Rola liczona od nowa przy każdym nadaniu, bo ktoś mógł dodać jej uprawnienia. */
  function readyRole({ guild }: GuildMember) {
    const role = guild.roles.cache.get(ctx.settings.get(guild.id, Bindings).verifiedRoleId ?? '');
    if (!accounts.enabled || !role) throw new UserError('Weryfikacja nie jest jeszcze włączona na tym serwerze.');
    requireBotPermission(guild, 'ManageRoles');
    if (unsafeReason(ctx, role)) throw new UserError('Weryfikacja jest wstrzymana, bo rola ma złe ustawienia. Daj znać administracji.');
    return role;
  }

  async function confirmed(member: GuildMember, at: number): Promise<Card> {
    const role = readyRole(member);
    await member.roles.add(role, 'Potwierdzone konto szkolne');
    return card({
      tone: 'success',
      title: 'Konto szkolne potwierdzone',
      body: `Masz rolę <@&${role.id}>. Weryfikacja jest ważna do ${discordTime(at + VALID_FOR, 'D')}.\n\nBot nie zna Twojego nazwiska, klasy ani maila.`,
      rows: [row(button('verify.drop', 'Cofnij weryfikację', ButtonStyle.Secondary))],
    });
  }

  function invitation(member: GuildMember): Card {
    return card({
      title: 'Potwierdź, że jesteś z naszej szkoły',
      body: [
        '1. Otwórz GorkaAPI i zaloguj się kontem szkolnym.',
        '2. Skopiuj kod, który pokaże strona.',
        '3. Wróć tutaj i kliknij „Wpisz kod”.',
        '',
        'Bot dowie się tylko, że masz konto. Nie zobaczy nazwiska, klasy, maila ani hasła. Kodu nikomu nie wysyłaj, także administracji.',
      ].join('\n'),
      rows: [row(new ButtonBuilder().setLabel('Otwórz GorkaAPI').setStyle(ButtonStyle.Link).setURL(accounts.start(person(member))), button('verify.code', 'Wpisz kod', ButtonStyle.Primary))],
      footer: 'Link działa 15 minut, a kod 5 minut.',
    });
  }

  const command: Command = {
    data: new SlashCommandBuilder().setName('weryfikacja').setDescription('Potwierdź konto szkolne i odbierz rolę').setContexts(InteractionContextType.Guild),
    async execute(interaction) {
      const { member, guildId } = interaction;
      await deferPrivate(interaction);
      readyRole(member);
      const at = verifiedAt(ctx.db, guildId, member.id);
      await respond(interaction, at === undefined ? invitation(member) : await confirmed(member, at));
    },
  };

  return {
    command,
    buttons: {
      'verify.code': async (interaction: ButtonInteraction<'cached'>) => {
        const input = new TextInputBuilder().setCustomId('code').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(300);
        await interaction.showModal(new ModalBuilder().setCustomId(customId('verify.code')).setTitle('Kod z GorkaAPI').addLabelComponents(new LabelBuilder().setLabel('Wklej kod ze strony').setTextInputComponent(input)));
      },
      'verify.drop': async (interaction: ButtonInteraction<'cached'>) => {
        await deferPrivate(interaction);
        await ctx.locks.run(`weryfikacja:${person(interaction.member)}`, () => dropVerification(ctx, interaction.guild, interaction.user.id));
        await respond(interaction, success('Weryfikacja cofnięta. Bot zabrał rolę i usunął wpis z bazy.'));
      },
    },
    modals: {
      'verify.code': async (interaction: ModalSubmitInteraction<'cached'>) => {
        const { member, guildId } = interaction;
        await deferPrivate(interaction);
        readyRole(member);
        const account = await accounts.finish(person(member), interaction.fields.getTextInputValue('code'));
        await ctx.locks.run(`weryfikacja:${person(member)}`, async () => {
          if (!saveVerification(ctx.db, guildId, member.id, account)) {
            throw new UserError('Tym kontem szkolnym potwierdzono już inną osobę na tym serwerze. Jeśli to Twoje drugie konto na Discordzie, cofnij weryfikację na pierwszym. Jeśli nie, otwórz ticket.');
          }
          await respond(interaction, await confirmed(member, Date.now()));
        });
      },
    },
    register(): void {
      on(ctx, Events.GuildMemberRemove, ({ guild, id }) => {
        ctx.db.prepare('DELETE FROM verifications WHERE guild_id = ? AND user_id = ?').run(guild.id, id);
      });
    },
  };
}
