import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { Command, FeatureFactory } from '../../core/types.js';
import { showDiagnosis } from './diagnose.js';
import { createHelp } from './help.js';
import { info } from './info.js';
import { createSettings } from './settings.js';
import { createStart } from './start.js';

/** Konfiguracja serwera, ustawienia, pomoc i informacje. */
export const createSetup: FeatureFactory = (ctx) => {
  const start = createStart(ctx);
  const settings = createSettings(ctx);
  const configuration: Command = {
    data: new SlashCommandBuilder()
      .setName('konfiguracja')
      .setDescription('Przygotuj serwer do pracy z botem')
      .setContexts(InteractionContextType.Guild)
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
      .addSubcommand((sub) => sub.setName('start').setDescription('Załóż role i kanały, których potrzebuje bot. Najpierw pokaże plan'))
      .addSubcommand((sub) => sub.setName('sprawdz').setDescription('Sprawdź, czy wszystko działa i co poprawić')),
    execute: (interaction) => (interaction.options.getSubcommand() === 'start' ? start.showPlan(interaction) : showDiagnosis(ctx, interaction)),
  };
  return {
    name: 'setup',
    commands: [configuration, settings.command, createHelp(ctx), info],
    buttons: { 'setup.run': start.run, 'setup.cancel': start.cancel, 'setup.panel': settings.publish },
  };
};
