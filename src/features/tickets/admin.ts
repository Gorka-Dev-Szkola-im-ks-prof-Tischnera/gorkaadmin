import {
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  InteractionContextType,
  LabelBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Guild,
  type GuildMember,
  type ModalSubmitInteraction,
  type SlashCommandSubcommandBuilder,
} from 'discord.js';
import { customId } from '../../core/custom-id.js';
import { UserError, explainDiscordError } from '../../core/errors.js';
import { requireChannelPermission, requirePermission } from '../../core/permissions.js';
import { deferPrivate, respond } from '../../core/respond.js';
import { clean, safeLine, slugify } from '../../core/text.js';
import type { AppContext, Feature } from '../../core/types.js';
import { card, row, success } from '../../core/ui.js';
import { Bindings } from '../../settings/sections.js';
import { hasOwnReaders, staffRoleFor } from './access.js';
import { createBlockCommand } from './blocks.js';
import {
  MAX_CATEGORIES,
  MAX_QUESTIONS,
  archiveCategory,
  createCategory,
  findCategory,
  getCategory,
  listCategories,
  updateCategory,
  type Category,
  type CategoryPatch,
  type Question,
} from './categories.js';
import { isUsableEmoji, publishPanel, refreshPanel } from './panel.js';

type SlashCommand = ChatInputCommandInteraction<'cached'>;

const MAX_LABEL = 45;
const MAX_DESCRIPTION = 100;
const OPTIONAL = '(opcjonalne)';
/** Tyle kategorii na pewno mieści się na jednej karcie razem z pytaniami. */
const PER_CARD = 6;

const categoryOption = (sub: SlashCommandSubcommandBuilder) =>
  sub.addStringOption((option) => option.setName('kategoria').setDescription('Wybierz z podpowiedzi').setRequired(true).setAutocomplete(true));

const detailOptions = (sub: SlashCommandSubcommandBuilder, isNew: boolean) =>
  sub
    .addStringOption((option) => option.setName('nazwa').setDescription('Krótka nazwa, np. „Zgłoś błąd”').setRequired(isNew).setMaxLength(MAX_LABEL))
    .addStringOption((option) => option.setName('opis').setDescription('Jedno zdanie, które pokaże się na panelu').setMaxLength(MAX_DESCRIPTION))
    .addStringOption((option) => option.setName('emoji').setDescription('Zwykłe emoji albo własne z tego serwera'))
    .addRoleOption((option) => option.setName('rola').setDescription('Kto obsługuje te tickety, domyślnie zwykła obsługa'));

const data = new SlashCommandBuilder()
  .setName('tickety')
  .setDescription('Panel ticketów i jego kategorie')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub
      .setName('panel')
      .setDescription('Wyślij panel ticketów albo przenieś go na inny kanał')
      .addChannelOption((option) => option.setName('kanal').setDescription('Domyślnie kanał z ustawień serwera').addChannelTypes(ChannelType.GuildText)),
  )
  .addSubcommand((sub) => sub.setName('kategorie').setDescription('Pokaż kategorie, ich role i pytania'))
  .addSubcommand((sub) =>
    detailOptions(sub.setName('dodaj').setDescription('Dodaj kategorię ticketów'), true).addBooleanOption((option) =>
      option.setName('poufna').setDescription('Widzi ją tylko podana rola i administratorzy, a bot nie robi kopii rozmowy'),
    ),
  )
  .addSubcommand((sub) => detailOptions(categoryOption(sub.setName('edytuj').setDescription('Zmień nazwę, opis, emoji albo rolę kategorii')), false))
  .addSubcommand((sub) => categoryOption(sub.setName('usun').setDescription('Usuń kategorię z panelu')))
  .addSubcommand((sub) => categoryOption(sub.setName('pytania').setDescription('Zmień pytania, na które odpowiada autor ticketu')));

/** Jedno pytanie w linii. „(opcjonalne)” na końcu znaczy, że odpowiedź można pominąć. */
function parseQuestions(text: string): Question[] {
  const lines = clean(text).split('\n').map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) throw new UserError('Wpisz co najmniej jedno pytanie.');
  if (lines.length > MAX_QUESTIONS) throw new UserError(`Pytań może być najwyżej ${MAX_QUESTIONS}, a w formularzu jest ${lines.length}. Każda linia to osobne pytanie.`);
  return lines.map((line) => {
    const required = !line.toLowerCase().endsWith(OPTIONAL);
    const label = required ? line : line.slice(0, -OPTIONAL.length).trim();
    if (!label) throw new UserError(`Przed „${OPTIONAL}” brakuje treści pytania.`);
    if (label.length > MAX_LABEL) throw new UserError(`Pytanie „${safeLine(label)}” ma ${label.length} znaków, a Discord pozwala na ${MAX_LABEL}. Skróć je i spróbuj ponownie.`);
    return { label, required };
  });
}

