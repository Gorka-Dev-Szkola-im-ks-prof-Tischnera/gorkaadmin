import { ButtonBuilder, ButtonStyle, GuildMFALevel, type ChatInputCommandInteraction, type Guild } from 'discord.js';
import { explainJournal, journalChannel } from '../../core/journal.js';
import { inviteUrl, permissionNames, REQUIRED_PERMISSIONS, requirePermission } from '../../core/permissions.js';
import { deferPrivate } from '../../core/respond.js';
import { safeLine } from '../../core/text.js';
import { DAY } from '../../core/time.js';
import type { AppContext } from '../../core/types.js';
import { card, row } from '../../core/ui.js';
import { Bindings, General } from '../../settings/sections.js';
import { staffRoleFor } from '../tickets/access.js';
import { listCategories } from '../tickets/categories.js';
import { botCanUse, boundChannel, LOGS, PANEL_CHANNEL, ROLES, TICKET_PARENT } from './blueprint.js';
import { livePanelChannel } from './panel.js';

interface Finding {
  level: 'błąd' | 'uwaga' | 'ok';
  text: string;
}

const ok = (text: string): Finding => ({ level: 'ok', text });
const warning = (text: string): Finding => ({ level: 'uwaga', text });
const problem = (text: string): Finding => ({ level: 'błąd', text });

/** `/konfiguracja sprawdz`: co nie działa i jak to naprawić. Niczego nie zmienia. */
export async function showDiagnosis(ctx: AppContext, interaction: ChatInputCommandInteraction<'cached'>): Promise<void> {
  requirePermission(interaction.member, 'Administrator');
  await deferPrivate(interaction);
  const { guild } = interaction;
  const findings = [...(await checkBot(guild)), ...checkBindings(ctx, guild), ...(await checkTickets(ctx, guild)), ...checkCases(ctx, guild)];
  const has = (level: Finding['level']) => findings.some((finding) => finding.level === level);
  const lines = (['błąd', 'uwaga', 'ok'] as const).flatMap((level) => findings.filter((finding) => finding.level === level).map(({ text }) => `- **${level}**: ${text}`));
  await interaction.editReply(
    card({
      tone: has('błąd') ? 'danger' : has('uwaga') ? 'warning' : 'success',
      title: has('błąd') || has('uwaga') ? 'Jest co poprawić' : 'Wszystko działa',
      body: lines.join('\n'),
      rows: [row(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(inviteUrl(interaction.applicationId)).setLabel('Zaproś bota z potrzebnymi uprawnieniami'))],
    }),
  );
}

async function checkBot(guild: Guild): Promise<Finding[]> {
  const me = await guild.members.fetchMe();
  const missing = me.permissions.missing(REQUIRED_PERMISSIONS);
  const findings = [
    missing.length
      ? problem(`Botowi brakuje uprawnień: ${permissionNames(missing)}. Dodaj je jego roli albo zaproś go jeszcze raz przyciskiem na dole.`)
      : ok('Bot ma wszystkie potrzebne uprawnienia.'),
  ];
  if (me.permissions.has('Administrator')) {
    findings.push(warning('Bot ma uprawnienie „Administrator”, a wcale go nie potrzebuje. Zabierz mu je: gdyby ktoś przejął token bota, przejąłby cały serwer.'));
  }

  // Bez pełnej listy członków role.members pokazałoby tylko część osób. Gdy Discord nie odpowie na czas, sprawdzamy to, co mamy.
  if (guild.members.cache.size < guild.memberCount) await guild.members.fetch({ time: 10_000 }).catch(() => undefined);
  const above = guild.roles.cache.filter((role) => !role.managed && role.comparePositionTo(me.roles.highest) > 0 && role.members.size > 0);
  findings.push(
    above.size
      ? warning(`Nad rolą bota stoją role: ${above.first(5).map((role) => `<@&${role.id}>`).join(', ')}. Bot nie ukarze osób z tymi rolami i nie nada tych ról. Jeśli to nie jest celowe, przesuń rolę bota wyżej.`)
      : ok('Rola bota stoi wyżej niż role członków.'),
  );
  if (guild.mfaLevel === GuildMFALevel.Elevated) {
    findings.push(warning('Serwer wymaga od moderatorów weryfikacji dwuetapowej. Właściciel aplikacji bota też musi mieć ją włączoną, inaczej Discord odrzuci kary i zmiany kanałów.'));
  }
  return findings;
}

