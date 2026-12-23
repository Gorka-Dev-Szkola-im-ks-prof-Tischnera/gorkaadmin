import {
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Guild,
  type SlashCommandStringOption,
} from 'discord.js';
import { customId } from '../../core/custom-id.js';
import { UserError } from '../../core/errors.js';
import { assertCanGrantRole, requireBotPermission, requirePermission } from '../../core/permissions.js';
import { deferPrivate, respond } from '../../core/respond.js';
import { clean, safeLine, truncate } from '../../core/text.js';
import type { AppContext, Command } from '../../core/types.js';
import { card, row, success } from '../../core/ui.js';
import { requireCanPost, unsafeReason } from './guards.js';
import { addItem, createPanel, deletePanel, findPanel, getPanel, listPanels, MAX_ITEMS, removeRole, type Panel } from './panel-store.js';
import type { RolePanels } from './role-panels.js';

/** Dokładnie jedno emoji. Przez `new RegExp`, bo TypeScript w wersji ES2023 nie przyjmuje flagi `v` w zapisie `/.../`. */
const EMOJI = new RegExp('^\\p{RGI_Emoji}$', 'v');

const panelOption = (option: SlashCommandStringOption) => option.setName('panel').setDescription('Nazwa panelu').setMaxLength(60).setAutocomplete(true).setRequired(true);

const command = new SlashCommandBuilder()
  .setName('panel-rol')
  .setDescription('Panele, z których członkowie sami wybierają role')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
  .addSubcommand((sub) =>
    sub
      .setName('utworz')
      .setDescription('Utwórz pusty panel')
      .addStringOption((option) => option.setName('nazwa').setDescription('Nazwa, którą zobaczą członkowie').setMaxLength(60).setRequired(true))
      .addStringOption((option) => option.setName('opis').setDescription('Zdanie nad listą ról').setMaxLength(300))
      .addStringOption((option) =>
        option
          .setName('tryb')
          .setDescription('Ile ról z panelu można mieć naraz. Domyślnie wiele')
          .addChoices({ name: 'wiele', value: 'wiele' }, { name: 'jedna', value: 'jedna' }),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('dodaj')
      .setDescription('Dodaj rolę do panelu')
      .addStringOption(panelOption)
      .addRoleOption((option) => option.setName('rola').setDescription('Rola bez dodatkowych uprawnień').setRequired(true))
      .addStringOption((option) => option.setName('etykieta').setDescription('Napis na liście. Domyślnie nazwa roli').setMaxLength(80))
      .addStringOption((option) => option.setName('emoji').setDescription('Emoji obok roli').setMaxLength(60)),
  )
  .addSubcommand((sub) =>
    sub
      .setName('odejmij')
      .setDescription('Zdejmij rolę z panelu. Kto już ją ma, ten ją zachowa')
      .addStringOption(panelOption)
      .addRoleOption((option) => option.setName('rola').setDescription('Rola do zdjęcia z panelu').setRequired(true)),
  )
  .addSubcommand((sub) =>
    sub
      .setName('opublikuj')
      .setDescription('Wyślij panel na kanał')
      .addStringOption(panelOption)
      .addChannelOption((option) => option.setName('kanal').setDescription('Domyślnie ten kanał').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)),
  )
  .addSubcommand((sub) => sub.setName('usun').setDescription('Usuń panel').addStringOption(panelOption))
  .addSubcommand((sub) => sub.setName('lista').setDescription('Pokaż wszystkie panele i ich role'));

