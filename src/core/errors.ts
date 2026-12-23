import { DiscordAPIError, RESTJSONErrorCodes } from 'discord.js';

/** Błąd, którego treść pokazujemy użytkownikowi wprost. Wszystko inne ląduje w logach. */
export class UserError extends Error {
  override name = 'UserError';
}

export function isDiscordError(error: unknown, ...codes: (number | string)[]): error is DiscordAPIError {
  return error instanceof DiscordAPIError && (codes.length === 0 || codes.includes(error.code));
}

/** „Tego już nie ma”: ktoś usunął kanał, wiadomość, rolę albo wyszedł z serwera. */
export function isGone(error: unknown): boolean {
  return isDiscordError(
    error,
    RESTJSONErrorCodes.UnknownChannel,
    RESTJSONErrorCodes.UnknownMessage,
    RESTJSONErrorCodes.UnknownMember,
    RESTJSONErrorCodes.UnknownRole,
    RESTJSONErrorCodes.UnknownUser,
    RESTJSONErrorCodes.UnknownBan,
  );
}

/** Zamienia błędy Discorda, na które ktoś ma wpływ, na zdanie po polsku. */
export function explainDiscordError(error: unknown): string | undefined {
  if (!(error instanceof DiscordAPIError)) return undefined;
  switch (error.code) {
    case RESTJSONErrorCodes.MissingPermissions:
      return 'Bot nie ma do tego uprawnień. Sprawdź jego rolę: musi mieć potrzebne uprawnienie i stać wyżej niż rola osoby, której dotyczy akcja.';
    case RESTJSONErrorCodes.MissingAccess:
      return 'Bot nie widzi tego kanału. Dodaj mu dostęp w ustawieniach kanału.';
    case RESTJSONErrorCodes.MaximumNumberOfGuildChannelsReached:
      return 'Serwer ma już maksymalną liczbę kanałów (500). Usuń nieużywane i spróbuj ponownie.';
    case RESTJSONErrorCodes.MaximumNumberOfGuildRolesReached:
      return 'Serwer ma już maksymalną liczbę ról (250). Usuń nieużywane i spróbuj ponownie.';
    case RESTJSONErrorCodes.TwoFactorAuthenticationIsRequired:
      return 'Ten serwer wymaga 2FA do moderacji. Właściciel aplikacji bota musi włączyć 2FA na swoim koncie Discorda.';
    case RESTJSONErrorCodes.UnknownChannel:
      return 'Tego kanału już nie ma.';
    case RESTJSONErrorCodes.UnknownMember:
      return 'Tej osoby nie ma na serwerze.';
    case RESTJSONErrorCodes.UnknownRole:
      return 'Tej roli już nie ma.';
    default:
      return undefined;
  }
}
