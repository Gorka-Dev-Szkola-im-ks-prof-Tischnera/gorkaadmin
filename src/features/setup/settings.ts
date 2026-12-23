import {
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type SlashCommandSubcommandBuilder,
} from 'discord.js';
import { z } from 'zod';
import { customId } from '../../core/custom-id.js';
import { UserError } from '../../core/errors.js';
import { explainJournal, journalChannel } from '../../core/journal.js';
import { assertCanGrantRole, requireBotInChannel, requireChannelPermission, requirePermission } from '../../core/permissions.js';
import { deferPrivate, respond } from '../../core/respond.js';
import { clean, plural, safeLine } from '../../core/text.js';
import type { AppContext, Command } from '../../core/types.js';
import { card, row, success, type CardOptions } from '../../core/ui.js';
import { Bindings, EventLog, GameNews, General, Retention, Tickets } from '../../settings/sections.js';
import { unsafeReason } from '../community/guards.js';
import { listCategories, resyncDefaultRoleTickets } from '../tickets/categories.js';
import { refreshPanel } from '../tickets/panel.js';
import { botCanUse, everyoneSees, LOGS, PANEL_CHANNEL, ROLES, TICKET_PARENT } from './blueprint.js';
import { readyPanelChannel, sendPanel } from './panel.js';
import { explainFailure } from './plan.js';

type Interaction = ChatInputCommandInteraction<'cached'>;

const EVENTS = [
  { choice: 'czlonkowie', key: 'members', name: 'wejścia i wyjścia członków' },
  { choice: 'moderacja', key: 'moderation', name: 'kary i usunięte wiadomości' },
  { choice: 'serwer', key: 'server', name: 'zmiany kanałów, ról i ustawień' },
] as const;

/** Liczby, które można zmienić. Zakresy bierzemy ze schematu, żeby polecenie i baza nie miały różnych. */
const TICKET_NUMBERS = [
  { option: 'limit', key: 'maxPerUser', about: 'Ile ticketów naraz może mieć jedna osoba' },
  { option: 'cisza-godziny', key: 'inactivityHours', about: 'Po ilu godzinach ciszy autora bot przypomina, 0 wyłącza' },
  { option: 'przypomnienie-godziny', key: 'graceHours', about: 'Ile godzin po przypomnieniu bot zamyka ticket' },
  { option: 'usuniecie-godziny', key: 'deleteAfterHours', about: 'Ile godzin po zamknięciu bot usuwa kanał' },
  { option: 'odstep-sekundy', key: 'cooldownSeconds', about: 'Ile sekund trzeba czekać przed następnym ticketem' },
] as const;
const RETENTION_NUMBERS = [
  { option: 'tickety-dni', key: 'ticketDays', about: 'Ile dni trzymać tickety i transkrypty' },
  { option: 'sprawy-dni', key: 'caseDays', about: 'Ile dni trzymać ostrzeżenia i kary' },
  { option: 'zdarzenia-dni', key: 'eventDays', about: 'Ile dni trzymać dziennik zdarzeń' },
] as const;

type NumberOption = { option: string; key: string; about: string };

function numberOptions(sub: SlashCommandSubcommandBuilder, schema: z.ZodType, numbers: readonly NumberOption[]): SlashCommandSubcommandBuilder {
  const { properties = {} } = z.toJSONSchema(schema);
  for (const { option, key, about } of numbers) {
    const { minimum = 0, maximum = 0 } = properties[key] as z.core.JSONSchema.BaseSchema;
    sub.addIntegerOption((builder) => builder.setName(option).setDescription(`${about} (${minimum}-${maximum})`).setMinValue(minimum).setMaxValue(maximum));
  }
  return sub;
}

const choices = (items: readonly { choice: string }[]) => items.map(({ choice }) => ({ name: choice, value: choice }));

