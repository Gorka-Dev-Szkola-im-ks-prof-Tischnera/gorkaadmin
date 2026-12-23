import { randomBytes } from 'node:crypto';
import { Events, type Interaction, type RESTPostAPIChatInputApplicationCommandsJSONBody } from 'discord.js';
import { parseCustomId } from './custom-id.js';
import { UserError, explainDiscordError, isDiscordError } from './errors.js';
import { on } from './events.js';
import { respond, type Repliable } from './respond.js';
import type { AppContext, Command, ComponentHandler, Feature } from './types.js';
import { failure } from './ui.js';

/** Interakcja wygasła albo ktoś już na nią odpowiedział. Nie ma komu pokazać błędu. */
const INTERACTION_GONE = [10062, 40060];

/** Łączy polecenia, przyciski, listy i formularze wszystkich funkcji i kieruje do nich interakcje. */
export class Router {
  private readonly commands = new Map<string, Command>();
  private readonly components = new Map<string, ComponentHandler<never>>();

  constructor(
    private readonly ctx: AppContext,
    features: readonly Feature[],
  ) {
    for (const feature of features) {
      for (const command of feature.commands ?? []) this.add(this.commands, command.data.name, command);
      for (const kind of ['buttons', 'selects', 'modals'] as const) {
        for (const [action, handler] of Object.entries(feature[kind] ?? {})) {
          this.add(this.components, `${kind}:${action}`, handler as ComponentHandler<never>);
        }
      }
    }
  }

  private add<T>(map: Map<string, T>, key: string, value: T): void {
    if (map.has(key)) throw new Error(`Dwie funkcje obsługują to samo: ${key}`);
    map.set(key, value);
  }

  commandPayloads(): RESTPostAPIChatInputApplicationCommandsJSONBody[] {
    return [...this.commands.values()].map((command) => command.data.toJSON());
  }

  listen(): void {
    on(this.ctx, Events.InteractionCreate, (interaction) => this.handle(interaction));
  }

  async handle(interaction: Interaction): Promise<void> {
    // Polecenia rejestrujemy tylko na wybranych serwerach, ale interakcja z zewnątrz i tak nie może przejść dalej.
    if (!interaction.inCachedGuild() || !this.ctx.guildIds.includes(interaction.guildId)) return;

    if (interaction.isAutocomplete()) {
      try {
        await this.commands.get(interaction.commandName)?.autocomplete?.(interaction);
      } catch (err) {
        this.ctx.log.warn({ err, command: interaction.commandName }, 'Błąd podpowiedzi');
      }
      return;
    }
    if (interaction.isChatInputCommand()) {
      const command = this.commands.get(interaction.commandName);
      await this.guard(interaction, `/${interaction.commandName}`, async () => {
        if (!command) throw new UserError('Nie znam tego polecenia. Administrator powinien odświeżyć listę poleceń bota.');
        await command.execute(interaction);
      });
      return;
    }

    const kind = interaction.isButton() ? 'buttons' : interaction.isAnySelectMenu() ? 'selects' : interaction.isModalSubmit() ? 'modals' : null;
    if (!kind || !('customId' in interaction)) return;
    const component = interaction;
    const parsed = parseCustomId(component.customId);
    if (parsed.status === 'foreign') return;
    const action = parsed.status === 'ok' ? parsed.action : 'outdated';
    await this.guard(component, `${kind}:${action}`, async () => {
      const handler = parsed.status === 'ok' ? this.components.get(`${kind}:${parsed.action}`) : undefined;
      if (!handler || parsed.status !== 'ok') {
        throw new UserError('Ten przycisk pochodzi ze starszej wersji bota. Poproś administrację o wysłanie panelu od nowa.');
      }
      await handler(component as never, parsed.args);
    });
  }

  /** Wspólna obsługa błędów: użytkownik dostaje zdanie po polsku, szczegóły idą do logów. */
  private async guard(interaction: Repliable, action: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (err) {
      if (isDiscordError(err, ...INTERACTION_GONE)) {
        this.ctx.log.warn({ action }, 'Interakcja wygasła, zanim bot odpowiedział');
        return;
      }
      let text = err instanceof UserError ? err.message : explainDiscordError(err);
      if (!(err instanceof UserError)) {
        const id = randomBytes(4).toString('hex');
        this.ctx.log.error({ err, errorId: id, action, guildId: interaction.guildId }, 'Błąd interakcji');
        text ??= `Coś poszło nie tak po stronie bota. Podaj administracji kod \`${id}\`.`;
      }
      try {
        await respond(interaction, failure(text ?? 'Coś poszło nie tak.'));
      } catch (replyError) {
        this.ctx.log.warn({ err: replyError, action }, 'Nie udało się pokazać błędu');
      }
    }
  }
}
