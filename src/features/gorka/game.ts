import { ButtonBuilder, ButtonStyle, InteractionContextType, SlashCommandBuilder, type ButtonInteraction, type ChatInputCommandInteraction } from 'discord.js';
import { customId } from '../../core/custom-id.js';
import { UserError } from '../../core/errors.js';
import { deferPrivate, respond } from '../../core/respond.js';
import { plural, safeLine } from '../../core/text.js';
import { discordTime } from '../../core/time.js';
import type { AppContext, Command } from '../../core/types.js';
import { card, row, success, type Card } from '../../core/ui.js';
import { GameUnavailable, type Board, type GameApi, type Player } from './game-api.js';

/** Start wersji 3.0 i sezonu „Plan lekcji”: 1 stycznia 2027, północ w Polsce. */
export const LAUNCH = Date.parse('2027-01-01T00:00:00+01:00');

const BOARDS: Record<Board, { name: string; value: (value: number) => string }> = {
  global: { name: 'Poziom', value: (value) => `poziom ${value}` },
  elo: { name: 'ELO z botami', value: (value) => `${value} ELO` },
  puzzle: { name: 'Dzisiejsza układanka', value: (value) => `${value} pkt` },
  streak: { name: 'Seria dni', value: (value) => plural(value, 'dzień', 'dni', 'dni') },
};

const command = new SlashCommandBuilder()
  .setName('gra')
  .setDescription('GórkaGuesser: ranking, profil i połączenie konta')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((sub) => sub.setName('info').setDescription('Co słychać w grze i gdzie zagrać'))
  .addSubcommand((sub) =>
    sub
      .setName('ranking')
      .setDescription('Pokaż wszystkim najlepszą dziesiątkę')
      .addStringOption((option) => option.setName('rodzaj').setDescription('Domyślnie poziom').addChoices(Object.entries(BOARDS).map(([value, { name }]) => ({ name, value })))),
  )
  .addSubcommand((sub) => sub.setName('profil').setDescription('Statystyki gracza').addStringOption((option) => option.setName('nick').setDescription('Nick z gry. Puste pole pokaże Twój profil').setMaxLength(40)))
  .addSubcommand((sub) => sub.setName('polacz').setDescription('Połącz konto z gry z Discordem'))
  .addSubcommand((sub) => sub.setName('rozlacz').setDescription('Rozłącz konto z gry i Discorda'));

export const playButton = (siteUrl: string, label = 'Otwórz GórkaGuessera') => new ButtonBuilder().setLabel(label).setStyle(ButtonStyle.Link).setURL(siteUrl);