const questionLine = ({ label, required }: Question) => (required ? label : `${label} ${OPTIONAL}`);

/** Polecenia /tickety i /blokada-ticketow dla administracji: panel, kategorie, pytania, blokady. */
export function createTicketAdmin(ctx: AppContext): Pick<Feature, 'commands' | 'buttons' | 'selects' | 'modals'> {
  /** Od kategorii poufnej zależy, kto przeczyta najbardziej wrażliwe sprawy, więc „Zarządzanie serwerem” tu nie wystarcza. */
  function requireAdministrator(member: GuildMember): void {
    if (!member.permissions.has(PermissionFlagsBits.Administrator)) throw new UserError('Kategorie poufne może dodawać i zmieniać tylko administrator serwera.');
  }

  function requireOwnRole(guildId: string, roleId: string | null | undefined): void {
    if (!roleId || roleId === ctx.settings.get(guildId, Bindings).ticketRoleId) {
      throw new UserError('Kategoria poufna potrzebuje osobnej roli, innej niż zwykła obsługa ticketów. Podaj ją w opcji `rola`.');
    }
  }

  /** Podpowiedzi to tylko podpowiedzi: można wpisać cokolwiek, więc szukamy od nowa. Pasuje też wpisana ręcznie nazwa. */
  function pickCategory({ options, guildId, member }: SlashCommand): Category {
    const category = findCategory(ctx.db, guildId, slugify(options.getString('kategoria', true)));
    if (!category) throw new UserError('Nie ma takiej kategorii. Wybierz ją z podpowiedzi albo sprawdź nazwy przez `/tickety kategorie`.');
    if (category.confidential) requireAdministrator(member);
    return category;
  }

  /** Kategoria z przycisku albo formularza. Od wpisania polecenia mogły się zmienić i role, i kategorie. */
  function recheckCategory({ guildId, member }: ButtonInteraction<'cached'> | ModalSubmitInteraction<'cached'>, id: string | undefined): Category {
    requirePermission(member, 'ManageGuild');
    const category = getCategory(ctx.db, guildId, Number(id));
    if (!category) throw new UserError('Nie ma takiej kategorii.');
    if (category.confidential) requireAdministrator(member);
    return category;
  }

  /** Klucz robimy z nazwy, więc dwie podobne nazwy to ta sama kategoria. */
  function requireFreeName(guildId: string, key: string, ownId?: number): void {
    if (!key) throw new UserError('Nazwa musi mieć co najmniej jedną literę albo cyfrę.');
    const taken = findCategory(ctx.db, guildId, key);
    if (taken && taken.id !== ownId) throw new UserError(`Jest już podobna kategoria: „${safeLine(taken.label)}”. Wybierz inną nazwę.`);
  }

  /** Wspólne opcje `dodaj` i `edytuj`. Zwraca tylko te, które ktoś podał. */
  async function readDetails({ options, guild }: SlashCommand): Promise<CategoryPatch> {
    const oneLine = (name: string) => clean(options.getString(name) ?? '').replace(/\s+/g, ' ');
    const [label, description, emoji] = [oneLine('nazwa'), oneLine('opis'), oneLine('emoji')];
    const role = options.getRole('rola');
    if (role && (role.id === guild.id || role.managed)) {
      throw new UserError('Tej roli nie da się wybrać: mają ją wszyscy albo zarządza nią Discord. Wybierz rolę, którą nadajesz ludziom sam.');
    }
    if (emoji && !(await isUsableEmoji(guild, emoji))) {
      throw new UserError('Discord nie przyjmie tego emoji. Wybierz jedno z listy emoji: zwykłe albo własne z tego serwera.');
    }
    return { ...(label && { label, key: slugify(label) }), ...(description && { description }), ...(emoji && { emoji }), ...(role && { roleId: role.id }) };
  }

  /** Własna rola nie wystarcza, żeby zwykła obsługa nie przeczytała rozmowy. Lepiej, żeby administrator wiedział o tym teraz. */
  function transcriptNote(category: Pick<Category, 'guildId' | 'roleId' | 'confidential'>): string {
    return hasOwnReaders(ctx, category) ? ' Uwaga: transkrypty trafiają na wspólny kanał, który czyta zwykła obsługa ticketów. Jeśli ma ich nie widzieć, dodaj nową kategorię z opcją `poufna`.' : '';
  }

  /** Odświeża panel i mówi, co z niego wyszło. Kategoria jest już zapisana, więc błąd panelu nie może wyglądać jak jej porażka. */
  async function refreshNote(guild: Guild): Promise<string> {
    try {
      return (await refreshPanel(ctx, guild)) ? 'Panel jest odświeżony.' : 'Na serwerze nie ma teraz panelu. Wyślesz go przez `/tickety panel`.';
    } catch (err) {
      if (!(err instanceof UserError)) ctx.log.error({ err, guildId: guild.id }, 'Nie udało się odświeżyć panelu ticketów');
      const reason = err instanceof UserError ? err.message : (explainDiscordError(err) ?? 'Spróbuj wysłać go od nowa przez `/tickety panel`.');
      return `Panel wygląda jeszcze po staremu. ${reason}`;
    }
  }

  async function sendPanel(interaction: SlashCommand): Promise<void> {
    const { guild, guildId, member, options } = interaction;
    const channel = options.getChannel('kanal', false, [ChannelType.GuildText]) ?? guild.channels.cache.get(ctx.settings.get(guildId, Bindings).ticketPanelChannelId ?? '');
    if (!channel?.isTextBased()) throw new UserError('Nie wiem, gdzie wysłać panel. Podaj kanał w opcji `kanal`.');
    requireChannelPermission(member, channel, 'SendMessages');
    await publishPanel(ctx, guild, channel);
    ctx.settings.update(guildId, Bindings, { ticketPanelChannelId: channel.id });
    await respond(interaction, success(`Panel ticketów jest na kanale <#${channel.id}>.`));
  }

  async function showCategories(interaction: SlashCommand): Promise<void> {
    const categories = listCategories(ctx.db, interaction.guildId);
    if (categories.length === 0) {
      await respond(interaction, card({ tone: 'neutral', body: 'Nie ma jeszcze żadnej kategorii. Dodaj pierwszą przez `/tickety dodaj`.' }));
    }
    for (let start = 0; start < categories.length; start += PER_CARD) {
      const fields = categories.slice(start, start + PER_CARD).map((category) => {
        const roleId = staffRoleFor(ctx, category);
        return {
          name: `${category.emoji ? `${category.emoji} ` : ''}${safeLine(category.label)}${category.confidential ? ' (poufna)' : ''}`,
          value: [
            roleId ? `Obsługa: <@&${roleId}>` : 'Obsługa: brak. Ustaw rolę przez `/tickety edytuj`.',
            ...category.questions.map((question) => `- ${safeLine(questionLine(question))}`),
          ].join('\n'),
        };
      });
      await respond(interaction, card({ title: 'Kategorie ticketów', fields }));
    }
  }

  async function add(interaction: SlashCommand): Promise<void> {
    const { guild, guildId, member, options } = interaction;
    const confidential = options.getBoolean('poufna') ?? false;
    if (confidential) requireAdministrator(member);
    const { key = '', label = '', description = null, emoji = null, roleId = null } = await readDetails(interaction);
    if (confidential) requireOwnRole(guildId, roleId);
    requireFreeName(guildId, key);
    if (listCategories(ctx.db, guildId).length >= MAX_CATEGORIES) throw new UserError(`Panel mieści najwyżej ${MAX_CATEGORIES} kategorii. Usuń najpierw którąś przez \`/tickety usun\`.`);
    // Kategoria ma działać od razu, a formularz bez pytań nic by nie dał obsłudze.
    const questions = [{ label: 'W czym możemy pomóc?', required: true }];
    createCategory(ctx.db, { guildId, key, label, description, emoji, roleId, confidential, questions });
    await respond(interaction, success(`Dodano kategorię „${safeLine(label)}”. Pytania do autora zmienisz przez \`/tickety pytania\`.${transcriptNote({ guildId, roleId, confidential })} ${await refreshNote(guild)}`));
  }

  async function edit(interaction: SlashCommand): Promise<void> {
    const { guild, guildId, member } = interaction;
    const category = pickCategory(interaction);
    const patch = await readDetails(interaction);
    if (Object.keys(patch).length === 0) throw new UserError('Podaj, co zmienić: `nazwa`, `opis`, `emoji` albo `rola`.');
    if (patch.roleId && category.confidential) requireOwnRole(guildId, patch.roleId);
    const moves = patch.roleId !== undefined && patch.roleId !== category.roleId;
    // Nowa rola przeczyta też całą historię istniejących ticketów.
    if (moves && !member.permissions.has(PermissionFlagsBits.Administrator)) throw new UserError('Rolę istniejącej kategorii może zmienić tylko administrator, bo nowa rola zobaczy też stare tickety.');
    if (patch.key !== undefined) requireFreeName(guildId, patch.key, category.id);
    updateCategory(ctx.db, guildId, category.id, patch);
    const moved = moves ? ` Istniejące tickety przejmie nowa rola w ciągu kilku minut.${transcriptNote({ ...category, ...patch })}` : '';
    await respond(interaction, success(`Zmieniono kategorię „${safeLine(patch.label ?? category.label)}”.${moved} ${await refreshNote(guild)}`));
  }

  async function confirmArchive(interaction: SlashCommand): Promise<void> {
    const category = pickCategory(interaction);
    await respond(
      interaction,
      card({
        tone: 'warning',
        title: `Usunąć kategorię „${safeLine(category.label)}”?`,
        body: 'Zniknie z panelu razem z pytaniami i nie da się jej przywrócić. Otwarte tickety z tej kategorii działają dalej.',
        rows: [
          row(
            new ButtonBuilder().setCustomId(customId('ticket-admin.archive', category.id)).setLabel('Usuń kategorię').setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(customId('ticket-admin.cancel')).setLabel('Anuluj').setStyle(ButtonStyle.Secondary),
          ),
        ],
      }),
    );
  }

  async function archive(interaction: ButtonInteraction<'cached'>, [id]: string[]): Promise<void> {
    const category = recheckCategory(interaction, id);
    await interaction.deferUpdate();
    // Drugie kliknięcie ma pokazać to samo co pierwsze, a nie błąd.
    if (category.archivedAt === null) archiveCategory(ctx.db, interaction.guildId, category.id);
    await respond(interaction, success(`Usunięto kategorię „${safeLine(category.label)}”. ${await refreshNote(interaction.guild)}`));
  }

  /** Formularz musi być pierwszą odpowiedzią, więc wcześniej zaglądamy tylko do bazy. */
  async function askQuestions(interaction: SlashCommand): Promise<void> {
    const category = pickCategory(interaction);
    await interaction.showModal(
      new ModalBuilder()
        .setCustomId(customId('ticket-admin.questions', category.id))
        .setTitle('Pytania w formularzu ticketu')
        .addLabelComponents(
          new LabelBuilder()
            .setLabel('Jedno pytanie w każdej linii')
            .setDescription(`Najwyżej ${MAX_QUESTIONS} pytania po ${MAX_LABEL} znaków. Dopisz ${OPTIONAL} na końcu, jeśli można je pominąć.`)
            .setTextInputComponent(
              new TextInputBuilder().setCustomId('questions').setStyle(TextInputStyle.Paragraph).setMaxLength(1_000).setValue(category.questions.map(questionLine).join('\n')),
            ),
        ),
    );
  }

  async function saveQuestions(interaction: ModalSubmitInteraction<'cached'>, [id]: string[]): Promise<void> {
    const category = recheckCategory(interaction, id);
    if (category.archivedAt !== null) throw new UserError('Ktoś właśnie usunął tę kategorię, więc nie ma czego zapisać.');
    const questions = parseQuestions(interaction.fields.getTextInputValue('questions'));
    updateCategory(ctx.db, interaction.guildId, category.id, { questions });
    await respond(
      interaction,
      card({ tone: 'success', title: `Nowe pytania: ${safeLine(category.label)}`, body: questions.map((question) => `- ${safeLine(questionLine(question))}`).join('\n') }),
    );
  }

  async function suggest(interaction: AutocompleteInteraction<'cached'>): Promise<void> {
    requirePermission(interaction.member, 'ManageGuild');
    const typed = slugify(interaction.options.getFocused());
    const matching = listCategories(ctx.db, interaction.guildId).filter((category) => category.key.includes(typed));
    await interaction.respond(matching.map(({ label, key }) => ({ name: label, value: key })));
  }

  return {
    commands: [
      {
        data,
        autocomplete: suggest,
        async execute(interaction) {
          requirePermission(interaction.member, 'ManageGuild');
          const subcommand = interaction.options.getSubcommand();
          if (subcommand === 'pytania') return askQuestions(interaction);
          await deferPrivate(interaction);
          if (subcommand === 'panel') await sendPanel(interaction);
          else if (subcommand === 'kategorie') await showCategories(interaction);
          else if (subcommand === 'dodaj') await add(interaction);
          else if (subcommand === 'edytuj') await edit(interaction);
          else await confirmArchive(interaction);
        },
      },
      createBlockCommand(ctx),
    ],
    buttons: {
      'ticket-admin.archive': archive,
      'ticket-admin.cancel': async (interaction) => {
        await interaction.update(card({ tone: 'neutral', body: 'Kategoria zostaje.' }));
      },
    },
    modals: { 'ticket-admin.questions': saveQuestions },
  };
}
