import type {
  AnySelectMenuInteraction,
  AutocompleteInteraction,
  ButtonInteraction,
  ChatInputCommandInteraction,
  Client,
  ModalSubmitInteraction,
  RESTPostAPIChatInputApplicationCommandsJSONBody,
} from 'discord.js';
import type { Db } from '../db/open.js';
import type { SettingsStore } from '../settings/store.js';
import type { Links } from './env.js';
import type { InFlight, KeyedLock } from './lock.js';
import type { Logger } from './log.js';

/** Wszystko, czego funkcje bota potrzebują z zewnątrz. */
export interface AppContext {
  client: Client;
  db: Db;
  settings: SettingsStore;
  log: Logger;
  /** Akcje na tym samym tickecie, kanale albo osobie idą po kolei. Klucze: `ticket:<id>`, `channel:<id>`... */
  locks: KeyedLock;
  inFlight: InFlight;
  /** Serwery, na których bot działa. Interakcje i zdarzenia z innych są ignorowane. */
  guildIds: readonly string[];
  /** Adresy i tokeny do innych projektów Górka Dev. */
  links: Links;
  /** Definicje wszystkich poleceń bota, np. dla /pomoc. */
  commandList: () => readonly RESTPostAPIChatInputApplicationCommandsJSONBody[];
}

export interface Command {
  data: { name: string; toJSON(): RESTPostAPIChatInputApplicationCommandsJSONBody };
  execute(interaction: ChatInputCommandInteraction<'cached'>): Promise<void>;
  autocomplete?(interaction: AutocompleteInteraction<'cached'>): Promise<void>;
}

/** Obsługa przycisku, listy albo formularza. `args` to dane od klienta: sprawdź je, zanim użyjesz. */
export type ComponentHandler<I> = (interaction: I, args: string[]) => Promise<void>;

export interface Job {
  name: string;
  everyMs: number;
  run(): Promise<void>;
}

/** Jedna funkcja bota (tickety, moderacja...). Klucze w `buttons`, `selects` i `modals` to akcje z `customId()`. */
export interface Feature {
  name: string;
  commands?: Command[];
  buttons?: Record<string, ComponentHandler<ButtonInteraction<'cached'>>>;
  selects?: Record<string, ComponentHandler<AnySelectMenuInteraction<'cached'>>>;
  modals?: Record<string, ComponentHandler<ModalSubmitInteraction<'cached'>>>;
  /** Podpina zdarzenia klienta. Używaj `on()` z core/events.ts, żeby błąd nie wywrócił procesu. */
  register?(): void;
  /** Uruchamiane raz po połączeniu z Discordem, np. dokończenie akcji przerwanych restartem. */
  onReady?(): Promise<void>;
  jobs?: Job[];
}

export type FeatureFactory = (ctx: AppContext) => Feature;
