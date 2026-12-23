import type { Guild } from 'discord.js';
import { botCanPost } from '../../core/permissions.js';
import { plural, safeLine } from '../../core/text.js';
import { DAY, discordTime, MINUTE } from '../../core/time.js';
import type { AppContext, Job } from '../../core/types.js';
import { card, row, type Card } from '../../core/ui.js';
import { GameNews } from '../../settings/sections.js';
import { GameUnavailable, type GameApi, type Health } from './game-api.js';
import { LAUNCH, playButton } from './game.js';

/** Na tyle dni przed premierą bot o niej przypomina. */
const COUNTDOWN_DAYS = [7, 3, 1];

/** Wpisy na kanale gry: odliczanie, premiera i codzienna układanka. */
export function createGameNews(ctx: AppContext, api: GameApi): Job {
  /** Zapis idzie przed wysłaniem. Po awarii lepiej stracić jeden wpis, niż wysłać go dwa razy. */
  async function post(guild: Guild, done: Partial<Record<'countdown' | 'puzzle', string>> & { launched?: boolean }, message: Card): Promise<void> {
    const channel = guild.channels.cache.get(ctx.settings.get(guild.id, GameNews).channelId ?? '');
    if (!channel?.isSendable() || !botCanPost(channel)) return;
    ctx.settings.update(guild.id, GameNews, done);
    await channel.send(message);
  }

  async function run(guild: Guild, health: Health | null): Promise<void> {
    const state = ctx.settings.get(guild.id, GameNews);
    if (!state.channelId) return;
    if (Date.now() < LAUNCH) {
      const days = Math.ceil((LAUNCH - Date.now()) / DAY);
      if (!COUNTDOWN_DAYS.includes(days) || state.countdown === String(days)) return;
      const body = `Wersja 3.0 i sezon „Plan lekcji” ruszają ${discordTime(LAUNCH, 'F')}.`;
      return post(guild, { countdown: String(days) }, card({ title: `Do powrotu GórkaGuessera ${days === 1 ? 'został' : days < 5 ? 'zostały' : 'zostało'} ${plural(days, 'dzień', 'dni', 'dni')}`, body, rows: [row(playButton(api.siteUrl, 'Zobacz odliczanie'))] }));
    }
    if (!health) return;
    if (!state.launched) {
      const season = health.season ? ` Trwa ${safeLine(health.season.label)}.` : '';
      return post(guild, { launched: true, puzzle: health.puzzle.date }, card({ tone: 'success', title: 'GórkaGuesser 3.0 działa', body: `Gra jest otwarta.${season} Połącz konto przez \`/gra polacz\`, a najlepszych zobaczysz w \`/gra ranking\`.`, rows: [row(playButton(api.siteUrl, 'Zagraj'))] }));
    }
    if (health.puzzle.available && state.puzzle !== health.puzzle.date) {
      await post(guild, { puzzle: health.puzzle.date }, card({ title: 'Nowa układanka dnia', body: `Następna ${discordTime(Date.parse(health.puzzle.nextAt), 'R')}. Wyniki: \`/gra ranking\`, rodzaj „Dzisiejsza układanka”.`, rows: [row(playButton(new URL('/puzzle', api.siteUrl).href, 'Ułóż'))] }));
    }
  }

  return {
    name: 'gra',
    everyMs: 10 * MINUTE,
    async run() {
      const guilds = ctx.guildIds.flatMap((id) => ctx.client.guilds.cache.get(id) ?? []).filter((guild) => guild.available && ctx.settings.get(guild.id, GameNews).channelId);
      if (!guilds.length) return;
      let health: Health | null = null;
      try {
        if (Date.now() >= LAUNCH) health = await api.health();
      } catch (err) {
        if (!(err instanceof GameUnavailable)) throw err;
      }
      for (const guild of guilds) {
        try {
          await run(guild, health);
        } catch (err) {
          ctx.log.error({ err, guildId: guild.id }, 'Nie udało się wysłać wpisu o grze');
        }
      }
    },
  };
}