const data = new SlashCommandBuilder()
  .setName('ustawienia')
  .setDescription('Role, kanały i zasady działania bota')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) => sub.setName('pokaz').setDescription('Pokaż wszystkie ustawienia'))
  .addSubcommand((sub) =>
    sub
      .setName('kanal')
      .setDescription('Wybierz prywatny kanał na dziennik')
      .addStringOption((option) => option.setName('rodzaj').setDescription('Co bot ma tam wysyłać').setRequired(true).addChoices(choices(LOGS)))
      .addChannelOption((option) => option.setName('kanal').setDescription('Kanał, którego nie widzą zwykli członkowie').setRequired(true).addChannelTypes(ChannelType.GuildText)),
  )
  .addSubcommand((sub) =>
    sub
      .setName('rola')
      .setDescription('Wskaż rolę obsługi serwera')
      .addStringOption((option) => option.setName('rodzaj').setDescription('Za co odpowiada ta rola').setRequired(true).addChoices(choices(ROLES)))
      .addRoleOption((option) => option.setName('rola').setDescription('Rola niższa niż Twoja').setRequired(true)),
  )
  .addSubcommand((sub) =>
    sub
      .setName('kontakt')
      .setDescription('Ustaw, do kogo iść poza Discordem, np. z odwołaniem')
      .addStringOption((option) => option.setName('tekst').setDescription('Na przykład: pani Kowalska, sala 12').setRequired(true).setMaxLength(200)),
  )
  .addSubcommand((sub) =>
    sub
      .setName('zdarzenia')
      .setDescription('Włącz albo wyłącz część dziennika zdarzeń')
      .addStringOption((option) => option.setName('rodzaj').setDescription('Która część dziennika').setRequired(true).addChoices(choices(EVENTS)))
      .addBooleanOption((option) => option.setName('wlaczone').setDescription('Czy bot ma to zapisywać').setRequired(true)),
  )
  .addSubcommand((sub) =>
    sub
      .setName('weryfikacja')
      .setDescription('Wybierz rolę za potwierdzone konto szkolne')
      .addRoleOption((option) => option.setName('rola').setDescription('Rola bez dodatkowych uprawnień. Puste pole wyłącza weryfikację')),
  )
  .addSubcommand((sub) =>
    sub
      .setName('gra')
      .setDescription('Wybierz kanał na wpisy o GórkaGuesserze')
      .addChannelOption((option) => option.setName('kanal').setDescription('Puste pole wyłącza wpisy').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)),
  )
  .addSubcommand((sub) => numberOptions(sub.setName('tickety').setDescription('Zmień limity i terminy ticketów'), Tickets.schema, TICKET_NUMBERS))
  .addSubcommand((sub) => numberOptions(sub.setName('dane').setDescription('Zmień, jak długo bot trzyma dane'), Retention.schema, RETENTION_NUMBERS));

