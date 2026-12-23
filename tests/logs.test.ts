/**
 * Kanarek: słowo KANAREK trafia do każdego pola, w które ktoś może coś wpisać, a Discord po kolei odrzuca
 * żądania bota. W logach nie może się pojawić ani to słowo, ani ID osoby, ani token interakcji.
 *
 * Nowa funkcja z polem tekstowym? Dopisz tu jej polecenie.
 */
import { AuditLogEvent } from 'discord.js';
import { afterEach, expect, it } from 'vitest';
import { MINUTE, SECOND } from '../src/core/time.js';
import type { FakeMessage, FakeUser, Outcome } from './support/fake-discord.js';
import { startScene, type Scene } from './support/scene.js';

const TEXT = 'KANAREK mieszka w szkole';

let t: Scene;

afterEach(() => {
  const logs = t.logs.join('\n');
  expect(JSON.stringify(t.discord.requests)).toContain('KANAREK');
  expect(logs).not.toContain('KANAREK');
  expect(logs).not.toContain('token-interakcji');
  for (const user of t.discord.users.values()) expect(logs).not.toContain(user.id);
});

/** Czeka na koniec akcji. Zegar idzie dalej, bo discord.js wysyła najwyżej 50 żądań na sekundę. */
async function act(outcome: Outcome): Promise<Outcome> {
  const seen = await t.run(outcome);
  t.advance(2 * SECOND);
  return seen;
}

const command = (user: FakeUser, path: string, options: Record<string, string | number | boolean> = {}, channelId = t.channels.general.id) =>
  act(t.discord.command(user.id, path, options, { channelId }));

const click = (user: FakeUser, message: FakeMessage, label: string) => act(t.discord.click(user.id, message, label));

/** Wpisuje kanarka w każde pole formularza. */
function fillIn(user: FakeUser, { modal }: Outcome): Promise<Outcome> {
  if (!modal) throw new Error('Bot nie pokazał formularza');
  const answers = Object.fromEntries(modal.components.flatMap((field) => (field.label ? [[field.label, TEXT]] : [])));
  return act(t.discord.submit(user.id, modal, answers, t.channels.general.id));
}

/** Discord odrzuca jedno żądanie. Sprawdza, że bot je wysłał i zapisał błąd, bo inaczej krok niczego by nie dowodził. */
async function rejected<T>(method: string, path: RegExp, action: () => Promise<T>): Promise<T> {
  const [requests, logs] = [t.discord.requests.length, t.logs.length];
  t.discord.failNext(method, path, 50_035, { status: 400 });
  const result = await action();
  await t.settle();
  expect(t.discord.requests.slice(requests).filter((request) => request.status === 400), `${method} ${path}`).toHaveLength(1);
  expect(t.logs.slice(logs).join('\n'), `${method} ${path}`).toContain('50035');
  return result;
}

const messagesOf = (channelId: string) => new RegExp(`/channels/${channelId}/messages$`);
const REPLY = /\/webhooks\/.*\/messages\/@original$/;

it('tickety', async () => {
  t = await startScene();
  const { ala, olek, obsluga, mod, admin } = t.users;
  await command(admin, 'ustawienia kontakt', { tekst: TEXT });
  await command(admin, 'tickety dodaj', { nazwa: 'KANAREK', opis: TEXT });
  await command(admin, 'tickety edytuj', { kategoria: 'KANAREK', opis: `${TEXT}!` });
  await fillIn(admin, await command(admin, 'tickety pytania', { kategoria: 'KANAREK' }));
  await command(admin, 'tickety panel', { kanal: t.channels.panel.id });
  const categoryId = String(t.ctx.db.prepare("SELECT id FROM ticket_categories WHERE label = 'KANAREK'").pluck().get());
  const open = async (user: FakeUser) => fillIn(user, await act(t.discord.select(user.id, t.discord.messagesIn(t.channels.panel.id)[0] as FakeMessage, [categoryId])));

  await rejected('POST', /\/guilds\/\d+\/channels$/, () => open(ala));
  t.advance(5 * MINUTE);
  await rejected('POST', /\/channels\/\d+\/messages$/, () => open(ala));
  t.advance(5 * MINUTE);
  await t.job('tickets.sync');

  const channel = t.discord.channelByName(/^ticket-/).id;
  t.discord.say(ala.id, channel, TEXT);
  await t.settle();
  await rejected('PATCH', new RegExp(`/channels/${channel}$`), () => command(obsluga, 'ticket dodaj', { osoba: olek.id }, channel));
  t.advance(5 * MINUTE);
  await t.job('tickets.sync');
  await rejected('POST', messagesOf(channel), () => command(obsluga, 'ticket zamknij', { powod: TEXT }, channel));
  t.advance(5 * MINUTE);
  await t.job('tickets.sync');

  const asked = await click(obsluga, t.discord.messagesIn(channel)[0] as FakeMessage, 'Usuń');
  await rejected('POST', messagesOf(t.channels.transcripts.id), () => click(obsluga, asked.last, 'Usuń na zawsze'));
  await command(mod, 'blokada-ticketow dodaj', { osoba: olek.id, powod: TEXT });
});

