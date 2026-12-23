/** Sprawdza wiadomości i formularze tak jak API Discorda, żeby test padł tam, gdzie padłby prawdziwy bot. */
import { ComponentType as C } from 'discord.js';

export interface RawComponent {
  type: number;
  custom_id?: string;
  label?: string;
  style?: number;
  url?: string;
  disabled?: boolean;
  content?: string;
  title?: string;
  description?: string;
  placeholder?: string;
  value?: string;
  required?: boolean;
  min_length?: number;
  max_length?: number;
  min_values?: number;
  max_values?: number;
  options?: { label: string; value: string; description?: string; default?: boolean; emoji?: { id?: string; name?: string } }[];
  components?: RawComponent[];
  component?: RawComponent;
  accessory?: RawComponent;
  file?: { url: string };
  accent_color?: number;
}

export interface RawMessageBody {
  content?: string | null;
  embeds?: unknown[];
  components?: RawComponent[];
  flags?: number;
  allowed_mentions?: { parse?: string[]; users?: string[]; roles?: string[] };
  attachments?: { id: string | number; filename?: string }[];
}

export interface RawModal {
  custom_id: string;
  title: string;
  components: RawComponent[];
}

export const V2 = 1 << 15;
export const EPHEMERAL = 1 << 6;
const SELECTS: number[] = [C.StringSelect, C.UserSelect, C.RoleSelect, C.MentionableSelect, C.ChannelSelect];

export function* walk(components: RawComponent[] | undefined): Generator<RawComponent> {
  for (const component of components ?? []) {
    yield component;
    yield* walk(component.components);
    if (component.component) yield* walk([component.component]);
    if (component.accessory) yield* walk([component.accessory]);
  }
}

function length(problems: string[], where: string, text: string | undefined, min: number, max: number): void {
  const size = text?.length ?? 0;
  if (size < min || size > max) problems.push(`${where}: długość ${size}, dozwolone ${min}-${max}`);
}

function checkInteractive(problems: string[], component: RawComponent, seen: Set<string>): void {
  const { type } = component;
  if (component.custom_id !== undefined) {
    length(problems, 'custom_id', component.custom_id, 1, 100);
    if (seen.has(component.custom_id)) problems.push(`powtórzone custom_id ${component.custom_id}`);
    seen.add(component.custom_id);
  }
  if (type === C.Button) {
    if (component.label !== undefined) length(problems, 'przycisk', component.label, 1, 80);
    if (component.style === 5 ? !component.url : !component.custom_id) problems.push('przycisk bez url albo custom_id');
  }
  if (component.placeholder !== undefined) length(problems, 'placeholder', component.placeholder, 0, type === C.TextInput ? 100 : 150);
  if (SELECTS.includes(type)) {
    const max = component.max_values ?? 1;
    if (max > 25 || (component.min_values ?? 1) > max) problems.push('lista: złe min_values/max_values');
  }
  if (type === C.StringSelect) {
    const options = component.options ?? [];
    if (options.length < 1 || options.length > 25) problems.push(`lista ma ${options.length} opcji, dozwolone 1-25`);
    if ((component.max_values ?? 1) > options.length) problems.push('max_values większe niż liczba opcji');
    if (new Set(options.map((option) => option.value)).size !== options.length) problems.push('powtórzone wartości na liście');
    for (const option of options) {
      length(problems, 'opcja', option.label, 1, 100);
      length(problems, 'wartość opcji', option.value, 1, 100);
      if (option.description !== undefined) length(problems, 'opis opcji', option.description, 1, 100);
    }
  }
}