/** Polecenie `/ustawienia` i przycisk, który po ustawieniu kontaktu wysyła panel ticketów. */
export function createSettings(ctx: AppContext) {
  async function show(interaction: Interaction): Promise<void> {
    const { guild } = interaction;
    const bindings = ctx.settings.get(guild.id, Bindings);
    const events = ctx.settings.get(guild.id, EventLog);
    const { contact } = ctx.settings.get(guild.id, General);
    const role = (id: string | null) => (!id ? 'nie ustawiono' : guild.roles.cache.has(id) ? `<@&${id}>` : 'rola usunięta');
    const channel = (id: string | null) => (!id ? 'nie ustawiono' : guild.channels.cache.has(id) ? `<#${id}>` : 'kanał usunięty');
    await respond(
      interaction,
      card({
        title: 'Ustawienia bota',
        fields: [
          { name: 'Role', value: [...ROLES.map(({ key, name }) => `${name}: ${role(bindings[key])}`), `Potwierdzone konto szkolne: ${role(bindings.verifiedRoleId)}`].join('\n') },
          { name: 'Kanały', value: [TICKET_PARENT, PANEL_CHANNEL, ...LOGS].map(({ key, name }) => `${name}: ${channel(bindings[key])}`).concat(`GórkaGuesser: ${channel(ctx.settings.get(guild.id, GameNews).channelId)}`).join('\n') },
          { name: 'Kontakt poza Discordem', value: contact ? safeLine(contact) : 'nie ustawiono' },
          { name: 'Dziennik zdarzeń', value: EVENTS.map(({ key, name }) => `${name}: ${events[key] ? 'włączone' : 'wyłączone'}`).join('\n') },
          { name: 'Tickety', value: describe(TICKET_NUMBERS, ctx.settings.get(guild.id, Tickets)) },
          { name: 'Dane', value: describe(RETENTION_NUMBERS, ctx.settings.get(guild.id, Retention)) },
        ],
        footer: 'Zmienisz to przez /ustawienia. Czy wszystko działa, sprawdzisz przez /konfiguracja sprawdz.',
      }),
    );
  }

  async function setChannel(interaction: Interaction): Promise<void> {
    const { guild, member, options } = interaction;
    const spec = LOGS.find(({ choice }) => choice === options.getString('rodzaj', true));
    const channel = guild.channels.cache.get(options.getChannel('kanal', true, [ChannelType.GuildText]).id);
    if (!spec || !channel) throw new UserError('Nie ma takiego kanału. Wybierz go z listy.');
    if (!botCanUse(channel)) throw new UserError(`Bot nie może pisać na kanale <#${channel.id}>. Pozwól mu tam wyświetlać kanał, pisać i załączać pliki, a potem spróbuj ponownie.`);
    if (everyoneSees(channel)) {
      throw new UserError(`Kanał <#${channel.id}> widzą wszyscy, a trafią tam informacje o konkretnych osobach. Ukryj go przed zwykłymi członkami i spróbuj ponownie.`);
    }
    // Kto przestawia dziennik, ten wybiera, kto go czyta. Nie może więc w ten sposób dostać się do cudzych rozmów.
    if (spec.choice === 'transkrypty') requirePermission(member, 'Administrator');
    const current = guild.channels.cache.get(ctx.settings.get(guild.id, Bindings)[spec.key] ?? '');
    if (current) requireChannelPermission(member, current);
    ctx.settings.update(guild.id, Bindings, { [spec.key]: channel.id });
    await respond(interaction, success(`Od teraz na kanał <#${channel.id}> bot wysyła: ${spec.about}. Sprawdź, czy widzą go tylko właściwe osoby.`));
  }

  async function setRole(interaction: Interaction): Promise<void> {
    const { guild, member, options } = interaction;
    const spec = ROLES.find(({ choice }) => choice === options.getString('rodzaj', true));
    const role = options.getRole('rola', true);
    if (!spec) throw new UserError('Nie ma takiego rodzaju roli. Wybierz go z listy.');
    if (role.id === guild.id) throw new UserError('Rolę @everyone mają wszyscy, więc nie może być rolą obsługi. Wybierz inną.');
    if (role.managed) throw new UserError(`Rolą <@&${role.id}> zarządza Discord albo inny bot. Wybierz zwykłą rolę.`);
    // Obie te role otwierają także tickety, które już istnieją.
    if (spec.choice !== 'moderator') requirePermission(member, 'Administrator');
    if (guild.ownerId !== member.id && member.roles.highest.comparePositionTo(role) <= 0) {
      throw new UserError(`Rola <@&${role.id}> stoi co najmniej tak wysoko jak Twoja. Może ją wskazać tylko ktoś z wyższą rolą.`);
    }
    const { ticketRoleId, trustedRoleId } = ctx.settings.get(guild.id, Bindings);
    if ((spec.choice === 'zaufana' && role.id === ticketRoleId) || (spec.choice === 'obsluga-ticketow' && role.id === trustedRoleId)) {
      throw new UserError('Obsługa ticketów i osoba zaufana muszą mieć osobne role. Inaczej poufne sprawy czytałaby cała obsługa.');
    }

    const bindings = ctx.settings.update(guild.id, Bindings, { [spec.key]: role.id });
    if (spec.choice === 'obsluga-ticketow' && role.id !== ticketRoleId) resyncDefaultRoleTickets(ctx.db, guild.id);
    const hasChannels = [TICKET_PARENT, PANEL_CHANNEL, ...LOGS].every(({ key }) => bindings[key]);
    const notes = [
      `„${spec.name}” to teraz rola <@&${role.id}>.`,
      hasChannels ? 'Uprawnień kanałów dziennika nie zmieniam. Jeśli ta rola ma je widzieć, dodaj ją w ich ustawieniach.' : 'Brakuje jeszcze kanałów. Załóż je przez `/konfiguracja start`.',
    ];
    if (spec.choice === 'obsluga-ticketow') notes.push('Otwarte tickety przejdą na nową rolę w ciągu kilku minut.');
    if (spec.choice === 'zaufana' && listCategories(ctx.db, guild.id).some((category) => category.confidential && category.roleId !== role.id)) {
      notes.push('Poufne kategorie ticketów dalej mają poprzednią rolę. Zmień ją przez `/tickety edytuj`.');
    }
    await respond(interaction, success(notes.join('\n\n')));
  }

  async function setVerification(interaction: Interaction): Promise<void> {
    const { guild, member } = interaction;
    const role = interaction.options.getRole('rola');
    if (role) {
      assertCanGrantRole(member, role);
      const problem = unsafeReason(ctx, role);
      if (problem) throw new UserError(`${problem} Wybierz zwykłą rolę bez dodatkowych uprawnień.`);
    } else requirePermission(member, 'ManageRoles');
    ctx.settings.update(guild.id, Bindings, { verifiedRoleId: role?.id ?? null });
    if (!role) return respond(interaction, success('Weryfikacja jest wyłączona. Kto ma już rolę, ten ją zachowa.'));
    const { GORKAAPI_CLIENT_ID, GORKAAPI_CLIENT_SECRET } = ctx.links;
    const ready = GORKAAPI_CLIENT_ID && GORKAAPI_CLIENT_SECRET;
    const saved = `Kto potwierdzi konto szkolne przez \`/weryfikacja\`, dostanie rolę <@&${role.id}>.`;
    await respond(interaction, ready ? success(saved) : card({ tone: 'warning', body: `${saved}\n\nWeryfikacja jeszcze nie działa, bo na hostingu brakuje GORKAAPI_CLIENT_ID i GORKAAPI_CLIENT_SECRET.` }));
  }

  async function setGameChannel(interaction: Interaction): Promise<void> {
    const { guild, member, options } = interaction;
    const channel = guild.channels.cache.get(options.getChannel('kanal')?.id ?? '');
    if (channel) {
      requireChannelPermission(member, channel, 'SendMessages');
      requireBotInChannel(channel, 'SendMessages');
    }
    ctx.settings.update(guild.id, GameNews, { channelId: channel?.id ?? null });
    await respond(interaction, success(channel ? `Na kanał <#${channel.id}> trafi odliczanie do premiery GórkaGuessera, a potem codzienna układanka.` : 'Bot nie wysyła już wpisów o GórkaGuesserze.'));
  }

  async function setContact(interaction: Interaction): Promise<void> {
    const { guild } = interaction;
    const contact = clean(interaction.options.getString('tekst', true), 200).replace(/\s+/g, ' ');
    if (!contact) throw new UserError('Kontakt jest pusty. Wpisz osobę i miejsce, np. „pani Kowalska, sala 12”.');
    await deferPrivate(interaction);
    ctx.settings.update(guild.id, General, { contact });
    // Kontakt jest już zapisany, więc kłopot z panelem to tylko uwaga, a nie błąd całego polecenia.
    let panel: CardOptions;
    try {
      if (await refreshPanel(ctx, guild)) panel = { tone: 'success', body: 'Panel ticketów już go pokazuje.' };
      else {
        const button = new ButtonBuilder().setCustomId(customId('setup.panel')).setLabel('Wyślij panel').setStyle(ButtonStyle.Primary);
        panel = { tone: 'success', body: `Mogę teraz wysłać panel ticketów na kanał <#${readyPanelChannel(ctx, guild).id}>.`, rows: [row(button)] };
      }
    } catch (err) {
      panel = { tone: 'warning', body: `Panel ticketów nie jest jeszcze gotowy. ${explainFailure(ctx, guild, err)}` };
    }
    await respond(interaction, card({ ...panel, body: `Zapisany kontakt poza Discordem: ${safeLine(contact)}\n\n${panel.body}` }));
  }

  async function setEvents(interaction: Interaction): Promise<void> {
    const { guild, options } = interaction;
    const group = EVENTS.find(({ choice }) => choice === options.getString('rodzaj', true));
    if (!group) throw new UserError('Nie ma takiej części dziennika. Wybierz ją z listy.');
    const enabled = options.getBoolean('wlaczone', true);
    ctx.settings.update(guild.id, EventLog, { [group.key]: enabled });
    if (!enabled) return respond(interaction, success(`Dziennik zdarzeń nie zapisuje już: ${group.name}.`));

    const days = plural(ctx.settings.get(guild.id, Retention).eventDays, 'dniu', 'dniach', 'dniach');
    const what =
      group.key === 'members'
        ? `Dziennik zapisze każdą osobę, która wejdzie na serwer albo z niego wyjdzie, i zaznaczy konta młodsze niż tydzień. Wpisy znikną po ${days}.`
        : `Dziennik zapisuje teraz: ${group.name}. Wpisy znikną po ${days}.`;
    const channel = journalChannel(ctx, guild, 'event');
    await respond(interaction, 'ok' in channel ? card({ tone: 'warning', body: `${what}\n\nNa razie nic nie trafi do dziennika. ${explainJournal(channel)}` }) : success(what));
  }

  async function setNumbers(interaction: Interaction, section: typeof Tickets | typeof Retention, numbers: readonly NumberOption[], note: string): Promise<void> {
    const changes = numbers.flatMap(({ option, key }) => {
      const value = interaction.options.getInteger(option);
      return value === null ? [] : [[key, value] as const];
    });
    if (!changes.length) throw new UserError('Podaj co najmniej jedną opcję do zmiany. Obecne wartości pokaże `/ustawienia pokaz`.');
    const saved = ctx.settings.update<object>(interaction.guildId, section, Object.fromEntries(changes));
    await respond(interaction, success(`${describe(numbers, saved)}\n\n${note}`, 'Zapisane'));
  }

  const command: Command = {
    data,
    async execute(interaction) {
      requirePermission(interaction.member, 'ManageGuild');
      switch (interaction.options.getSubcommand()) {
        case 'pokaz':
          return show(interaction);
        case 'kanal':
          return setChannel(interaction);
        case 'rola':
          return setRole(interaction);
        case 'kontakt':
          return setContact(interaction);
        case 'weryfikacja':
          return setVerification(interaction);
        case 'gra':
          return setGameChannel(interaction);
        case 'zdarzenia':
          return setEvents(interaction);
        case 'tickety':
          return setNumbers(interaction, Tickets, TICKET_NUMBERS, 'Zmiana działa od razu.');
        case 'dane':
          return setNumbers(interaction, Retention, RETENTION_NUMBERS, 'Krótszy czas dotyczy też wpisów, które już są: te po terminie bot usunie przy najbliższym sprzątaniu. Dłuższy czas w dziennikach dotyczy tylko nowych wpisów.');
      }
    },
  };

  async function publish(interaction: ButtonInteraction<'cached'>): Promise<void> {
    requirePermission(interaction.member, 'ManageGuild');
    await interaction.deferUpdate();
    const channel = await sendPanel(ctx, interaction.guild);
    await interaction.editReply(success(`Panel ticketów jest na kanale <#${channel.id}>.`));
  }

  return { command, publish };
}

const describe = (numbers: readonly NumberOption[], values: object) =>
  numbers.map(({ key, about }) => `${about}: **${String((values as Record<string, unknown>)[key])}**`).join('\n');
