import type { ChatInputCommandInteraction, SlashCommandIntegerOption, SlashCommandStringOption, SlashCommandUserOption } from 'discord.js';
import { UserError } from '../../core/errors.js';
import { clean } from '../../core/text.js';

const MIN_REASON = 3;
const MAX_REASON = 400;

export const personOption = (option: SlashCommandUserOption) => option.setName('osoba').setDescription('Kogo dotyczy').setRequired(true);

export const reasonOption = (option: SlashCommandStringOption) =>
  option.setName('powod').setDescription('Dlaczego. Zapisze się w sprawie').setMinLength(MIN_REASON).setMaxLength(MAX_REASON).setRequired(true);

/** Powód kary, który bot wysyła ukaranej osobie. */
export const sharedReasonOption = (option: SlashCommandStringOption) => reasonOption(option).setDescription('Za co. Zobaczy to ta osoba i moderacja');

export const numberOption = (option: SlashCommandIntegerOption) => option.setName('numer').setDescription('Numer sprawy').setMinValue(1).setRequired(true);

/** Discord liczy długość przed czyszczeniem, więc „   ” przeszłoby jako powód. */
export function readReason(interaction: ChatInputCommandInteraction, name = 'powod'): string {
  const reason = clean(interaction.options.getString(name, true), MAX_REASON);
  if (reason.length < MIN_REASON) throw new UserError(`Napisz powód, który ma co najmniej ${MIN_REASON} znaki.`);
  return reason;
}