function checkBindings(ctx: AppContext, guild: Guild): Finding[] {
  const bindings = ctx.settings.get(guild.id, Bindings);
  const roles = ROLES.map(({ key, name, choice }) => {
    const roleId = bindings[key];
    if (roleId && guild.roles.cache.has(roleId)) return ok(`Rola „${name}”: <@&${roleId}>.`);
    return problem(`${roleId ? 'Ktoś usunął rolę' : 'Nie ustawiono roli'} „${name}”. Uruchom \`/konfiguracja start\` albo wskaż rolę: \`/ustawienia rola rodzaj:${choice}\`.`);
  });
  const channels = [TICKET_PARENT, PANEL_CHANNEL].map(({ key, name }) => {
    const channel = boundChannel(ctx, guild, key);
    if (!channel) return problem(`${bindings[key] ? 'Ktoś usunął' : 'Nie ustawiono miejsca'} „${name}”. Uruchom \`/konfiguracja start\`, a je założę.`);
    if (!botCanUse(channel)) return problem(`Bot nie ma dostępu do <#${channel.id}>. Dodaj go w uprawnieniach i pozwól mu tam pisać i zarządzać kanałem.`);
    return ok(`„${name}”: <#${channel.id}>.`);
  });
  const logs = LOGS.map(({ kind, name }) => {
    const channel = journalChannel(ctx, guild, kind);
    return 'ok' in channel ? problem(`„${name}”: ${explainJournal(channel)}`) : ok(`„${name}”: <#${channel.id}>.`);
  });
  return [...roles, ...channels, ...logs];
}

async function checkTickets(ctx: AppContext, guild: Guild): Promise<Finding[]> {
  const findings: Finding[] = [];
  const live = await livePanelChannel(ctx, guild);
  if (!ctx.settings.get(guild.id, General).contact) findings.push(problem('Nie ustawiono kontaktu, a bez niego nie da się wysłać panelu ticketów. Zrób to przez `/ustawienia kontakt`.'));
  else findings.push(live ? ok(`Panel ticketów jest na <#${live.id}>.`) : warning('Nie ma panelu ticketów. Wyśle go `/konfiguracja start`.'));

  for (const category of listCategories(ctx.db, guild.id)) {
    if (staffRoleFor(ctx, category)) continue;
    findings.push(problem(`Kategoria „${safeLine(category.label)}” nie ma roli obsługi, więc nikt nie zobaczy jej ticketów. Ustaw ją przez \`/tickety edytuj\`.`));
  }

  const stuck = ctx.db.prepare('SELECT number FROM tickets WHERE guild_id = ? AND applied_rev < rev AND attempts > 0 ORDER BY number').pluck().all(guild.id) as number[];
  if (stuck.length) {
    findings.push(warning(`Discord odrzuca zmiany w ticketach: ${numbers(stuck)}. Bot ponawia próby sam. Zwykle pomaga oddanie mu dostępu do kanału ticketu i kategorii „${TICKET_PARENT.name}”.`));
  }
  return findings;
}

function checkCases(ctx: AppContext, guild: Guild): Finding[] {
  // Tylko świeże: bot nie wie, kiedy ktoś to sprawdził, a stara uwaga zostałaby tu na zawsze.
  const unknown = ctx.db.prepare("SELECT number FROM cases WHERE guild_id = ? AND state = 'unknown' AND ended_at IS NULL AND created_at > ? ORDER BY number").pluck().all(guild.id, Date.now() - 7 * DAY) as number[];
  if (!unknown.length) return [];
  return [warning(`Bot wyłączył się w trakcie kary i nie wie, czy ją wykonał. Sprawy: ${numbers(unknown)}. Sprawdź na Discordzie, czy kara działa, i w razie potrzeby daj ją jeszcze raz.`)];
}

const numbers = (all: number[]) => `${all.slice(0, 10).map((number) => `#${number}`).join(', ')}${all.length > 10 ? ` i ${all.length - 10} kolejnych` : ''}`;
