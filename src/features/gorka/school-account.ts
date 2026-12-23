import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { UserError } from '../../core/errors.js';
import { MINUTE } from '../../core/time.js';
import type { AppContext } from '../../core/types.js';

interface Attempt {
  state: string;
  verifier: string;
  expiresAt: number;
}

const DOWN = 'GorkaAPI teraz nie odpowiada. Spróbuj ponownie za kilka minut.';
const STALE = 'Ten kod wygasł, był już użyty albo nie jest Twój. Zacznij od nowa przez `/weryfikacja`.';

/**
 * Logowanie szkolnym kontem przez GorkaAPI (OAuth 2.0 z PKCE).
 *
 * Bot nie ma strony www, więc GorkaAPI odsyła na stronę statyczną z kodem, a uczeń wkleja go na Discordzie.
 * Kod bez `verifier` i sekretu bota jest bezużyteczny, a `state` wiąże go z osobą, która zaczęła.
 */
export class SchoolAccounts {
  /** Tylko w pamięci. Po restarcie bota wystarczy zacząć od nowa. */
  private readonly attempts = new Map<string, Attempt>();

  constructor(private readonly ctx: AppContext) {}

  get enabled(): boolean {
    const { GORKAAPI_CLIENT_ID, GORKAAPI_CLIENT_SECRET } = this.ctx.links;
    return Boolean(GORKAAPI_CLIENT_ID && GORKAAPI_CLIENT_SECRET);
  }

  /** Adres logowania dla tej osoby. Poprzednia próba przestaje działać. */
  start(person: string): string {
    const { GORKAAPI_URL, GORKAAPI_CLIENT_ID = '', GORKAAPI_REDIRECT_URI } = this.ctx.links;
    const now = Date.now();
    for (const [key, { expiresAt }] of this.attempts) if (expiresAt <= now) this.attempts.delete(key);
    const attempt = { state: randomBytes(16).toString('base64url'), verifier: randomBytes(32).toString('base64url'), expiresAt: now + 15 * MINUTE };
    this.attempts.set(person, attempt);
    const url = new URL('/authorize', GORKAAPI_URL);
    url.search = new URLSearchParams({
      client_id: GORKAAPI_CLIENT_ID,
      redirect_uri: GORKAAPI_REDIRECT_URI,
      response_type: 'code',
      // Samo potwierdzenie, że konto istnieje. O nazwisko, klasę i mail nie prosimy.
      scope: 'openid',
      state: attempt.state,
      code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url'),
      code_challenge_method: 'S256',
    }).toString();
    return url.href;
  }

  /** Zamienia wklejony kod na stałe ID konta w GorkaAPI. */
  async finish(person: string, pasted: string): Promise<string> {
    const attempt = this.attempts.get(person);
    const [code, state] = pasted.trim().split('.');
    if (!attempt || attempt.expiresAt <= Date.now() || !code || state !== attempt.state) throw new UserError(STALE);
    this.attempts.delete(person);

    const { GORKAAPI_CLIENT_ID = '', GORKAAPI_CLIENT_SECRET = '', GORKAAPI_REDIRECT_URI } = this.ctx.links;
    const token = await this.request('/token', {
      method: 'POST',
      headers: { authorization: `Basic ${Buffer.from(`${encodeURIComponent(GORKAAPI_CLIENT_ID)}:${encodeURIComponent(GORKAAPI_CLIENT_SECRET)}`).toString('base64')}` },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: GORKAAPI_REDIRECT_URI, code_verifier: attempt.verifier }),
    });
    if (token.status === 400 && z.object({ error: z.literal('invalid_grant') }).safeParse(token.body).success) throw new UserError(STALE);
    const { access_token } = this.expect(token, z.object({ access_token: z.string() }));
    const { sub } = this.expect(await this.request('/userinfo', { headers: { authorization: `Bearer ${access_token}` } }), z.object({ sub: z.string().min(1) }));
    return sub;
  }

  private async request(path: string, init: RequestInit): Promise<{ status: number; body: unknown }> {
    try {
      const response = await fetch(new URL(path, this.ctx.links.GORKAAPI_URL), { ...init, redirect: 'error', signal: AbortSignal.timeout(8_000) });
      return { status: response.status, body: await response.json().catch(() => null) };
    } catch (err) {
      this.ctx.log.warn({ err }, 'GorkaAPI nie odpowiada');
      throw new UserError(DOWN);
    }
  }

  private expect<T>({ status, body }: { status: number; body: unknown }, schema: z.ZodType<T>): T {
    const result = schema.safeParse(body);
    if (status === 200 && result.success) return result.data;
    // Treści odpowiedzi nie logujemy, bo może w niej być token.
    this.ctx.log.error({ status }, 'GorkaAPI odrzuciło żądanie. Sprawdź GORKAAPI_CLIENT_ID, GORKAAPI_CLIENT_SECRET i adres przekierowania');
    throw new UserError(DOWN);
  }
}
