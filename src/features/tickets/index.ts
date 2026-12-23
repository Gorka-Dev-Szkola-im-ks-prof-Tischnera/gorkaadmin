import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { MINUTE } from '../../core/time.js';
import type { Command, FeatureFactory } from '../../core/types.js';
import { registerTicketEvents, recoverTickets, retryUnsynced, sweepTickets } from './activity.js';
import { createTicketAdmin } from './admin.js';
import { addPerson, askToClose, askToDelete, chooseCategory, claim, closeByPerson, deleteByPerson, release, removePerson, reopen, submitTicket } from './service.js';

const ticketCommand = new SlashCommandBuilder()
  .setName('ticket')
  .setDescription('Zarządzaj ticketem, w którego kanale jesteś')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((sub) =>
    sub
      .setName('dodaj')
      .setDescription('Dodaj osobę do ticketu. Zobaczy całą dotychczasową rozmowę')
      .addUserOption((option) => option.setName('osoba').setDescription('Kogo dodać').setRequired(true)),
  )
  .addSubcommand((sub) =>
    sub
      .setName('odejmij')
      .setDescription('Zabierz dostęp osobie dodanej do ticketu')
      .addUserOption((option) => option.setName('osoba').setDescription('Komu zabrać dostęp').setRequired(true)),
  )
  .addSubcommand((sub) =>
    sub
      .setName('zamknij')
      .setDescription('Zamknij ticket. Obsługa może go potem otworzyć ponownie')
      .addStringOption((option) => option.setName('powod').setDescription('Powód, który zobaczy autor ticketu').setMaxLength(300)),
  );

export const createTickets: FeatureFactory = (ctx) => {
  const admin = createTicketAdmin(ctx);
  const command: Command = {
    data: ticketCommand,
    async execute(interaction) {
      const action = interaction.options.getSubcommand();
      if (action === 'dodaj') await addPerson(ctx, interaction);
      else if (action === 'odejmij') await removePerson(ctx, interaction);
      else await closeByPerson(ctx, interaction, interaction.options.getString('powod'));
    },
  };
  return {
    name: 'tickets',
    commands: [command, ...(admin.commands ?? [])],
    selects: { ...admin.selects, 'ticket.open': (interaction) => chooseCategory(ctx, interaction) },
    modals: {
      ...admin.modals,
      'ticket.form': (interaction, args) => submitTicket(ctx, interaction, args),
      'ticket.close': (interaction, args) => closeByPerson(ctx, interaction, interaction.fields.getTextInputValue('reason'), args),
    },
    buttons: {
      ...admin.buttons,
      'ticket.claim': (interaction, args) => claim(ctx, interaction, args),
      'ticket.release': (interaction, args) => release(ctx, interaction, args),
      'ticket.close': (interaction, args) => askToClose(ctx, interaction, args),
      'ticket.reopen': (interaction, args) => reopen(ctx, interaction, args),
      'ticket.delete': (interaction, args) => askToDelete(ctx, interaction, args),
      'ticket.delete-confirm': (interaction, args) => deleteByPerson(ctx, interaction, args),
      'ticket.delete-force': (interaction, args) => deleteByPerson(ctx, interaction, args, true),
    },
    register: () => registerTicketEvents(ctx),
    onReady: () => recoverTickets(ctx),
    jobs: [
      { name: 'tickets.sync', everyMs: MINUTE, run: () => retryUnsynced(ctx) },
      { name: 'tickets.sweep', everyMs: 5 * MINUTE, run: () => sweepTickets(ctx) },
    ],
  };
};
