import { ChannelType, type Guild, type GuildBasedChannel, type OverwriteResolvable, type PermissionsString } from 'discord.js';
import { explainDiscordError, UserError } from '../../core/errors.js';
import type { AppContext } from '../../core/types.js';
import { Bindings, General } from '../../settings/sections.js';
import { resyncDefaultRoleTickets } from '../tickets/categories.js';
import { botCanUse, boundChannel, everyoneSees, LOGS, PANEL_CHANNEL, ROLES, TICKET_PARENT, type ChannelSpec, type LogSpec, type RoleSpec } from './blueprint.js';
import { livePanelChannel, sendPanel } from './panel.js';

export interface Step {
  label: string;
  status: 'create' | 'adopt' | 'exists' | 'problem';
  note: string;
  /** Kroki, bez których ten nie ma sensu, np. dziennik bez roli, która go czyta. */
  needs?: Step[];
  /** Zapisuje w ustawieniach to, co zrobił, i oddaje nową notatkę. */
  run?: () => Promise<string>;
}

const REASON = '/konfiguracja start';
const FOLDER = { name: 'Administracja', type: ChannelType.GuildCategory, hidden: true } as const;

/**
 * Porównuje serwer z ustawieniami. Liczą się zapisane ID: kanał, który dalej istnieje, zostaje taki,
 * jaki jest, nawet jeśli ktoś zmienił mu nazwę albo uprawnienia.
 */
export async function buildPlan(ctx: AppContext, guild: Guild): Promise<Step[]> {
  const roles = ROLES.map((spec) => roleStep(ctx, guild, spec));
  const ticketParent = channelStep(ctx, guild, TICKET_PARENT);
  const panelChannel = channelStep(ctx, guild, PANEL_CHANNEL);
  const logs = LOGS.map((spec) => logStep(ctx, guild, spec, roles.filter((_, index) => ROLES[index] === spec.reader)));
  const steps = [...roles, ticketParent, panelChannel];
  if (logs.some((step) => step.status === 'create')) steps.push(folderStep(guild));
  steps.push(...logs);
  // Bez kontaktu nie ma panelu. Co wtedy zrobić, mówi podpowiedź pod planem.
  if (ctx.settings.get(guild.id, General).contact) steps.push(await panelStep(ctx, guild, [...roles, ticketParent, panelChannel]));
  return steps;
}

/** Liczy plan od nowa i go wykonuje. Błąd jednego kroku nie zatrzymuje tych, które od niego nie zależą. */
export async function runPlan(ctx: AppContext, guild: Guild): Promise<Step[]> {
  const steps = await buildPlan(ctx, guild);
  for (const step of steps) {
    waitForNeeds(step);
    if (step.status === 'problem' || !step.run) continue;
    try {
      step.note = await step.run();
    } catch (err) {
      step.status = 'problem';
      step.note = explainFailure(ctx, guild, err);
    }
  }
  return steps;
}

/** Zdanie o błędzie dla administratora. Czego sami nie umiemy wyjaśnić, trafia do logów. */
export function explainFailure(ctx: AppContext, guild: Guild, err: unknown): string {
  if (err instanceof UserError) return err.message;
  ctx.log.error({ err, guildId: guild.id }, 'Nie udał się krok konfiguracji');
  return explainDiscordError(err) ?? 'Discord odrzucił tę operację. Spróbuj ponownie za kilka minut.';
}

function waitForNeeds(step: Step): Step {
  const missing = step.needs?.find((need) => need.status === 'problem');
  if (missing && step.status === 'create') Object.assign(step, { status: 'problem', note: `Czeka na: ${missing.label}.` });
  return step;
}

function roleStep(ctx: AppContext, guild: Guild, spec: RoleSpec): Step {
  const label = `Rola „${spec.name}”`;
  const bound = guild.roles.cache.get(ctx.settings.get(guild.id, Bindings)[spec.key] ?? '');
  if (bound) return { label, status: 'exists', note: `<@&${bound.id}>` };
  // Cudzej roli nie przejmujemy sami: mogą ją już mieć osoby, które nie powinny widzieć ticketów ani dzienników.
  const same = guild.roles.cache.find((role) => role.name.toLowerCase() === spec.name.toLowerCase());
  if (same) {
    const note = `Rola <@&${same.id}> już istnieje. Jeśli to ta, wskaż ją: \`/ustawienia rola rodzaj:${spec.choice}\`. Jeśli nie, zmień jej nazwę. Potem uruchom to polecenie jeszcze raz.`;
    return { label, status: 'problem', note };
  }
  return {
    label,
    status: 'create',
    note: spec.about,
    async run() {
      const role = await guild.roles.create({ name: spec.name, permissions: spec.permissions, reason: REASON });
      ctx.settings.update(guild.id, Bindings, { [spec.key]: role.id });
      if (spec.key === 'ticketRoleId') resyncDefaultRoleTickets(ctx.db, guild.id);
      return `<@&${role.id}>`;
    },
  };
}

