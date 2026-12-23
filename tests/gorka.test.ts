/** GórkaGuesser (/gra) i GorkaAPI (/weryfikacja). Oba serwisy udaje mały serwer HTTP. */
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PermissionFlagsBits as P } from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DAY } from '../src/core/time.js';
import { Bindings, GameNews } from '../src/settings/sections.js';
import { textOf, type FakeRole, type FakeUser } from './support/fake-discord.js';
import { startScene, type Scene } from './support/scene.js';
import { walk } from './support/validate.js';

type Reply = { status?: number; body: unknown };
type Seen = { path: string; auth: string | undefined; body: string };

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function serve(answer: (path: string, seen: Seen) => Reply): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const read = async (request: IncomingMessage) => {
    let text = '';
    for await (const chunk of request) text += String(chunk);
    return text;
  };
  const server = createServer((request, response) => {
    void read(request).then((body) => {
      const item = { path: request.url ?? '', auth: request.headers.authorization, body };
      seen.push(item);
      const { status = 200, body: reply } = answer(item.path, item);
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => new Promise((resolve) => server.close(() => resolve())));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

const linksIn = (message: { components: unknown[] }) => [...walk(message.components as never)].flatMap((item) => ((item as { url?: string }).url ? [(item as { url: string }).url] : []));

// ---- GórkaGuesser ------------------------------------------------------------

const TOKEN = 'token-gry-do-testow';
const PLAYER = { username: 'ala_gra', displayName: '[Ala](https://zly.example)', level: 7, rank: 3, totalScore: 9000, gamesPlayed: 20, wins: 4, puzzlesSolved: 5, streak: 2, elo: 1100, eloTitle: 'Uczeń' };
const HEALTH = { ok: true, season: { label: 'Sezon „Plan lekcji”', endsAt: '2027-06-25T00:00:00Z' }, totalPlayers: 120, activeToday: 14, puzzle: { date: '2027-01-11', available: true, nextAt: '2027-01-12T00:00:00Z' } };

async function withGame(answers: Record<string, Reply> = {}, token: string | undefined = TOKEN) {
  const game = await serve((path) => answers[path.split('?')[0]?.replace('/api/bot/', '') ?? ''] ?? { status: 404, body: null });
  const t = await startScene({ links: { GORKAGUESSER_URL: game.url, ...(token && { GORKAGUESSER_BOT_TOKEN: token }) } });
  return { ...t, game };
}
const gra = (t: Scene, sub: string, options = {}, who: FakeUser = t.users.ala) => t.run(t.discord.command(who.id, `gra ${sub}`, options));

describe('/gra', () => {
  it('ranking widzą wszyscy, a nicki nie formatują wiadomości', async () => {
    const t = await withGame({ leaderboard: { body: { entries: [{ rank: 1, displayName: '**Olek** @everyone', value: 12 }] } } });
    const outcome = await gra(t, 'ranking', { rodzaj: 'elo' });
    expect(outcome.isPrivate).toBe(false);
    expect(outcome.text).toContain('\\*\\*Olek\\*\\*');
    expect(outcome.text).toContain('12 ELO');
    expect(t.game.seen).toEqual([{ path: '/api/bot/leaderboard?board=elo&limit=10', auth: `Bearer ${TOKEN}`, body: '' }]);
  });

  it('profil: własny po Discordzie, cudzy po nicku, a brak gracza to zwykły komunikat', async () => {
    const t = await withGame({ player: { body: PLAYER } });
    const own = await gra(t, 'profil');
    expect(own.isPrivate).toBe(true);
    expect(own.text).toContain('7 (miejsce 3)');
    expect(own.text).not.toContain('[Ala](');
    await gra(t, 'profil', { nick: 'olek&board=x' });
    expect(t.game.seen.map(({ path }) => path)).toEqual([`/api/bot/player?discordId=${t.users.ala.id}`, '/api/bot/player?username=olek%26board%3Dx']);

    const none = await withGame({ player: { status: 404, body: { error: 'NOT_FOUND' } } });
    expect((await gra(none, 'profil')).text).toContain('/gra polacz');
    expect((await gra(none, 'profil', { nick: 'x' })).text).toContain('Nie ma gracza');
  });

  it('łączy konto prywatnym linkiem i nie przepuszcza linku do obcej strony', async () => {
    const answers: Record<string, Reply> = { player: { body: PLAYER } };
    const t = await withGame(answers);
    answers['link/start'] = { body: { token: 'x', url: `${t.game.url}/link/discord?token=x` } };
    const outcome = await gra(t, 'polacz');
    expect(outcome.isPrivate).toBe(true);
    expect(linksIn(outcome.last)).toEqual([`${t.game.url}/link/discord?token=x`]);
    expect(JSON.parse(t.game.seen[0]?.body ?? '')).toEqual({ discordId: t.users.ala.id, discordTag: t.users.ala.username });
    expect((await t.run(t.discord.click(t.users.ala.id, outcome.last, 'Gotowe, sprawdź'))).text).toContain('ala\\_gra');

    answers['link/start'] = { body: { url: 'https://zly.example/link' } };
    expect(linksIn((await gra(t, 'polacz')).last).join()).not.toContain('zly');
    answers['link/start'] = { status: 409, body: { error: 'ALREADY_LINKED', username: 'ala_gra' } };
    expect((await gra(t, 'polacz')).text).toContain('już połączony');
    answers['link/unlink'] = { status: 404, body: { error: 'NOT_LINKED' } };
    expect((await gra(t, 'rozlacz')).text).toContain('nie było połączone');
  });

  it('przed premierą pokazuje odliczanie, a po niej mówi o awarii', async () => {
    const t = await withGame();
    expect((await gra(t, 'info')).text).toContain('teraz nie odpowiada');
    vi.setSystemTime(new Date('2026-12-24T12:00:00+01:00'));
    expect((await gra(t, 'info')).text).toContain('wraca 1 stycznia');
    const noToken = await withGame({ health: { body: HEALTH } }, '');
    expect((await gra(noToken, 'ranking')).text).toContain('wraca 1 stycznia');
    expect(noToken.game.seen).toEqual([]);
    expect(t.logs.join('')).not.toContain(TOKEN);
  });
});

describe('wpisy o grze', () => {
  const posts = (t: Scene) => t.discord.messagesIn(t.channels.general.id).map(textOf);

  it('odlicza, ogłasza premierę i codziennie jedną układankę', async () => {
    const answers: Record<string, Reply> = {};
    const t = await withGame(answers);
    vi.setSystemTime(new Date('2026-12-25T12:00:00+01:00'));
    await t.job('gra');
    expect(posts(t)).toEqual([]);
    expect((await t.run(t.discord.command(t.users.admin.id, 'ustawienia gra', { kanal: t.channels.general.id }))).text).toContain('odliczanie');
    for (let i = 0; i < 2; i++) await t.job('gra');
    expect(posts(t)).toHaveLength(1);
    expect(posts(t)[0]).toContain('zostało 7 dni');

    // Premiera, ale gra jeszcze nie wstała.
    vi.setSystemTime(new Date('2027-01-01T00:05:00+01:00'));
    await t.job('gra');
    expect(posts(t)).toHaveLength(1);
    answers.health = { body: HEALTH };
    for (let i = 0; i < 2; i++) await t.job('gra');
    expect(posts(t)[1]).toContain('GórkaGuesser 3.0 działa');
    answers.health = { body: { ...HEALTH, puzzle: { ...HEALTH.puzzle, date: '2027-01-12' } } };
    for (let i = 0; i < 2; i++) await t.job('gra');
    expect(posts(t)).toHaveLength(3);
    expect(posts(t)[2]).toContain('Nowa układanka dnia');
  });

  it('nie ustawi kanału, na którym ta osoba nie może pisać', async () => {
    const t = await withGame();
    const manager = t.discord.addMember('Zarzad', [t.discord.addRole('Zarząd', { permissions: P.ManageGuild, position: 35 })]);
    await t.settle();
    expect((await t.run(t.discord.command(manager.id, 'ustawienia gra', { kanal: t.channels.caseLog.id }))).text).toContain('Nie masz w kanale');
    expect(t.ctx.settings.get(t.guildId, GameNews).channelId).toBeNull();
  });
});

// ---- GorkaAPI ----------------------------------------------------------------

interface SchoolScene extends Scene {
  school: { url: string; seen: Seen[] };
  verified: FakeRole;
}

/** GorkaAPI, które jak prawdziwe sprawdza PKCE i sekret. Kod to `<konto>-<challenge>`. */
async function withSchool(): Promise<SchoolScene> {
  const school = await serve((path, { auth, body }) => {
    if (path === '/userinfo') return { body: { sub: auth?.replace('Bearer ', '') } };
    const form = new URLSearchParams(body);
    const [account, ...challenge] = (form.get('code') ?? '').split('~');
    const good = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') === challenge.join('~');
    if (auth !== `Basic ${Buffer.from(`app_test:${'s'.repeat(32)}`).toString('base64')}`) return { status: 401, body: { error: 'invalid_client' } };
    return good ? { body: { access_token: account } } : { status: 400, body: { error: 'invalid_grant' } };
  });
  const t = await startScene({ links: { GORKAAPI_URL: school.url, GORKAAPI_CLIENT_ID: 'app_test', GORKAAPI_CLIENT_SECRET: 's'.repeat(32) } });
  const verified = t.discord.addRole('Uczeń', { position: 2 });
  await t.settle();
  await t.run(t.discord.command(t.users.admin.id, 'ustawienia weryfikacja', { rola: verified.id }));
  return { ...t, school, verified };
}

const rolesOf = (t: Scene, user: FakeUser) => t.discord.guild.members.get(user.id)?.roles ?? [];
const rows = (t: Scene) => t.ctx.db.prepare('SELECT user_id FROM verifications').pluck().all();

/** Zaczyna weryfikację. Oddaje kod, który pokazałaby strona po zalogowaniu na konto `account`. */
async function begin(t: SchoolScene, user: FakeUser, account: string) {
  const card = await t.run(t.discord.command(user.id, 'weryfikacja'));
  const url = new URL(linksIn(card.last)[0] ?? '');
  return { card, url, code: `${account}~${url.searchParams.get('code_challenge')}.${url.searchParams.get('state')}` };
}

async function enter(t: SchoolScene, user: FakeUser, card: Awaited<ReturnType<typeof begin>>['card'], code: string) {
  const form = await t.run(t.discord.click(user.id, card.last, 'Wpisz kod'));
  if (!form.modal) throw new Error(form.text);
  return t.run(t.discord.submit(user.id, form.modal, { 'Wklej kod ze strony': code }, t.channels.general.id));
}

describe('/weryfikacja', () => {
  it('po potwierdzeniu daje rolę i prosi GorkaAPI tylko o openid', async () => {
    const t = await withSchool();
    const { card, url, code } = await begin(t, t.users.ala, 'konto-ali');
    expect(card.isPrivate).toBe(true);
    expect(url.searchParams.get('scope')).toBe('openid');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    const outcome = await enter(t, t.users.ala, card, code);
    expect(outcome.isPrivate).toBe(true);
    expect(outcome.text).toContain('Konto szkolne potwierdzone');
    expect(rolesOf(t, t.users.ala)).toEqual([t.verified.id]);
    expect(JSON.stringify(t.ctx.db.prepare('SELECT * FROM verifications').all())).not.toContain('konto-ali');
    expect(t.logs.join('')).not.toContain('konto-ali');

    // Drugie użycie oddaje rolę, gdy ktoś ją zabrał, i nie każe zaczynać od nowa.
    t.discord.setRoles(t.users.ala.id, []);
    await t.run(t.discord.command(t.users.ala.id, 'weryfikacja'));
    expect(rolesOf(t, t.users.ala)).toEqual([t.verified.id]);
  });

  it('odrzuca cudzy, zużyty i wygasły kod', async () => {
    const t = await withSchool();
    const ala = await begin(t, t.users.ala, 'konto-ali');
    const olek = await begin(t, t.users.olek, 'konto-olka');
    expect((await enter(t, t.users.olek, olek.card, ala.code)).text).toContain('Zacznij od nowa');
    expect((await enter(t, t.users.ala, ala.card, 'byle co')).text).toContain('Zacznij od nowa');
    await enter(t, t.users.ala, ala.card, ala.code);
    expect((await enter(t, t.users.ala, ala.card, ala.code)).text).toContain('Zacznij od nowa');
    t.advance(16 * 60_000);
    expect((await enter(t, t.users.olek, olek.card, olek.code)).text).toContain('Zacznij od nowa');
    expect(rows(t)).toEqual([t.users.ala.id]);
  });

  it('jedno konto szkolne potwierdza jedną osobę, a cofnięcie je zwalnia', async () => {
    const t = await withSchool();
    const ala = await begin(t, t.users.ala, 'wspolne');
    const done = await enter(t, t.users.ala, ala.card, ala.code);
    const first = await begin(t, t.users.olek, 'wspolne');
    expect((await enter(t, t.users.olek, first.card, first.code)).text).toContain('już inną osobę');
    expect(rolesOf(t, t.users.olek)).toEqual([]);

    await t.run(t.discord.click(t.users.ala.id, done.last, 'Cofnij weryfikację'));
    expect(rolesOf(t, t.users.ala)).toEqual([]);
    const second = await begin(t, t.users.olek, 'wspolne');
    await enter(t, t.users.olek, second.card, second.code);
    expect(rows(t)).toEqual([t.users.olek.id]);
  });

  it('wygasa po roku razem z rolą i znika po wyjściu z serwera', async () => {
    const t = await withSchool();
    for (const user of [t.users.ala, t.users.olek]) {
      const { card, code } = await begin(t, user, user.id);
      await enter(t, user, card, code);
    }
    t.discord.removeMember(t.users.olek.id);
    await t.settle();
    expect(rows(t)).toEqual([t.users.ala.id]);
    t.advance(366 * DAY);
    await t.job('retencja');
    expect(rows(t)).toEqual([]);
    expect(rolesOf(t, t.users.ala)).toEqual([]);
  });

  it('nie rozda roli, która dostała uprawnienia, ani nie działa bez konfiguracji', async () => {
    const t = await withSchool();
    const { card, code } = await begin(t, t.users.ala, 'konto-ali');
    t.discord.editRole(t.verified.id, { permissions: P.ManageMessages });
    await t.settle();
    expect((await enter(t, t.users.ala, card, code)).text).toContain('wstrzymana');
    expect(rolesOf(t, t.users.ala)).toEqual([]);
    expect((await t.run(t.discord.command(t.users.admin.id, 'ustawienia weryfikacja', { rola: t.roles.moderator.id }))).text).toContain('Wybierz zwykłą rolę');

    const off = await startScene();
    off.ctx.settings.update(off.guildId, Bindings, { verifiedRoleId: off.discord.addRole('Uczeń').id });
    await off.settle();
    expect((await off.run(off.discord.command(off.users.ala.id, 'weryfikacja'))).text).toContain('nie jest jeszcze włączona');
  });
});
