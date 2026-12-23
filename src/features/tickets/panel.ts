import { RESTJSONErrorCodes, StringSelectMenuBuilder, type Guild, type GuildTextBasedChannel } from 'discord.js';
import { customId } from '../../core/custom-id.js';
import { UserError, isDiscordError, isGone } from '../../core/errors.js';
import { permissionNames } from '../../core/permissions.js';
import { safeLine, slugify } from '../../core/text.js';
import type { AppContext } from '../../core/types.js';
import { card, row, type Card } from '../../core/ui.js';
import { Bindings, General, Tickets } from '../../settings/sections.js';
import { staffRoleFor } from './access.js';
import { createCategory, listCategories, type NewCategory } from './categories.js';

type DefaultCategory = Pick<NewCategory, 'label' | 'emoji' | 'description' | 'questions'>;

const DEFAULTS: DefaultCategory[] = [
  {
    label: 'Pomoc z apką',
    emoji: '🛟',
    description: 'Coś nie działa albo nie wiesz, jak czegoś użyć',
    questions: [
      { label: 'Której apki dotyczy pytanie?', required: true },
      { label: 'Co chcesz zrobić i co się dzieje?', required: true },
    ],
  },
  {
    label: 'Zgłoś błąd',
    emoji: '🐞',
    description: 'Apka robi coś innego, niż powinna',
    questions: [
      { label: 'W której apce jest błąd?', required: true },
      { label: 'Co zrobić, żeby go zobaczyć?', required: true },
      { label: 'Co powinno się stać?', required: true },
      { label: 'Jaki telefon albo przeglądarka?', required: false },
    ],
  },
  {
    label: 'Chcę dołączyć',
    emoji: '👋',
    description: 'Chcesz robić z nami projekty',
    questions: [
      { label: 'Co chcesz robić?', required: true },
      { label: 'Co już umiesz? Może być nic', required: false },
    ],
  },
];

const PRIVATE_MATTER: DefaultCategory = {
  label: 'Sprawa prywatna',
  emoji: '🔒',
  description: 'Trafia do osoby zaufanej, a bot nie robi kopii rozmowy',
  questions: [
    { label: 'Co się dzieje?', required: true },
    { label: 'Jak możemy pomóc?', required: false },
  ],
};

/**
 * Dodaje domyślne kategorie, jeśli serwer nie ma żadnej. Zwraca liczbę dodanych.
 * „Sprawa prywatna” powstaje tylko wtedy, gdy ustawiono rolę osoby zaufanej:
 * bez niej poufne zgłoszenia nie miałyby do kogo trafić.
 */
export function ensureDefaultCategories(ctx: AppContext, guildId: string): number {
  if (listCategories(ctx.db, guildId).length > 0) return 0;
  const { trustedRoleId } = ctx.settings.get(guildId, Bindings);
  const add = (category: DefaultCategory, roleId: string | null) =>
    createCategory(ctx.db, { ...category, guildId, key: slugify(category.label), roleId, confidential: roleId !== null });
  return ctx.db.transaction(() => {
    for (const category of DEFAULTS) add(category, null);
    if (trustedRoleId) add(PRIVATE_MATTER, trustedRoleId);
    return listCategories(ctx.db, guildId).length;
  })();
}

// Przez konstruktor, bo TypeScript zna flagę `v` dopiero od ES2024, a Node 22 już ją ma.
const UNICODE_EMOJI = new RegExp('^\\p{RGI_Emoji}$', 'v');
const CUSTOM_EMOJI = /^<a?:\w{2,32}:(\d{17,20})>$/;

/**
 * Czy Discord przyjmie to emoji na panelu: zwykłe albo własne z tego serwera. Jedno złe emoji
 * odrzuca całą wiadomość. O własne pytamy API, bo pamięć bota bywa spóźniona.
 */
export async function isUsableEmoji(guild: Guild, emoji: string): Promise<boolean> {
  const id = CUSTOM_EMOJI.exec(emoji)?.[1];
  if (!id) return UNICODE_EMOJI.test(emoji);
  try {
    await guild.emojis.fetch(id, { force: true });
    return true;
  } catch (err) {
    if (isDiscordError(err, RESTJSONErrorCodes.UnknownEmoji)) return false;
    throw err;
  }
}

