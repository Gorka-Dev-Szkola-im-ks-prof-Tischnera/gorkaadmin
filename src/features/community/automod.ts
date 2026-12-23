import {
  AutoModerationActionType,
  AutoModerationRuleEventType,
  AutoModerationRuleKeywordPresetType,
  AutoModerationRuleTriggerType as Trigger,
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type AutoModerationActionOptions,
  type AutoModerationRule,
  type AutoModerationTriggerMetadataOptions,
  type ChatInputCommandInteraction,
  type Collection,
  type Guild,
  type SlashCommandStringOption,
} from 'discord.js';
import { requireBotPermission, requirePermission } from '../../core/permissions.js';
import { deferPrivate, respond } from '../../core/respond.js';
import type { AppContext, Command } from '../../core/types.js';
import { card } from '../../core/ui.js';
import { Bindings } from '../../settings/sections.js';

/** Po tym początku nazwy i po autorze poznajemy swoje reguły. Dlatego nie zapisujemy ich w bazie. */
const PREFIX = 'GórkaAdmin:';
const ALL = 'wszystkie';

interface RuleTemplate {
  trigger: Trigger;
  /** Ile reguł tego typu Discord pozwala mieć na serwerze. */
  limit: number;
  metadata?: AutoModerationTriggerMetadataOptions;
  /** To widzi osoba, której wiadomość została zatrzymana. Najwyżej 150 znaków. */
  message: string;
  timeoutSeconds?: number;
  note?: string;
}

const TEMPLATES: Record<string, RuleTemplate> = {
  spam: { trigger: Trigger.Spam, limit: 1, message: 'Ta wiadomość wygląda na spam, więc nie została wysłana. Jeśli to pomyłka, napisz do moderacji.' },
  wzmianki: {
    trigger: Trigger.MentionSpam,
    limit: 1,
    metadata: { mentionTotalLimit: 8 },
    message: 'W jednej wiadomości możesz oznaczyć najwyżej 8 osób i ról. Napisz ją z mniejszą liczbą wzmianek.',
    timeoutSeconds: 600,
  },
  wulgaryzmy: {
    trigger: Trigger.KeywordPreset,
    limit: 1,
    metadata: { presets: [AutoModerationRuleKeywordPresetType.Slurs, AutoModerationRuleKeywordPresetType.SexualContent] },
    message: 'Ta wiadomość zawiera słowa, których tu nie używamy, więc nie została wysłana.',
    note: 'Gotowa lista Discorda jest głównie angielska. Polskie słowa dodasz własną regułą w ustawieniach serwera, w części AutoMod.',
  },
  zaproszenia: {
    trigger: Trigger.Keyword,
    limit: 6,
    metadata: { regexPatterns: ['discord(?:app)?\\.(?:gg|com/invite)/[\\w-]+'] },
    message: 'Zaproszenia na inne serwery są tu wyłączone. Jeśli chcesz coś polecić, zapytaj moderację.',
  },
};

const withRule = (description: string) => (option: SlashCommandStringOption) =>
  option.setName('regula').setDescription(description).setRequired(true).addChoices([...Object.keys(TEMPLATES), ALL].map((name) => ({ name, value: name })));

const command = new SlashCommandBuilder()
  .setName('automod')
  .setDescription('Automatyczna moderacja wbudowana w Discorda')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) => sub.setName('status').setDescription('Pokaż, które reguły są włączone'))
  .addSubcommand((sub) => sub.setName('wlacz').setDescription('Włącz regułę albo odśwież jej ustawienia').addStringOption(withRule('Co bot ma zatrzymywać')))
  .addSubcommand((sub) => sub.setName('wylacz').setDescription('Wyłącz regułę').addStringOption(withRule('Czego bot ma już nie zatrzymywać')));

type Rules = Collection<string, AutoModerationRule>;

