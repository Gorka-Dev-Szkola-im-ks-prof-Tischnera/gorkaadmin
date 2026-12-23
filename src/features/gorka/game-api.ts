import { z } from 'zod';
import type { AppContext } from '../../core/types.js';

/** Gra jest zamknięta, nie odpowiada albo nie zna tokenu bota. Szczegóły są w logach. */
export class GameUnavailable extends Error {}

const Season = z.object({ label: z.string(), endsAt: z.string().nullable() }).nullable();
const Health = z.object({
  season: Season,
  totalPlayers: z.number(),
  activeToday: z.number(),
  puzzle: z.object({ date: z.string(), available: z.boolean(), nextAt: z.string() }),
});
const Entry = z.object({ rank: z.number(), displayName: z.string(), value: z.number() });
const Leaderboard = z.object({ available: z.boolean().optional(), entries: z.array(Entry) });
const Player = z.object({
  username: z.string(),
  displayName: z.string(),
  level: z.number(),
  rank: z.number(),
  totalScore: z.number(),
  gamesPlayed: z.number(),
  wins: z.number(),
  puzzlesSolved: z.number(),
  streak: z.number(),
  elo: z.number(),
  eloTitle: z.string(),
});
const Failure = z.object({ error: z.string(), username: z.string().optional() });

export type Health = z.infer<typeof Health>;
export type Player = z.infer<typeof Player>;
export type Board = 'global' | 'elo' | 'puzzle' | 'streak';

/** API GórkaGuessera dla bota (`/api/bot/*` w repo gorkaguesser-recoded). */
export class GameApi {
  readonly siteUrl: string;

  constructor(private readonly ctx: AppContext) {
    this.siteUrl = ctx.links.GORKAGUESSER_URL;
  }

  health = () => this.read('/api/bot/health', Health);
  leaderboard = (board: Board) => this.read(`/api/bot/leaderboard?${new URLSearchParams({ board, limit: '10' }).toString()}`, Leaderboard);

  async player(by: { username: string } | { discordId: string }): Promise<Player | null> {
    const { status, body } = await this.call(`/api/bot/player?${new URLSearchParams(by).toString()}`);
    if (status === 404 && Failure.safeParse(body).data?.error === 'NOT_FOUND') return null;
    return this.parse(status, body, Player);
  }

  /** Jednorazowy adres, pod którym zalogowany gracz zgadza się na połączenie kont. */
  async startLink(discordId: string, discordTag: string): Promise<{ url: string } | { linkedTo: string } | 'slow-down'> {
    const { status, body } = await this.call('/api/bot/link/start', { discordId, discordTag });
    const failure = Failure.safeParse(body).data;
    if (status === 409 && failure?.username) return { linkedTo: failure.username };
    if (status === 429) return 'slow-down';
    const { url } = this.parse(status, body, z.object({ url: z.url() }));
    // Adres trafia pod przycisk, więc nie może prowadzić nigdzie indziej niż do gry.
    if (new URL(url).origin !== new URL(this.siteUrl).origin) throw this.unavailable('link do innej strony', status);
    return { url };
  }

  async unlink(discordId: string): Promise<boolean> {
    const { status, body } = await this.call('/api/bot/link/unlink', { discordId });
    if (status === 404 && Failure.safeParse(body).data?.error === 'NOT_LINKED') return false;
    this.parse(status, body, z.object({ ok: z.literal(true) }));
    return true;
  }

  private async read<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    const { status, body } = await this.call(path);
    return this.parse(status, body, schema);
  }

  private async call(path: string, post?: object): Promise<{ status: number; body: unknown }> {
    const token = this.ctx.links.GORKAGUESSER_BOT_TOKEN;
    if (!token) throw new GameUnavailable('Brakuje GORKAGUESSER_BOT_TOKEN');
    try {
      const response = await fetch(new URL(path, this.siteUrl), {
        headers: { authorization: `Bearer ${token}`, ...(post && { 'content-type': 'application/json' }) },
        ...(post && { method: 'POST', body: JSON.stringify(post) }),
        // Przekierowanie wyniosłoby token pod inny adres.
        redirect: 'error',
        signal: AbortSignal.timeout(8_000),
      });
      return { status: response.status, body: await response.json().catch(() => null) };
    } catch (err) {
      this.ctx.log.warn({ err }, 'GórkaGuesser nie odpowiada');
      throw new GameUnavailable('Brak odpowiedzi');
    }
  }

  private parse<T>(status: number, body: unknown, schema: z.ZodType<T>): T {
    const result = schema.safeParse(body);
    if (status !== 200 || !result.success) throw this.unavailable('nieoczekiwana odpowiedź', status);
    return result.data;
  }

  private unavailable(why: string, status: number): GameUnavailable {
    // Przed premierą pod tym adresem jest samo odliczanie, więc 404 to nie awaria.
    if (status !== 404) this.ctx.log.warn({ status, why }, 'GórkaGuesser odpowiedział inaczej, niż powinien');
    return new GameUnavailable(why);
  }
}
