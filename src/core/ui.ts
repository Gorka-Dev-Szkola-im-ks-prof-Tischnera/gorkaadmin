import {
  ActionRowBuilder,
  AttachmentBuilder,
  ContainerBuilder,
  FileBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
  type MessageActionRowComponentBuilder,
} from 'discord.js';
import { truncate } from './text.js';

/** Kolory paska z boku karty. Kolor mówi o wyniku, nie jest ozdobą. */
export const COLORS = {
  brand: 0x8b5cf6,
  success: 0x22c55e,
  warning: 0xf59e0b,
  danger: 0xef4444,
  neutral: 0x64748b,
} as const;

export type Tone = keyof typeof COLORS;
export type Row = ActionRowBuilder<MessageActionRowComponentBuilder>;

export interface CardOptions {
  tone?: Tone;
  title?: string;
  /** Treść w Markdownie. Tekst od użytkowników przepuść najpierw przez `safe()`. */
  body?: string;
  fields?: { name: string; value: string }[];
  footer?: string;
  thumbnailUrl?: string;
  rows?: Row[];
  files?: { name: string; data: Buffer }[];
}

/** Discord liczy wspólny limit znaków dla wszystkich tekstów w wiadomości. */
const MAX_TEXT = 4_000;

/** Jedyny wygląd wiadomości bota: karta z paskiem koloru (Components V2). */
export function card(options: CardOptions) {
  const container = new ContainerBuilder().setAccentColor(COLORS[options.tone ?? 'brand']);
  const header = options.title ? `### ${options.title}` : '';
  const footer = options.footer ? `-# ${options.footer}` : '';
  // Nagłówek i stopka zostają w całości. Jeśli coś się nie mieści, skracamy najpierw treść, potem pola.
  const allFields = (options.fields ?? []).map(({ name, value }) => `**${name}**\n${value}`).join('\n\n');
  const fields = truncate(allFields, MAX_TEXT - header.length - footer.length - 2);
  const room = Math.max(0, MAX_TEXT - header.length - fields.length - footer.length - 2);
  const intro = [header, truncate(options.body ?? '', room)].filter(Boolean).join('\n');

  if (intro && options.thumbnailUrl) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(intro))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(options.thumbnailUrl)),
    );
  } else if (intro) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(intro));
  }
  if (fields) {
    if (intro) container.addSeparatorComponents(new SeparatorBuilder());
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(fields));
  }
  for (const file of options.files ?? []) {
    container.addFileComponents(new FileBuilder().setURL(`attachment://${file.name}`));
  }
  if (options.rows?.length) container.addActionRowComponents(...options.rows);
  if (footer) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(footer));

  return {
    flags: MessageFlags.IsComponentsV2 as const,
    components: [container],
    ...(options.files?.length && {
      files: options.files.map((file) => new AttachmentBuilder(file.data, { name: file.name })),
    }),
  };
}

export type Card = ReturnType<typeof card>;

export const success = (body: string, title?: string) => card({ tone: 'success', body, ...(title && { title }) });
export const failure = (body: string, title?: string) => card({ tone: 'danger', body, ...(title && { title }) });

export function row(...components: MessageActionRowComponentBuilder[]): Row {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(...components);
}
