import { AuditLogEvent, Events, type Guild, type GuildAuditLogsEntry, type Role } from 'discord.js';
import { on } from '../../core/events.js';
import { writeJournal } from '../../core/journal.js';
import { plural, safeLine } from '../../core/text.js';
import { DAY, discordTime, HOUR, SECOND } from '../../core/time.js';
import type { AppContext, Job } from '../../core/types.js';
import { card } from '../../core/ui.js';
import { privateChannelIds } from '../../settings/bindings.js';
import { EventLog as EventLogSettings } from '../../settings/sections.js';

const LINES_PER_CARD = 10;
const MAX_WAITING = 50;
const NEW_ACCOUNT = 7 * DAY;

type Group = 'members' | 'moderation' | 'server';

/**
 * `subjectId` to osoba, której dotyczy wpis. Po niej `/moje-dane` znajdzie kartę i ją usunie.
 * Przy zmianach na serwerze jest null: inaczej ktoś z obsługi mógłby skasować ślad po własnych działaniach.
 */
interface Entry {
  subjectId: string | null;
  line: string;
}

/** Zmiany na serwerze. Bez `mention` podajemy nazwę, bo do usuniętego kanału ani webhooka nie da się odesłać. */
const SERVER_CHANGES: Partial<Record<AuditLogEvent, { label: string; mention?: '#' | '@&' }>> = {
  [AuditLogEvent.GuildUpdate]: { label: 'Zmienione ustawienia serwera' },
  [AuditLogEvent.ChannelCreate]: { label: 'Nowy kanał', mention: '#' },
  [AuditLogEvent.ChannelUpdate]: { label: 'Zmieniony kanał', mention: '#' },
  [AuditLogEvent.ChannelDelete]: { label: 'Usunięty kanał' },
  [AuditLogEvent.ChannelOverwriteCreate]: { label: 'Zmienione uprawnienia w kanale', mention: '#' },
  [AuditLogEvent.ChannelOverwriteUpdate]: { label: 'Zmienione uprawnienia w kanale', mention: '#' },
  [AuditLogEvent.ChannelOverwriteDelete]: { label: 'Zmienione uprawnienia w kanale', mention: '#' },
  [AuditLogEvent.RoleCreate]: { label: 'Nowa rola', mention: '@&' },
  [AuditLogEvent.RoleUpdate]: { label: 'Zmieniona rola', mention: '@&' },
  [AuditLogEvent.RoleDelete]: { label: 'Usunięta rola' },
  [AuditLogEvent.WebhookCreate]: { label: 'Nowy webhook' },
  [AuditLogEvent.WebhookUpdate]: { label: 'Zmieniony webhook' },
  [AuditLogEvent.WebhookDelete]: { label: 'Usunięty webhook' },
  [AuditLogEvent.IntegrationCreate]: { label: 'Nowa integracja' },
  [AuditLogEvent.IntegrationUpdate]: { label: 'Zmieniona integracja' },
  [AuditLogEvent.IntegrationDelete]: { label: 'Usunięta integracja' },
};

const isAction = <T extends AuditLogEvent>(entry: GuildAuditLogsEntry, action: T): entry is GuildAuditLogsEntry<T> => entry.action === action;