it('moderacja', async () => {
  t = await startScene();
  const { ala, olek, mod } = t.users;
  const { caseLog, general } = t.channels;
  await rejected('POST', messagesOf(caseLog.id), () => command(mod, 'warn', { osoba: ala.id, powod: TEXT }));
  await rejected('POST', /\/users\/@me\/channels$/, () => command(mod, 'warn', { osoba: olek.id, powod: TEXT }));
  await rejected('PATCH', /\/members\/\d+$/, () => command(mod, 'timeout', { osoba: ala.id, czas: '10m', powod: TEXT }));
  await rejected('DELETE', /\/members\/\d+$/, () => command(mod, 'kick', { osoba: ala.id, powod: TEXT }));
  await rejected('PUT', /\/bans\/\d+$/, () => command(mod, 'ban', { osoba: ala.id, powod: TEXT }));
  await command(mod, 'ban', { osoba: ala.id, powod: TEXT });
  await rejected('DELETE', /\/bans\/\d+$/, () => command(mod, 'unban', { osoba: ala.id, powod: TEXT }));
  await rejected('PATCH', /\/channels\/\d+\/messages\/\d+$/, () => command(mod, 'sprawa powod', { numer: 2, tresc: `${TEXT}!` }));
  await rejected('PATCH', REPLY, () => command(mod, 'sprawa historia', { osoba: ala.id }));
  await rejected('POST', /\/interactions\/.*\/callback$/, () => command(mod, 'sprawa pokaz', { numer: 2 }));
  await command(mod, 'sprawa uchyl', { numer: 2, powod: TEXT });

  t.discord.say(ala.id, general.id, TEXT);
  t.discord.say(olek.id, general.id, TEXT);
  await rejected('POST', /\/messages\/bulk-delete$/, () => command(mod, 'wyczysc', { ilosc: 10, zawiera: 'KANAREK' }));
  await rejected('POST', messagesOf(general.id), () => command(mod, 'kanal zablokuj', { powod: TEXT }));
  await rejected('PUT', /\/permissions\/\d+$/, () => command(mod, 'kanal zablokuj', { powod: TEXT }));

  // Awaria Discorda to inny błąd niż odrzucone żądanie. Też niesie adres z tokenem i treść odpowiedzi.
  t.discord.failNext('PATCH', REPLY, 0, { status: 500, times: 4 });
  await command(mod, 'sprawa historia', { osoba: ala.id });
  expect(t.logs.at(-1)).toContain('"status":500');
});

it('społeczność i dane', async () => {
  t = await startScene();
  const { ala, admin } = t.users;
  const { general, eventLog } = t.channels;
  const draft = await fillIn(admin, await command(admin, 'ogloszenie', { kanal: general.id }));
  await rejected('POST', messagesOf(general.id), () => click(admin, draft.last, 'Wyślij'));

  await fillIn(admin, await command(admin, 'powitanie ustaw', { kanal: general.id }));
  await rejected('POST', messagesOf(general.id), async () => {
    t.discord.addMember('KANAREK');
    await t.settle();
  });
  t.discord.auditBy(admin.id, AuditLogEvent.WebhookCreate, null, { changes: [{ key: 'name', new_value: TEXT }] });
  await t.settle();
  await rejected('POST', messagesOf(eventLog.id), () =>
    // Tak samo robi JobRunner, a `t.job` go omija.
    t.job('event-log').catch((err: unknown) => t.ctx.log.error({ err }, 'Błąd zadania cyklicznego')));

  await command(admin, 'panel-rol utworz', { nazwa: 'KANAREK', opis: TEXT });
  await command(admin, 'panel-rol dodaj', { panel: 'KANAREK', rola: t.discord.addRole('KANAREK').id, etykieta: TEXT });
  await rejected('POST', messagesOf(general.id), () => command(admin, 'panel-rol opublikuj', { panel: 'KANAREK', kanal: general.id }));

  await command(admin, 'warn', { osoba: ala.id, powod: TEXT });
  await rejected('POST', messagesOf(eventLog.id), () => command(admin, 'dane pokaz', { 'osoba-id': ala.id }));
  await rejected('PATCH', REPLY, () => command(ala, 'moje-dane pokaz'));
});