function logStep(ctx: AppContext, guild: Guild, spec: LogSpec, needs: Step[]): Step {
  return waitForNeeds({ ...channelStep(ctx, guild, spec, spec.reader), needs });
}

function channelStep(ctx: AppContext, guild: Guild, spec: ChannelSpec, reader?: RoleSpec): Step {
  const label = `${spec.type === ChannelType.GuildCategory ? 'Kategoria' : 'Kanał'} „${spec.name}”`;
  const save = (channel: GuildBasedChannel) => {
    ctx.settings.update(guild.id, Bindings, { [spec.key]: channel.id });
    return Promise.resolve(`<#${channel.id}>`);
  };
  const bound = boundChannel(ctx, guild, spec.key);
  if (bound && !bound.viewable) return { label, status: 'problem', note: `Kanał <#${bound.id}> istnieje, ale bot go nie widzi. Dodaj bota w uprawnieniach tego kanału.` };
  if (bound) return { label, status: 'exists', note: `<#${bound.id}>` };

  const sameName = guild.channels.cache.filter((channel) => channel.type === spec.type && channel.name.toLowerCase() === spec.name.toLowerCase());
  const fitting = sameName.filter((channel) => everyoneSees(channel) !== spec.hidden && botCanUse(channel));
  const adopted = fitting.first();
  if (adopted && fitting.size === 1) {
    return { label, status: 'adopt', note: `<#${adopted.id}>, jego uprawnień nie zmienię, więc sprawdź, kto go widzi`, run: () => save(adopted) };
  }
  return {
    label,
    status: 'create',
    note: sameName.size ? 'osobny, bo ten o tej samej nazwie ma inne uprawnienia albo jest ich kilka' : spec.hidden ? 'bez dostępu dla zwykłych członków' : 'wszyscy czytają, pisze tylko bot',
    async run() {
      const readerId = reader && ctx.settings.get(guild.id, Bindings)[reader.key];
      const channel = await guild.channels.create({
        name: spec.name,
        type: spec.type,
        // Uprawnienia idą w tym samym żądaniu, żeby prywatny kanał ani przez chwilę nie był publiczny.
        permissionOverwrites: overwrites(guild, spec, readerId ?? undefined),
        parent: reader && findFolder(guild)?.id,
        reason: REASON,
      });
      return save(channel);
    },
  };
}

/** Kategoria na dzienniki tylko porządkuje listę kanałów, więc nie ma jej w ustawieniach i szukamy jej po nazwie. */
function findFolder(guild: Guild): GuildBasedChannel | undefined {
  return guild.channels.cache.find((channel) => channel.type === FOLDER.type && channel.name === FOLDER.name && !everyoneSees(channel) && botCanUse(channel));
}

function folderStep(guild: Guild): Step {
  const label = `Kategoria „${FOLDER.name}”`;
  const existing = findFolder(guild);
  if (existing) return { label, status: 'exists', note: `<#${existing.id}>` };
  return {
    label,
    status: 'create',
    note: 'na dzienniki, bez dostępu dla zwykłych członków',
    async run() {
      const folder = await guild.channels.create({ name: FOLDER.name, type: FOLDER.type, permissionOverwrites: overwrites(guild, FOLDER), reason: REASON });
      return `<#${folder.id}>`;
    },
  };
}

async function panelStep(ctx: AppContext, guild: Guild, needs: Step[]): Promise<Step> {
  const label = 'Panel ticketów';
  const live = await livePanelChannel(ctx, guild);
  if (live) return { label, status: 'exists', note: `<#${live.id}>` };
  return waitForNeeds({ label, status: 'create', note: `na kanale „${PANEL_CHANNEL.name}”`, needs, run: async () => `<#${(await sendPanel(ctx, guild)).id}>` });
}

const WRITING: PermissionsString[] = ['SendMessages', 'SendMessagesInThreads', 'CreatePublicThreads', 'CreatePrivateThreads'];

function overwrites(guild: Guild, spec: Pick<ChannelSpec, 'type' | 'hidden'>, readerId?: string): OverwriteResolvable[] {
  // W kategorii nie blokujemy pisania, bo kanały, które ktoś w niej założy, przejęłyby tę blokadę.
  const locked = spec.type === ChannelType.GuildCategory ? [] : WRITING;
  const everyone = spec.hidden ? { deny: ['ViewChannel' as const, ...locked] } : { allow: ['ViewChannel' as const, 'ReadMessageHistory' as const], deny: locked };
  return [
    { id: guild.id, ...everyone },
    { id: guild.client.user.id, allow: ['ViewChannel', 'ReadMessageHistory', 'EmbedLinks', 'AttachFiles', ...WRITING] },
    ...(readerId ? [{ id: readerId, allow: ['ViewChannel' as const, 'ReadMessageHistory' as const] }] : []),
  ];
}