/** Dziennik zdarzeń: kto co zrobił na serwerze. Nigdy nie podaje treści wiadomości. */
export function createEventLog(ctx: AppContext) {
  const queues = new Map<string, { entries: Entry[]; skipped: number }>();
  const warnedAt = new Map<string, number>();

  function add(guild: Guild, group: Group, subjectId: string | null, line: string): void {
    if (!ctx.guildIds.includes(guild.id) || !ctx.settings.get(guild.id, EventLogSettings)[group]) return;
    const queue = queues.get(guild.id) ?? { entries: [], skipped: 0 };
    queues.set(guild.id, queue);
    if (queue.entries.length < MAX_WAITING) queue.entries.push({ subjectId, line });
    else queue.skipped++;
  }

  async function flush(): Promise<void> {
    // Kopia: to, co dojdzie w trakcie wysyłania, poczeka na następny przebieg i trafi na wspólną kartę.
    for (const [guildId, { entries, skipped }] of [...queues]) {
      queues.delete(guildId);
      const guild = ctx.client.guilds.cache.get(guildId);
      if (!guild) continue;
      const send = async (lines: string[], userId: string | null) => {
        try {
          await writeJournal(ctx, guild, 'event', card({ tone: 'neutral', body: lines.join('\n') }), { userId });
        } catch (err) {
          // Jedna odrzucona karta nie może zabrać ze sobą pozostałych.
          ctx.log.warn({ err, guildId }, 'Nie udało się zapisać wpisu w dzienniku zdarzeń');
        }
      };
      // Jedna karta mówi o jednej osobie. Inaczej usunięcie danych jednej z nich skasowałoby wpisy o innych.
      for (const subjectId of new Set(entries.map((entry) => entry.subjectId))) {
        const lines = entries.filter((entry) => entry.subjectId === subjectId).map((entry) => entry.line);
        for (let i = 0; i < lines.length; i += LINES_PER_CARD) await send(lines.slice(i, i + LINES_PER_CARD), subjectId);
      }
      if (skipped) await send([`Pominięto ${plural(skipped, 'zdarzenie', 'zdarzenia', 'zdarzeń')}.`], null);
    }
  }

  function onAuditEntry(entry: GuildAuditLogsEntry, guild: Guild): void {
    // Akcje bota opisują jego własne funkcje. Tutaj powstałby drugi wpis o tym samym.
    if (entry.executorId === ctx.client.user?.id || isPrivate(entry, guild)) return;
    const by = entry.executorId ? `przez <@${entry.executorId}>` : 'nie wiadomo przez kogo';
    const punished = (what: string) => add(guild, 'moderation', entry.targetId, `${what}: <@${entry.targetId}>, ${by}`);

    if (isAction(entry, AuditLogEvent.MemberKick)) punished('Wyrzucenie');
    else if (isAction(entry, AuditLogEvent.MemberBanAdd)) punished('Ban');
    else if (isAction(entry, AuditLogEvent.MemberBanRemove)) punished('Zdjęcie bana');
    else if (isAction(entry, AuditLogEvent.MemberUpdate)) {
      const timeout = entry.changes.find((change) => change.key === 'communication_disabled_until');
      if (timeout) punished(timeout.new ? `Przerwa do ${discordTime(Date.parse(String(timeout.new)))}` : 'Koniec przerwy');
    } else if (isAction(entry, AuditLogEvent.MessageDelete)) {
      const { channel, count } = entry.extra;
      add(guild, 'moderation', entry.targetId, `Usunięte wiadomości: ${count}, autor <@${entry.targetId}>, kanał <#${channel.id}>, ${by}`);
    } else if (isAction(entry, AuditLogEvent.MessageBulkDelete)) {
      add(guild, 'moderation', null, `Usunięte zbiorczo wiadomości: ${entry.extra.count}, kanał <#${entry.targetId}>, ${by}`);
    } else {
      const change = SERVER_CHANGES[entry.action];
      if (change) add(guild, 'server', null, `${change.label}${targetOf(entry, change.mention)}, ${by}`);
    }
  }

  /** Dzienniki i tickety. Wpis o kanale ze skargą zdradziłby, że ktoś się skarży. */
  function isPrivate(entry: GuildAuditLogsEntry, guild: Guild): boolean {
    const hidden = privateChannelIds(ctx, guild);
    const channelChange = entry.changes.find((change) => change.key === 'channel_id');
    const inChannel = isAction(entry, AuditLogEvent.MessageDelete) ? entry.extra.channel.id : null;
    return [entry.targetId, inChannel, channelChange?.old, channelChange?.new].some((id) => {
      if (typeof id !== 'string') return false;
      const parentId = guild.channels.cache.get(id)?.parentId;
      return hidden.includes(id) || (parentId != null && hidden.includes(parentId));
    });
  }

  return {
    add,
    job: { name: 'event-log', everyMs: 2 * SECOND, run: flush } satisfies Job,

    /** Rola z panelu albo rola startowa dostała za duże uprawnienia. Raz na godzinę wystarczy. */
    warnUnsafeRole(role: Role): void {
      if (Date.now() - (warnedAt.get(role.id) ?? 0) < HOUR) return;
      warnedAt.set(role.id, Date.now());
      add(role.guild, 'server', null, `Bot nie nadaje już roli <@&${role.id}>, bo przestała być bezpieczna. Powód pokaże \`/autorola sprawdz\` albo \`/panel-rol lista\`.`);
    },

    register(): void {
      on(ctx, Events.GuildAuditLogEntryCreate, onAuditEntry);
      on(ctx, Events.GuildMemberAdd, ({ id, guild, user }) => {
        const isNew = Date.now() - user.createdTimestamp < NEW_ACCOUNT;
        add(guild, 'members', id, `Dołączenie: <@${id}>${isNew ? ', nowe konto, młodsze niż 7 dni' : ''}`);
      });
      on(ctx, Events.GuildMemberRemove, ({ id, guild }) => add(guild, 'members', id, `Wyjście: <@${id}>`));
    },
  };
}

export type EventLog = ReturnType<typeof createEventLog>;

function targetOf(entry: GuildAuditLogsEntry, mention?: '#' | '@&'): string {
  if (mention) return ` <${mention}${entry.targetId}>`;
  const name = entry.changes.find((change) => change.key === 'name');
  const text = name?.new ?? name?.old;
  return typeof text === 'string' ? ` „${safeLine(text, 100)}”` : '';
}
