import { RESTJSONErrorCodes, type ChatInputCommandInteraction, type Guild, type User } from 'discord.js';
import { sendDm } from '../../core/dm.js';
import { UserError, explainDiscordError, isDiscordError, isGone } from '../../core/errors.js';
import { explainJournal, writeJournal } from '../../core/journal.js';
import { respond } from '../../core/respond.js';
import type { AppContext } from '../../core/types.js';
import { card } from '../../core/ui.js';
import { caseCard, caseTitle, correctionCard, dmField, durationFields, noticeCard, warningsText } from './case-cards.js';
import { openCase, setDmState, setState, type Case, type CaseType } from './cases.js';

export interface Action {
  type: CaseType;
  target: User;
  reason: string;
  durationMs?: number;
  /** Kiedy napisać do ukaranej osoby. Przed wyrzuceniem i banem, bo potem Discord może już nie dostarczyć wiadomości. */
  notify?: 'before' | 'after';
  /** Akcja na Discordzie. Ostrzeżenie jest tylko wpisem w bazie, więc jej nie ma. */
  perform?: (auditReason: string) => Promise<unknown>;
}

/**
 * Wspólna droga wszystkich kar: zapis zamiaru, akcja na Discordzie, zapis wyniku, wiadomości.
 * Uprawnienia sprawdza polecenie tuż przed wywołaniem, bez żadnego `await` po drodze.
 */
export async function carryOut(ctx: AppContext, interaction: ChatInputCommandInteraction<'cached'>, action: Action): Promise<void> {
  const { guild, user: moderator } = interaction;
  let item = openCase(ctx.db, {
    guildId: guild.id,
    type: action.type,
    targetId: action.target.id,
    moderatorId: moderator.id,
    reason: action.reason,
    durationMs: action.durationMs ?? null,
  });
  const notify = async () => setDmState(ctx.db, item, await sendDm(ctx, action.target, noticeCard(ctx, guild, item)));

  if (action.notify === 'before') item = await notify();
  try {
    // Pełny powód zostaje w bazie i dzienniku moderacji. Dziennik Discorda czyta więcej osób i nie da się go wyczyścić.
    await action.perform?.(`Sprawa #${item.number}, moderator ${moderator.id}`);
    item = setState(ctx.db, item, 'done');
  } catch (err) {
    ctx.log.warn({ err, guildId: guild.id, number: item.number, type: item.type }, 'Discord nie wykonał kary');
    item = setState(ctx.db, item, isUnclear(err) ? 'unknown' : 'failed');
    if (item.state === 'failed') {
      if (item.dmState === 'sent') await sendDm(ctx, action.target, correctionCard(guild, item));
      throw new UserError(`${caseTitle(item)}. Nie udało się. ${explainDiscordError(err) ?? 'Discord odrzucił tę akcję. Sprawdź uprawnienia bota i spróbuj ponownie.'}`);
    }
  }
  if (action.notify === 'after' && item.state === 'done') item = await notify();

  const journalProblem = await logCase(ctx, guild, item);
  await respond(
    interaction,
    card({
      tone: item.state === 'done' ? 'success' : 'warning',
      title: caseTitle(item),
      body:
        item.state === 'done'
          ? `Gotowe. Osoba: <@${item.targetId}>, ${warningsText(ctx, guild.id, item.targetId)}.`
          : `Discord nie potwierdził, czy akcja wobec <@${item.targetId}> się udała. Sprawdź to na serwerze, zanim spróbujesz ponownie.`,
      fields: [...durationFields(item), ...(action.notify ? [dmField(item)] : []), ...(journalProblem ? [{ name: 'Dziennik moderacji', value: journalProblem }] : [])],
    }),
  );
}

/**
 * Czy po tym błędzie nie wiadomo, co się stało: przerwane połączenie, brak odpowiedzi, awaria Discorda.
 * „Nie ma takiej osoby” i „nie ma takiego bana” też, bo discord.js ponawia próby i pierwsza mogła się udać.
 */
function isUnclear(err: unknown): boolean {
  return !isDiscordError(err) || isDiscordError(err, RESTJSONErrorCodes.UnknownMember, RESTJSONErrorCodes.UnknownBan);
}

/** Wpis w dzienniku moderacji. Kara już się odbyła, więc kłopot z dziennikiem to tylko uwaga dla moderatora. */
export async function logCase(ctx: AppContext, guild: Guild, item: Case): Promise<string | null> {
  try {
    const result = await writeJournal(ctx, guild, 'case', caseCard(item), { userId: item.targetId, number: item.number });
    return result.ok ? null : explainJournal(result);
  } catch (err) {
    ctx.log.warn({ err, guildId: guild.id, number: item.number }, 'Nie udało się zapisać sprawy w dzienniku');
    return 'Nie udało się dodać wpisu. Sprawa jest zapisana i znajdziesz ją przez `/sprawa pokaz`.';
  }
}

/** Odświeża wpis w dzienniku po zmianie powodu albo uchyleniu. Ktoś mógł go już usunąć i to też jest w porządku. */
export async function updateCaseLog(ctx: AppContext, guild: Guild, item: Case): Promise<void> {
  const post = ctx.db
    .prepare("SELECT message_id AS messageId, channel_id AS channelId FROM posted_messages WHERE guild_id = ? AND kind = 'case' AND ref_number = ?")
    .get(guild.id, item.number) as { messageId: string; channelId: string } | undefined;
  const channel = guild.channels.cache.get(post?.channelId ?? '');
  if (!post || !channel?.isTextBased()) return;
  try {
    await channel.messages.edit(post.messageId, caseCard(item));
  } catch (err) {
    if (!isGone(err)) ctx.log.warn({ err, guildId: guild.id, number: item.number }, 'Nie udało się poprawić wpisu w dzienniku');
  }
}
