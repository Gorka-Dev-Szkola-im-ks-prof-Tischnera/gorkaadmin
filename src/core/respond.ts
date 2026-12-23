import {
  MessageFlags,
  type AnySelectMenuInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type ModalSubmitInteraction,
} from 'discord.js';
import type { Card } from './ui.js';

export type Repliable =
  | ChatInputCommandInteraction<'cached'>
  | ButtonInteraction<'cached'>
  | AnySelectMenuInteraction<'cached'>
  | ModalSubmitInteraction<'cached'>;

/**
 * Odpowiada bez względu na to, czy interakcja była odroczona, czy już ma odpowiedź.
 * Domyślnie widzi ją tylko osoba, która kliknęła. Przy odroczonej interakcji
 * o widoczności decyduje flaga podana w `deferReply`.
 */
export async function respond(interaction: Repliable, message: Card, visibility: 'private' | 'public' = 'private'): Promise<void> {
  const flags = visibility === 'private' ? message.flags | MessageFlags.Ephemeral : message.flags;
  if (interaction.deferred && !interaction.replied) await interaction.editReply(message);
  else if (interaction.replied) await interaction.followUp({ ...message, flags });
  else await interaction.reply({ ...message, flags });
}

/** Discord czeka na odpowiedź 3 sekundy. Wywołaj to przed każdą pracą, która dotyka API. */
export async function deferPrivate(interaction: Repliable): Promise<void> {
  if (!interaction.deferred && !interaction.replied) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
}