async function buildPanel(ctx: AppContext, guild: Guild): Promise<Card> {
  const { contact } = ctx.settings.get(guild.id, General);
  if (!contact) {
    throw new UserError('Najpierw ustaw kontakt poza Discordem przez `/ustawienia kontakt`. Panel mówi, do kogo iść, gdy ktoś nie chce pisać tutaj.');
  }
  const categories = listCategories(ctx.db, guild.id);
  if (categories.length === 0) throw new UserError('Nie ma żadnej kategorii ticketów. Dodaj ją przez `/tickety dodaj`.');
  const orphan = categories.find((category) => staffRoleFor(ctx, category) === null);
  if (orphan) {
    throw new UserError(`Kategoria „${safeLine(orphan.label)}” nie ma roli obsługi albo ktoś tę rolę usunął, więc nikt nie zobaczyłby ticketów. Ustaw ją przez \`/tickety edytuj\` w opcji \`rola\`.`);
  }

  const options = await Promise.all(
    categories.map(async ({ id, label, description, emoji }) => ({
      value: String(id),
      label,
      ...(description && { description }),
      // Ktoś mógł usunąć emoji z serwera. Panel bez emoji jest lepszy niż brak panelu.
      ...(emoji && (await isUsableEmoji(guild, emoji)) && { emoji }),
    })),
  );
  const list = options.map(({ label, description, emoji }) => `${emoji ? `${emoji} ` : ''}**${safeLine(label)}**${description ? `\n-# ${safeLine(description)}` : ''}`);
  return card({
    title: 'Napisz do nas',
    body: `Wybierz temat z listy i odpowiedz na kilka pytań. Dostaniesz prywatny kanał, w którym porozmawiasz z obsługą.\n\n${list.join('\n')}`,
    rows: [row(new StringSelectMenuBuilder().setCustomId(customId('ticket.open')).setPlaceholder('Wybierz temat').addOptions(options))],
    footer: [
      `Kontakt poza Discordem: ${safeLine(contact)}`,
      'Administratorzy serwera mają techniczną możliwość zobaczenia każdego kanału.',
      'W nagłym wypadku dzwoń pod 112, telefon zaufania dla dzieci i młodzieży: 116 111.',
    ].join('\n-# '),
  });
}

/** false, gdy wiadomości już nie ma. */
async function editPanel(channel: GuildTextBasedChannel, messageId: string, panel: Card): Promise<boolean> {
  try {
    await channel.messages.edit(messageId, panel);
    return true;
  } catch (err) {
    if (isGone(err)) return false;
    throw err;
  }
}

/** Nigdy nie rzuca: panel, którego nie udało się usunąć, dalej działa, więc nie ma czego przerywać. */
async function deletePanel(ctx: AppContext, guild: Guild, channelId: string | null, messageId: string | null): Promise<void> {
  const channel = guild.channels.cache.get(channelId ?? '');
  if (!channel?.isTextBased() || !messageId) return;
  try {
    await channel.messages.delete(messageId);
  } catch (err) {
    if (!isGone(err)) ctx.log.warn({ err, guildId: guild.id }, 'Nie udało się usunąć starego panelu ticketów');
  }
}

/** Wszystkie zmiany panelu idą po kolei, żeby dwie naraz nie wysłały dwóch wiadomości. */
const lockKey = (guild: Guild) => `ticket-panel:${guild.id}`;

/**
 * Wysyła panel na kanał albo odświeża ten, który już tam jest. Panel na innym kanale znika.
 * Rzuca UserError, gdy brakuje kontaktu, kategorii, roli obsługi albo uprawnień bota na kanale.
 */
export async function publishPanel(ctx: AppContext, guild: Guild, channel: GuildTextBasedChannel): Promise<void> {
  await ctx.locks.run(lockKey(guild), async () => {
    const me = await guild.members.fetchMe();
    const missing = channel.permissionsFor(me).missing(['ViewChannel', 'SendMessages']);
    if (missing.length) throw new UserError(`Bot nie może pisać na kanale <#${channel.id}>. Brakuje mu tam uprawnień: ${permissionNames(missing)}.`);

    const panel = await buildPanel(ctx, guild);
    const { panelChannelId, panelMessageId } = ctx.settings.get(guild.id, Tickets);
    if (panelMessageId && panelChannelId === channel.id && (await editPanel(channel, panelMessageId, panel))) return;
    const sent = await channel.send(panel);
    ctx.settings.update(guild.id, Tickets, { panelChannelId: channel.id, panelMessageId: sent.id });
    await deletePanel(ctx, guild, panelChannelId, panelMessageId);
  });
}

/**
 * Odświeża wysłany panel po zmianie kategorii albo kontaktu. false, gdy na serwerze nie ma panelu:
 * nikt go nie wysłał, ktoś go usunął albo zniknęła ostatnia kategoria i nie ma czego wybierać.
 * Rzuca UserError w tych samych sytuacjach co publishPanel, a stary panel wtedy zostaje.
 */
export async function refreshPanel(ctx: AppContext, guild: Guild): Promise<boolean> {
  return ctx.locks.run(lockKey(guild), async () => {
    const { panelChannelId, panelMessageId } = ctx.settings.get(guild.id, Tickets);
    if (!panelMessageId) return false;
    const channel = guild.channels.cache.get(panelChannelId ?? '');
    if (listCategories(ctx.db, guild.id).length === 0) await deletePanel(ctx, guild, panelChannelId, panelMessageId);
    else if (channel?.isTextBased() && (await editPanel(channel, panelMessageId, await buildPanel(ctx, guild)))) return true;
    // Nie wysyłamy go sami od nowa: ktoś mógł usunąć panel celowo.
    ctx.settings.update(guild.id, Tickets, { panelChannelId: null, panelMessageId: null });
    return false;
  });
}
