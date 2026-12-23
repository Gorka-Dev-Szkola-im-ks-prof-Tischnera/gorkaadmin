import { RESTJSONErrorCodes, type User } from 'discord.js';
import { isDiscordError } from './errors.js';
import type { AppContext } from './types.js';
import type { Card } from './ui.js';

export type DmState = 'sent' | 'blocked' | 'error';

const PATIENCE = 5_000;

/**
 * Wysyła prywatną wiadomość i nigdy nie rzuca: zamknięte DM-y nie mogą zatrzymać kary ani ticketu.
 * Czeka najwyżej 5 sekund, bo discord.js potrafi ponawiać próby przez minutę.
 */
export async function sendDm(ctx: AppContext, user: User, message: Card): Promise<DmState> {
  let timer: NodeJS.Timeout | undefined;
  const attempt = user.send(message).then(
    (): DmState => 'sent',
    (err: unknown): DmState => {
      if (isDiscordError(err, RESTJSONErrorCodes.CannotSendMessagesToThisUser, RESTJSONErrorCodes.CannotSendMessagesToThisUserDueToHavingNoMutualGuilds)) return 'blocked';
      ctx.log.warn({ err }, 'Nie udało się wysłać DM-a');
      return 'error';
    },
  );
  const patience = new Promise<DmState>((resolve) => {
    timer = setTimeout(() => resolve('error'), PATIENCE);
  });
  try {
    return await Promise.race([attempt, patience]);
  } finally {
    clearTimeout(timer);
  }
}
