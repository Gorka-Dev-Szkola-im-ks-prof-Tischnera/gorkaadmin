import {
  ButtonBuilder,
  ButtonStyle,
  Events,
  StringSelectMenuBuilder,
  type AnySelectMenuInteraction,
  type ButtonInteraction,
  type Guild,
  type GuildTextBasedChannel,
  type Role,
  type StringSelectMenuInteraction,
} from 'discord.js';
import { customId } from '../../core/custom-id.js';
import { explainDiscordError, isDiscordError, isGone, UserError } from '../../core/errors.js';
import { on } from '../../core/events.js';
import { respond } from '../../core/respond.js';
import { safe, safeLine } from '../../core/text.js';
import type { AppContext } from '../../core/types.js';
import { card, row, success } from '../../core/ui.js';
import type { EventLog } from './event-log.js';
import { unsafeReason } from './guards.js';
import { getPanel, listItems, panelRoleIds, removeRole, setPanelMessage, type Panel, type PanelItem } from './panel-store.js';

/** Panele, z których członkowie sami biorą role: wiadomość na kanale, wybór ról i porządki. */
export function createRolePanels(ctx: AppContext, eventLog: EventLog) {
  const itemsOf = (guild: Guild, panelId: number) => listItems(ctx.db, guild.id, panelId).filter((item) => guild.roles.cache.has(item.roleId));

  function requirePanel(guild: Guild, id: string): Panel {
    const panel = getPanel(ctx.db, guild.id, Number(id));
    if (!panel) throw new UserError('Tego panelu już nie ma. Administracja usunęła go z bota.');
    return panel;
  }

  function panelCard(guild: Guild, panel: Panel) {
    const items = itemsOf(guild, panel.id);
    const roles = items.length ? items.map((item) => describe(guild, item)).join('\n') : 'Na razie nie ma tu żadnych ról.';
    return card({
      title: safeLine(panel.name),
      body: panel.description ? `${safe(panel.description)}\n\n${roles}` : roles,
      rows: [row(new ButtonBuilder().setCustomId(customId('roles.open', panel.id)).setLabel('Wybierz role').setStyle(ButtonStyle.Primary))],
    });
  }

  async function publish(guild: Guild, panelId: number, channel: GuildTextBasedChannel): Promise<string> {
    return ctx.locks.run(`role-panel:${panelId}`, async () => {
      const panel = requirePanel(guild, String(panelId));
      const message = await channel.send(panelCard(guild, panel));
      setPanelMessage(ctx.db, guild.id, panel.id, { channelId: channel.id, messageId: message.id });
      await removeMessage(guild, panel);
      return message.url;
    });
  }

  async function removeMessage(guild: Guild, { channelId, messageId }: Panel): Promise<void> {
    const channel = channelId ? guild.channels.cache.get(channelId) : undefined;
    if (!messageId || !channel?.isTextBased()) return;
    try {
      await channel.messages.delete(messageId);
    } catch (err) {
      if (!isDiscordError(err)) throw err;
      // Stara wiadomość niczego nie psuje, więc nie zatrzymujemy przez nią reszty.
      if (!isGone(err)) ctx.log.warn({ err, channelId }, 'Nie udało się usunąć starej wiadomości z panelem ról');
    }
  }

  /** Odświeża wysłany panel i zwraca zdanie dla osoby, która go zmieniła. */
  async function refresh(guild: Guild, panel: Panel): Promise<string> {
    if (!panel.channelId || !panel.messageId) return 'Panel nie jest jeszcze na żadnym kanale. Wyślesz go przez `/panel-rol opublikuj`.';
    const channel = guild.channels.cache.get(panel.channelId);
    try {
      if (channel?.isTextBased()) {
        await channel.messages.edit(panel.messageId, panelCard(guild, panel));
        return 'Wysłany panel jest już odświeżony.';
      }
    } catch (err) {
      if (!isDiscordError(err)) throw err;
      if (!isGone(err)) return `Nie udało się jednak odświeżyć wysłanego panelu. ${explainDiscordError(err) ?? 'Wyślij go od nowa przez `/panel-rol opublikuj`.'}`;
    }
    setPanelMessage(ctx.db, guild.id, panel.id, null);
    return 'Wiadomości z panelem już nie ma. Wyślesz ją od nowa przez `/panel-rol opublikuj`.';
  }

  async function forgetRole(guild: Guild, roleId: string): Promise<void> {
    for (const panelId of removeRole(ctx.db, guild.id, roleId)) await refresh(guild, requirePanel(guild, String(panelId)));
  }

  async function open(interaction: ButtonInteraction<'cached'>, [id = '']: string[]): Promise<void> {
    const { guild, member } = interaction;
    const panel = requirePanel(guild, id);
    const items = itemsOf(guild, panel.id);
    if (!items.length) throw new UserError('Na tym panelu nie ma teraz żadnych ról. Zajrzyj tu później.');
    const owned = items.filter((item) => member.roles.cache.has(item.roleId)).map((item) => item.roleId);
    // Discord odrzuca listę, na której zaznaczono więcej, niż wolno wybrać.
    const selected = panel.single ? owned.slice(0, 1) : owned;
    const list = new StringSelectMenuBuilder()
      .setCustomId(customId('roles.pick', panel.id))
      .setPlaceholder(panel.single ? 'Wybierz jedną rolę' : 'Wybierz role')
      .setMinValues(0)
      .setMaxValues(panel.single ? 1 : items.length)
      .addOptions(
        items.map((item) => ({
          label: item.label,
          value: item.roleId,
          default: selected.includes(item.roleId),
          ...(hasUsableEmoji(guild, item) && { emoji: item.emoji }),
        })),
      );
    const body = panel.single ? 'Możesz mieć jedną rolę z tej listy. Odznacz ją, żeby ją oddać.' : 'Zaznacz role, które chcesz mieć, i odznacz te, które chcesz oddać.';
    await respond(interaction, card({ title: safeLine(panel.name), body, rows: [row(list)] }));
  }

  async function pick(interaction: AnySelectMenuInteraction<'cached'>, [id = '']: string[]): Promise<void> {
    if (!interaction.isStringSelectMenu()) return;
    const panel = requirePanel(interaction.guild, id);
    if (panel.single && interaction.values.length > 1) throw new UserError('Z tego panelu możesz mieć tylko jedną rolę.');
    await interaction.deferUpdate();
    const changes = await ctx.locks.run(`member:${interaction.user.id}`, () => applyChoice(interaction, panel));
    const given = changes.filter((change) => change.wanted).map((change) => `<@&${change.role.id}>`);
    const taken = changes.filter((change) => !change.wanted).map((change) => `<@&${change.role.id}>`);
    const lines = [given.length ? `Masz teraz: ${given.join(', ')}` : '', taken.length ? `Nie masz już: ${taken.join(', ')}` : ''].filter(Boolean);
    await interaction.editReply(success(lines.join('\n') || 'Nic się nie zmieniło.'));
  }

  /**
   * Zmienia tylko role, które są na panelu i które ta osoba widziała na liście. Inne role zostają nietknięte,
   * dlatego nie używamy `roles.set`: nadpisałoby to, co ktoś nadał w tej samej chwili.
   */
  async function applyChoice(interaction: StringSelectMenuInteraction<'cached'>, panel: Panel): Promise<{ role: Role; wanted: boolean }[]> {
    const { guild, values } = interaction;
    // Świeżo z Discorda: poprzedni wybór mógł się wykonać przed chwilą, a pamięć bota jeszcze o tym nie wie.
    const member = await guild.members.fetch({ user: interaction.user.id, force: true });
    const shown = interaction.component.options.map((option) => option.value);
    const changes = itemsOf(guild, panel.id).flatMap(({ roleId }) => {
      const role = guild.roles.cache.get(roleId);
      const wanted = values.includes(roleId);
      return role && shown.includes(roleId) && wanted !== member.roles.cache.has(roleId) ? [{ role, wanted }] : [];
    });

    const unsafe = changes.find(({ role, wanted }) => wanted && unsafeReason(ctx, role));
    if (unsafe) {
      eventLog.warnUnsafeRole(unsafe.role);
      throw new UserError(`Rola <@&${unsafe.role.id}> jest teraz niedostępna, więc Twoje role się nie zmieniły. Daj znać administracji albo wybierz jeszcze raz bez tej roli.`);
    }
    // Najpierw nadajemy. Jeśli to się nie uda, osoba zostaje przy starej roli, a nie bez żadnej.
    changes.sort((a, b) => Number(b.wanted) - Number(a.wanted));
    const reason = `Panel ról: ${panel.name}`;
    for (const { role, wanted } of changes) await (wanted ? member.roles.add(role, reason) : member.roles.remove(role, reason));
    return changes;
  }

  return {
    publish,
    refresh,
    removeMessage,
    itemsOf,
    buttons: { 'roles.open': open },
    selects: { 'roles.pick': pick },
    register: () => on(ctx, Events.GuildRoleDelete, (role) => forgetRole(role.guild, role.id)),

    /** Role usunięte, gdy bot był wyłączony. */
    async forgetDeletedRoles(guild: Guild): Promise<void> {
      for (const roleId of panelRoleIds(ctx.db, guild.id)) if (!guild.roles.cache.has(roleId)) await forgetRole(guild, roleId);
    },
  };
}

export type RolePanels = ReturnType<typeof createRolePanels>;

function describe(guild: Guild, { roleId, label, emoji }: PanelItem): string {
  const note = label === guild.roles.cache.get(roleId)?.name ? '' : ` ${safeLine(label)}`;
  return `${emoji ? `${emoji} ` : ''}<@&${roleId}>${note}`;
}

/** Emoji z serwera mogło zostać usunięte, a wtedy Discord odrzuciłby całą listę. */
function hasUsableEmoji(guild: Guild, item: PanelItem): item is PanelItem & { emoji: string } {
  const customEmojiId = /^<a?:\w+:(\d+)>$/.exec(item.emoji ?? '')?.[1];
  return item.emoji !== null && (!customEmojiId || guild.emojis.cache.has(customEmojiId));
}