export function validateMessage(body: RawMessageBody, fileNames: string[], isV2: boolean): string[] {
  const problems: string[] = [];
  const all = [...walk(body.components)];
  const seen = new Set<string>();
  for (const component of all) {
    checkInteractive(problems, component, seen);
    if (component.type === C.ActionRow) {
      const kids = component.components ?? [];
      const buttons = kids.filter((kid) => kid.type === C.Button).length;
      const selects = kids.filter((kid) => SELECTS.includes(kid.type)).length;
      if (kids.length === 0 || buttons > 5 || selects > 1 || (buttons > 0 && selects > 0)) problems.push('zły wiersz przycisków');
    }
    if (component.type === C.Section) {
      const texts = component.components?.length ?? 0;
      if (texts < 1 || texts > 3 || !component.accessory) problems.push('sekcja potrzebuje 1-3 tekstów i dodatku');
    }
    if (component.type === C.TextDisplay && !component.content?.trim()) problems.push('pusty tekst');
    if (component.type === C.File) {
      const name = component.file?.url.replace('attachment://', '');
      if (!name || !fileNames.includes(name)) problems.push(`komponent pliku wskazuje na nieistniejący załącznik ${name}`);
    }
    if (component.type === C.Container && !component.components?.length) problems.push('pusty kontener');
  }
  if (isV2) {
    if (body.content || body.embeds?.length) problems.push('Components V2 nie łączy się z content ani embeds');
    if (all.length > 40) problems.push(`${all.length} komponentów, limit to 40`);
    const text = all.reduce((sum, component) => sum + (component.type === C.TextDisplay ? (component.content?.length ?? 0) : 0), 0);
    if (text > 4_000) problems.push(`${text} znaków tekstu, limit to 4000`);
  } else {
    if ((body.content?.length ?? 0) > 2_000) problems.push('content dłuższy niż 2000 znaków');
    if (all.some((component) => component.type >= C.Section && component.type <= C.Container)) problems.push('komponenty V2 bez flagi IsComponentsV2');
    if ((body.components?.length ?? 0) > 5) problems.push('więcej niż 5 wierszy');
  }
  return problems;
}

export function validateModal(modal: RawModal): string[] {
  const problems: string[] = [];
  length(problems, 'tytuł formularza', modal.title, 1, 45);
  length(problems, 'custom_id formularza', modal.custom_id, 1, 100);
  if (modal.components.length < 1 || modal.components.length > 5) problems.push(`formularz ma ${modal.components.length} pól, dozwolone 1-5`);
  const seen = new Set<string>();
  for (const label of modal.components) {
    if (label.type === C.TextDisplay) continue;
    if (label.type !== C.Label || !label.component) {
      problems.push('pole formularza musi być w etykiecie (Label)');
      continue;
    }
    length(problems, 'etykieta', label.label, 1, 45);
    if (label.description !== undefined) length(problems, 'opis pola', label.description, 1, 100);
    checkInteractive(problems, label.component, seen);
    const { min_length: min = 0, max_length: max = 4_000, value } = label.component;
    if (min < 0 || max < 1 || max > 4_000 || min > max) problems.push('złe min_length/max_length');
    if (value !== undefined && (value.length > max || value.length < min)) problems.push('wartość domyślna nie mieści się w limitach');
  }
  return problems;
}

interface RawOption {
  type: number;
  name: string;
  description: string;
  required?: boolean;
  options?: RawOption[];
  choices?: { name: string; value: string | number }[];
}

export function validateCommand(command: { name: string; description?: string; options?: RawOption[] }): string[] {
  const problems: string[] = [];
  let characters = 0;
  const check = (item: { name: string; description?: string; options?: RawOption[]; choices?: { name: string }[] }, path: string) => {
    if (!/^[-_'\p{L}\p{N}]{1,32}$/u.test(item.name) || item.name !== item.name.toLowerCase()) problems.push(`${path}: zła nazwa`);
    length(problems, `${path}: opis`, item.description, 1, 100);
    characters += item.name.length + (item.description?.length ?? 0);
    const options = item.options ?? [];
    if (options.length > 25 || (item.choices?.length ?? 0) > 25) problems.push(`${path}: ponad 25 opcji`);
    const firstOptional = options.findIndex((option) => option.type > 2 && !option.required);
    if (firstOptional >= 0 && options.slice(firstOptional).some((option) => option.required)) problems.push(`${path}: wymagana opcja po opcjonalnej`);
    if (new Set(options.map((option) => option.name)).size !== options.length) problems.push(`${path}: powtórzona nazwa opcji`);
    for (const option of options) check(option, `${path} ${option.name}`);
  };
  check(command, `/${command.name}`);
  if (characters > 8_000) problems.push(`/${command.name}: ponad 8000 znaków`);
  return problems;
}