export function createGame(ctx: AppContext, api: GameApi) {
  /** Przed premierą brak odpowiedzi jest normalny, a po niej to awaria. */
  function closed(): Card {
    const early = Date.now() < LAUNCH;
    return card({
      tone: early ? 'brand' : 'warning',
      title: early ? 'GórkaGuesser wraca 1 stycznia' : 'GórkaGuesser teraz nie odpowiada',
      body: early
        ? `Wersja 3.0 i sezon „Plan lekcji” ruszają ${discordTime(LAUNCH, 'F')} (${discordTime(LAUNCH, 'R')}). Ranking, profile i łączenie kont zadziałają tutaj razem z grą.`
        : 'Spróbuj ponownie za kilka minut. Jeśli to nie minie, daj znać w tickecie.',
      rows: [row(playButton(api.siteUrl, early ? 'Zobacz odliczanie' : undefined))],
    });
  }

  async function info(): Promise<Card> {
    const { season, totalPlayers, activeToday, puzzle } = await api.health();
    return card({
      title: 'GórkaGuesser',
      body: 'Zgadnij, w którym miejscu szkoły zrobiono zdjęcie.',
      fields: [
        ...(season ? [{ name: 'Sezon', value: `${safeLine(season.label)}${season.endsAt ? `, do ${discordTime(Date.parse(season.endsAt), 'D')}` : ''}` }] : []),
        { name: 'Gracze', value: `${totalPlayers}, dzisiaj zagrało: ${activeToday}` },
        { name: 'Układanka dnia', value: puzzle.available ? `Czeka. Następna ${discordTime(Date.parse(puzzle.nextAt), 'R')}.` : 'Dzisiejszej jeszcze nie ma.' },
      ],
      footer: 'Ranking: /gra ranking. Twoje konto: /gra polacz.',
      rows: [row(playButton(api.siteUrl))],
    });
  }

  async function ranking(board: Board): Promise<Card> {
    const { name, value } = BOARDS[board];
    const { entries } = await api.leaderboard(board);
    const lines = entries.map((entry) => `**${entry.rank}.** ${safeLine(entry.displayName, 40)}, ${value(entry.value)}`);
    return card({ title: `Ranking: ${name}`, body: lines.join('\n') || 'Nikogo tu jeszcze nie ma. Zagraj i bądź na pierwszym miejscu.', rows: [row(playButton(api.siteUrl))] });
  }

  const profile = (player: Player): Card =>
    card({
      title: safeLine(player.displayName, 60),
      body: `Nick w grze: ${safeLine(player.username, 60)}`,
      fields: [
        { name: 'Poziom', value: `${player.level} (miejsce ${player.rank})` },
        { name: 'Gry', value: `${player.gamesPlayed}, wygrane online: ${player.wins}, punkty: ${player.totalScore}` },
        { name: 'ELO', value: `${player.elo} (${safeLine(player.eloTitle, 60)})` },
        { name: 'Układanki i seria', value: `Rozwiązane układanki: ${player.puzzlesSolved}, seria: ${plural(player.streak, 'dzień', 'dni', 'dni')}` },
      ],
      rows: [row(playButton(api.siteUrl))],
    });

  async function showProfile(interaction: ChatInputCommandInteraction<'cached'> | ButtonInteraction<'cached'>, nick: string | null): Promise<Card> {
    const player = await api.player(nick ? { username: nick.trim() } : { discordId: interaction.user.id });
    if (player) return profile(player);
    throw new UserError(nick ? 'Nie ma gracza o takim nicku. Sprawdź pisownię, także wielkie litery.' : 'Twoje konto z gry nie jest połączone z Discordem. Zrobisz to przez `/gra polacz`.');
  }

  async function link({ user }: ChatInputCommandInteraction<'cached'>): Promise<Card> {
    const result = await api.startLink(user.id, user.username);
    if (result === 'slow-down') throw new UserError('Za dużo prób naraz. Spróbuj ponownie za 10 minut.');
    if ('linkedTo' in result) return success(`Twój Discord jest już połączony z kontem ${safeLine(result.linkedTo, 60)}. Rozłączysz je przez \`/gra rozlacz\`.`);
    return card({
      title: 'Połącz konto z gry',
      body: 'Otwórz stronę, zaloguj się i potwierdź. Link działa 15 minut i tylko dla Ciebie, więc nikomu go nie wysyłaj.\n\nGra zapisze ID i nazwę Twojego konta na Discordzie.',
      rows: [
        row(
          new ButtonBuilder().setLabel('Potwierdź w grze').setStyle(ButtonStyle.Link).setURL(result.url),
          new ButtonBuilder().setCustomId(customId('game.linked')).setLabel('Gotowe, sprawdź').setStyle(ButtonStyle.Secondary),
        ),
      ],
    });
  }

  async function orClosed(work: () => Promise<Card>): Promise<Card> {
    try {
      return await work();
    } catch (err) {
      if (err instanceof GameUnavailable) return closed();
      throw err;
    }
  }

  return {
    command: {
      data: command,
      async execute(interaction) {
        const sub = interaction.options.getSubcommand();
        // Ranking pokazuje tylko nicki, które i tak są publiczne na stronie gry.
        if (sub === 'ranking') await interaction.deferReply();
        else await deferPrivate(interaction);
        await respond(
          interaction,
          await orClosed(async () => {
            if (sub === 'ranking') return ranking((interaction.options.getString('rodzaj') ?? 'global') as Board);
            if (sub === 'profil') return showProfile(interaction, interaction.options.getString('nick'));
            if (sub === 'polacz') return link(interaction);
            if (sub === 'rozlacz') return success((await api.unlink(interaction.user.id)) ? 'Konto z gry jest rozłączone.' : 'Twoje konto z gry nie było połączone.');
            return info();
          }),
        );
      },
    } satisfies Command,
    buttons: {
      'game.linked': async (interaction: ButtonInteraction<'cached'>) => {
        await deferPrivate(interaction);
        await respond(interaction, await orClosed(() => showProfile(interaction, null)));
      },
    },
  };
}