export function createAutomod(ctx: AppContext) {
  async function execute(interaction: ChatInputCommandInteraction<'cached'>): Promise<void> {
    const { guild, options } = interaction;
    requirePermission(interaction.member, 'ManageGuild');
    requireBotPermission(guild, 'ManageGuild');
    await deferPrivate(interaction);

    const action = options.getSubcommand();
    const choice = options.getString('regula') ?? ALL;
    const names = choice === ALL ? Object.keys(TEMPLATES) : [choice];
    // Dwie osoby naraz nie mogą utworzyć tej samej reguły dwa razy.
    const lines = await ctx.locks.run(`automod:${guild.id}`, async () => {
      const rules = await guild.autoModerationRules.fetch();
      const results: string[] = [];
      for (const name of names) {
        const template = TEMPLATES[name];
        if (!template) continue;
        const result = action === 'wlacz' ? await enable(guild, rules, name, template) : action === 'wylacz' ? await disable(rules, template) : state(rules, template);
        results.push(`**${name}**: ${result}`);
      }
      return results;
    });
    await respond(interaction, card({ title: 'AutoMod', body: lines.join('\n') }));
  }

  async function enable(guild: Guild, rules: Rules, name: string, template: RuleTemplate): Promise<string> {
    const settings = {
      name: `${PREFIX} ${name}`,
      eventType: AutoModerationRuleEventType.MessageSend,
      ...(template.metadata && { triggerMetadata: template.metadata }),
      actions: actionsFor(template),
      exemptRoles: [ctx.settings.get(guild.id, Bindings).moderatorRoleId].filter((id) => id !== null && guild.roles.cache.has(id)) as string[],
      enabled: true,
      reason: 'Polecenie /automod wlacz',
    };
    const existing = ours(rules, template);
    const problem = existing ? null : whyNoRoom(rules, template);
    if (problem) return problem;
    if (existing) await existing.edit(settings);
    else await guild.autoModerationRules.create({ ...settings, triggerType: template.trigger });
    return ['włączona.', template.note].filter(Boolean).join(' ');
  }

  async function disable(rules: Rules, template: RuleTemplate): Promise<string> {
    const existing = ours(rules, template);
    if (!existing) return whyNoRoom(rules, template) ?? 'nie była włączona.';
    await existing.edit({ enabled: false, reason: 'Polecenie /automod wylacz' });
    return 'wyłączona.';
  }

  function state(rules: Rules, template: RuleTemplate): string {
    const existing = ours(rules, template);
    if (existing) return existing.enabled ? 'włączona.' : 'wyłączona.';
    return whyNoRoom(rules, template) ?? 'wyłączona.';
  }

  const ours = (rules: Rules, template: RuleTemplate) =>
    rules.find((rule) => rule.triggerType === template.trigger && rule.creatorId === ctx.client.user?.id && rule.name.startsWith(PREFIX));

  /**
   * Bez alertów na kanał, choć Discord je umie: skopiowałyby moderatorom całą wiadomość, także z poufnego ticketu,
   * a bot nie umiałby jej potem usunąć.
   */
  function actionsFor(template: RuleTemplate): AutoModerationActionOptions[] {
    const actions: AutoModerationActionOptions[] = [{ type: AutoModerationActionType.BlockMessage, metadata: { customMessage: template.message } }];
    if (template.timeoutSeconds) actions.push({ type: AutoModerationActionType.Timeout, metadata: { durationSeconds: template.timeoutSeconds } });
    return actions;
  }

  return { command: { data: command, execute } satisfies Command };
}

/** Zdanie, gdy miejsce na regułę zajęły reguły ustawione ręcznie albo przez innego bota. Cudzych nie ruszamy. */
function whyNoRoom(rules: Rules, { trigger, limit }: RuleTemplate): string | null {
  if (rules.filter((rule) => rule.triggerType === trigger).size < limit) return null;
  return limit === 1
    ? 'na serwerze jest już inna reguła tego typu, a Discord pozwala tylko na jedną. Zostawiam ją bez zmian.'
    : `na serwerze jest już ${limit} reguł tego typu i Discord nie pozwala na więcej. Zostawiam je bez zmian.`;
}