export function createRolePanelCommands(ctx: AppContext, panels: RolePanels) {
  async function execute(interaction: ChatInputCommandInteraction<'cached'>): Promise<void> {
    requirePermission(interaction.member, 'ManageRoles');
    switch (interaction.options.getSubcommand()) {
      case 'utworz':
        return create(interaction);
      case 'dodaj':
        return addRole(interaction);
      case 'odejmij':
        return takeOff(interaction);
      case 'opublikuj':
        return publish(interaction);
      case 'usun':
        return askToDelete(interaction);
      case 'lista':
        return respond(interaction, card({ title: 'Panele ról', body: describePanels(interaction.guild) }));
    }
  }

  function chosenPanel({ guildId, options }: ChatInputCommandInteraction<'cached'>): Panel {
    const name = oneLine(options.getString('panel', true));
    const panel = findPanel(ctx.db, guildId, name);
    if (!panel) throw new UserError(`Nie ma panelu „${safeLine(name)}”. Wszystkie pokaże \`/panel-rol lista\`.`);
    return panel;
  }

  async function create(interaction: ChatInputCommandInteraction<'cached'>): Promise<void> {
    const { options, guildId } = interaction;
    const name = oneLine(options.getString('nazwa', true));
    if (!name) throw new UserError('Panel musi mieć nazwę.');
    if (findPanel(ctx.db, guildId, name)) throw new UserError(`Panel „${safeLine(name)}” już istnieje. Wybierz inną nazwę.`);
    const description = clean(options.getString('opis') ?? '', 300) || null;
    createPanel(ctx.db, guildId, { name, description, single: options.getString('tryb') === 'jedna' ? 1 : 0 });
    await respond(interaction, success(`Panel „${safeLine(name)}” jest gotowy. Dodaj do niego role przez \`/panel-rol dodaj\`, a potem wyślij go przez \`/panel-rol opublikuj\`.`));
  }

  async function addRole(interaction: ChatInputCommandInteraction<'cached'>): Promise<void> {
    const { guild, options } = interaction;
    const panel = chosenPanel(interaction);
    const role = options.getRole('rola', true);
    assertCanGrantRole(interaction.member, role);
    requireBotPermission(guild, 'ManageRoles');
    const problem = unsafeReason(ctx, role);
    if (problem) throw new UserError(`${problem} Wybierz zwykłą rolę bez dodatkowych uprawnień.`);
    const items = panels.itemsOf(guild, panel.id);
    if (items.some((item) => item.roleId === role.id)) throw new UserError(`Rola <@&${role.id}> już jest na tym panelu. Żeby zmienić napis albo emoji, najpierw ją odejmij.`);
    if (items.length >= MAX_ITEMS) throw new UserError(`Panel mieści najwyżej ${MAX_ITEMS} ról. Utwórz drugi panel.`);
    const label = oneLine(options.getString('etykieta') ?? '') || oneLine(role.name) || 'Rola';
    const emoji = checkedEmoji(guild, options.getString('emoji'));
    addItem(ctx.db, panel.id, { roleId: role.id, label: truncate(label, 80), emoji });
    await deferPrivate(interaction);
    await respond(interaction, success(`Rola <@&${role.id}> jest na panelu „${safeLine(panel.name)}”. ${await panels.refresh(guild, panel)}`));
  }

  async function takeOff(interaction: ChatInputCommandInteraction<'cached'>): Promise<void> {
    const panel = chosenPanel(interaction);
    const role = interaction.options.getRole('rola', true);
    if (!removeRole(ctx.db, interaction.guildId, role.id, panel.id).length) throw new UserError(`Roli <@&${role.id}> nie ma na tym panelu.`);
    await deferPrivate(interaction);
    await respond(interaction, success(`Rola <@&${role.id}> zniknęła z panelu „${safeLine(panel.name)}”. ${await panels.refresh(interaction.guild, panel)}`));
  }

  async function publish(interaction: ChatInputCommandInteraction<'cached'>): Promise<void> {
    const panel = chosenPanel(interaction);
    const channel = interaction.options.getChannel('kanal', false, [ChannelType.GuildText, ChannelType.GuildAnnouncement]) ?? interaction.channel;
    // Bez pola `kanal` ktoś mógł wpisać polecenie w wątku albo na czacie kanału głosowego.
    if (channel?.type !== ChannelType.GuildText && channel?.type !== ChannelType.GuildAnnouncement) {
      throw new UserError('Panel można wysłać tylko na zwykły kanał tekstowy. Wybierz go w polu `kanal`.');
    }
    requireCanPost(interaction.member, channel);
    if (!panels.itemsOf(interaction.guild, panel.id).length) throw new UserError('Ten panel jest pusty. Najpierw dodaj role przez `/panel-rol dodaj`.');
    await deferPrivate(interaction);
    await respond(interaction, success(`Panel wysłany: ${await panels.publish(interaction.guild, panel.id, channel)}`));
  }

  async function askToDelete(interaction: ChatInputCommandInteraction<'cached'>): Promise<void> {
    const panel = chosenPanel(interaction);
    const button = new ButtonBuilder().setCustomId(customId('roles.delete', panel.id)).setLabel('Usuń panel').setStyle(ButtonStyle.Danger);
    const body = 'Zniknie razem z listą ról i wysłaną wiadomością. Tego nie da się cofnąć. Role, które ktoś już wziął, zostaną.';
    await respond(interaction, card({ tone: 'warning', title: `Usunąć panel „${safeLine(panel.name)}”?`, body, rows: [row(button)] }));
  }

  async function confirmDelete(interaction: ButtonInteraction<'cached'>, [id = '']: string[]): Promise<void> {
    requirePermission(interaction.member, 'ManageRoles');
    const panel = getPanel(ctx.db, interaction.guildId, Number(id));
    if (!panel) throw new UserError('Tego panelu już nie ma.');
    deletePanel(ctx.db, interaction.guildId, panel.id);
    await interaction.update(success(`Panel „${safeLine(panel.name)}” został usunięty.`));
    await panels.removeMessage(interaction.guild, panel);
  }

  function describePanels(guild: Guild): string {
    const entries = listPanels(ctx.db, guild.id).map((panel) => {
      const where = panel.channelId ? `na kanale <#${panel.channelId}>` : 'jeszcze niewysłany';
      const roles = panels.itemsOf(guild, panel.id).map(({ roleId }) => {
        const role = guild.roles.cache.get(roleId);
        const problem = role && unsafeReason(ctx, role);
        return `- <@&${roleId}>${problem ? `: bot jej nie nadaje. ${problem}` : ''}`;
      });
      return [`**${safeLine(panel.name)}** (${panel.single ? 'jedna rola' : 'wiele ról'}, ${where})`, ...roles].join('\n');
    });
    return entries.join('\n\n') || 'Nie ma jeszcze żadnego panelu. Pierwszy utworzysz przez `/panel-rol utworz`.';
  }

  async function autocomplete(interaction: AutocompleteInteraction<'cached'>): Promise<void> {
    const typed = interaction.options.getFocused().toLowerCase();
    const names = interaction.member.permissions.has('ManageRoles') ? listPanels(ctx.db, interaction.guildId).map((panel) => panel.name) : [];
    await interaction.respond(names.filter((name) => name.toLowerCase().includes(typed)).slice(0, 25).map((name) => ({ name, value: name })));
  }

  return {
    command: { data: command, execute, autocomplete } satisfies Command,
    buttons: { 'roles.delete': confirmDelete },
  };
}

const oneLine = (text: string) => clean(text).replace(/\s+/g, ' ');

function checkedEmoji(guild: Guild, input: string | null): string | null {
  const emoji = input?.trim();
  if (!emoji) return null;
  const customEmojiId = /^<a?:\w+:(\d+)>$/.exec(emoji)?.[1];
  if (customEmojiId ? guild.emojis.cache.has(customEmojiId) : EMOJI.test(emoji)) return emoji;
  throw new UserError('Bot nie może użyć tego emoji. Wybierz jedno zwykłe emoji albo emoji z tego serwera.');
}
