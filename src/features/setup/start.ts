import { ButtonBuilder, ButtonStyle, ChannelType, type ButtonInteraction, type ChatInputCommandInteraction, type Guild } from 'discord.js';
import { customId } from '../../core/custom-id.js';
import { REQUIRED_PERMISSIONS, requireBotPermission, requirePermission } from '../../core/permissions.js';
import { deferPrivate } from '../../core/respond.js';
import { plural } from '../../core/text.js';
import type { AppContext } from '../../core/types.js';
import { card, row, type Card } from '../../core/ui.js';
import { Bindings, General } from '../../settings/sections.js';
import { buildPlan, runPlan, type Step } from './plan.js';

const BEFORE = { create: 'utworzę', adopt: 'przejmę istniejący', exists: 'już jest', problem: 'problem' };
const AFTER = { create: 'zrobione', adopt: 'przejęte', exists: 'już jest', problem: 'problem' };

/** `/konfiguracja start`: najpierw plan, a zmiany dopiero po kliknięciu. */
export function createStart(ctx: AppContext) {
  function check(interaction: ChatInputCommandInteraction<'cached'> | ButtonInteraction<'cached'>): void {
    requirePermission(interaction.member, 'Administrator');
    requireBotPermission(interaction.guild, ...REQUIRED_PERMISSIONS);
  }

  async function showPlan(interaction: ChatInputCommandInteraction<'cached'>): Promise<void> {
    check(interaction);
    await deferPrivate(interaction);
    await interaction.editReply(planCard(ctx, interaction.guild, await buildPlan(ctx, interaction.guild)));
  }

  async function run(interaction: ButtonInteraction<'cached'>): Promise<void> {
    check(interaction);
    const { guild } = interaction;
    // Przyciski znikają od razu, żeby nikt nie kliknął drugi raz.
    await interaction.update(card({ title: 'Konfiguruję serwer', body: 'To potrwa kilka sekund. Wynik pokaże się tutaj.' }));
    const steps = await ctx.locks.run(`setup:${guild.id}`, () => runPlan(ctx, guild));
    await interaction.editReply(resultCard(ctx, guild, steps));
  }

  async function cancel(interaction: ButtonInteraction<'cached'>): Promise<void> {
    requirePermission(interaction.member, 'Administrator');
    await interaction.update(card({ tone: 'neutral', body: 'Anulowano. Niczego nie zmieniłem.' }));
  }

  return { showPlan, run, cancel };
}

const list = (steps: Step[], labels: Record<Step['status'], string>) =>
  steps.map(({ label, status, note }) => `- ${label}: **${labels[status]}**${status === 'problem' ? `. ${note}` : ` (${note})`}`).join('\n');

function planCard(ctx: AppContext, guild: Guild, steps: Step[]): Card {
  const hasWork = steps.some((step) => step.status === 'create' || step.status === 'adopt');
  return card({
    title: 'Plan konfiguracji',
    body: [
      hasWork ? 'Sprawdź, co zrobię. Tego, co już jest, nie ruszam.' : 'Nie mam teraz nic do zrobienia.',
      list(steps, BEFORE),
      hiddenChannels(ctx, guild),
      ...(hasWork ? [] : [nextSteps(ctx, guild)]),
    ].filter(Boolean).join('\n\n'),
    ...(hasWork && {
      rows: [
        row(
          new ButtonBuilder().setCustomId(customId('setup.run')).setLabel('Zrób to').setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId(customId('setup.cancel')).setLabel('Anuluj').setStyle(ButtonStyle.Secondary),
        ),
      ],
    }),
  });
}

function resultCard(ctx: AppContext, guild: Guild, steps: Step[]): Card {
  const failed = steps.some((step) => step.status === 'problem');
  return card({
    tone: failed ? 'warning' : 'success',
    title: failed ? 'Nie wszystko się udało' : 'Serwer jest skonfigurowany',
    body: [
      list(steps, AFTER),
      failed && 'Popraw to, co opisałem wyżej, i uruchom `/konfiguracja start` jeszcze raz. Dokończę tylko to, czego brakuje.',
      nextSteps(ctx, guild),
    ].filter(Boolean).join('\n\n'),
  });
}

/** Kanał, którego bot nie widzi, nie ma dla niego nazwy, więc nie wiadomo, czy to nie ten, który bot chce założyć. */
function hiddenChannels(ctx: AppContext, guild: Guild): string {
  const bound = Object.values(ctx.settings.get(guild.id, Bindings));
  const hidden = guild.channels.cache.filter(({ id, type, viewable }) => (type === ChannelType.GuildText || type === ChannelType.GuildCategory) && !viewable && !bound.includes(id));
  if (hidden.size === 0) return '';
  const some = hidden.first(5).map((channel) => `<#${channel.id}>`).join(', ');
  const more = hidden.size > 5 ? ` i ${plural(hidden.size - 5, 'inny', 'inne', 'innych')}` : '';
  return `Bot nie widzi kanałów: ${some}${more}. Jeśli któryś z nich ma służyć do tego samego, daj botowi do niego dostęp i uruchom polecenie jeszcze raz. Inaczej powstanie drugi.`;
}

/** To, czego bot nie zrobi za administratora. */
function nextSteps(ctx: AppContext, guild: Guild): string {
  const moderator = guild.roles.cache.get(ctx.settings.get(guild.id, Bindings).moderatorRoleId ?? '');
  const steps = [
    !ctx.settings.get(guild.id, General).contact &&
      'Ustaw kontakt poza Discordem, np. `/ustawienia kontakt tekst:pani Kowalska, sala 12`. Bez niego nie wyślę panelu ticketów.',
    moderator && `Nadaj role ludziom i przesuń <@&${moderator.id}> nad role zwykłych członków. Moderator nie ukarze nikogo, kto stoi tak samo wysoko albo wyżej.`,
    moderator && !moderator.permissions.has('BanMembers') && `Rola <@&${moderator.id}> nie pozwala banować. Jeśli ma pozwalać, dodaj jej uprawnienie „Banowanie członków” w ustawieniach ról.`,
    'Na koniec uruchom `/konfiguracja sprawdz`.',
  ].filter((step) => typeof step === 'string');
  return `**Co dalej**\n${steps.map((step, index) => `${index + 1}. ${step}`).join('\n')}`;
}
