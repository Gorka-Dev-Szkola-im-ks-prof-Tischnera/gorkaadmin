import { ButtonBuilder, ButtonStyle, InteractionContextType, PermissionFlagsBits, SlashCommandBuilder, type GuildMember } from 'discord.js';
import { customId } from '../../core/custom-id.js';
import { UserError } from '../../core/errors.js';
import { explainJournal, writeJournal } from '../../core/journal.js';
import { requirePermission } from '../../core/permissions.js';
import { deferPrivate, respond } from '../../core/respond.js';
import { plural, safeLine } from '../../core/text.js';
import { DAY, discordTime, HOUR } from '../../core/time.js';
import type { AppContext, Feature } from '../../core/types.js';
import { card, row, type Card } from '../../core/ui.js';
import { General, Retention, Tickets } from '../../settings/sections.js';
import { erasePersonalData, readPersonalData, toFile, type EraseResult, type PersonalData, type TicketData } from './data.js';

const WHAT_IS_STORED = 'W pliku jest wszystko, co bot ma w bazie. Nie ma tam nazw użytkowników ani treści wiadomości. Rozmowy z ticketów są w transkryptach na prywatnym kanale, a plik podaje, kiedy znikną.';
const CONFIDENTIAL_NOTE = 'Poufnych ticketów tu nie liczę. Zobaczy je tylko administrator albo ta osoba sama, przez `/moje-dane pokaz`.';

const tickets = (count: number) => plural(count, 'ticket', 'tickety', 'ticketów');
const messages = (count: number) => plural(count, 'wiadomość', 'wiadomości', 'wiadomości');
const list = (lines: string[]) => lines.map((line) => `- ${line}`).join('\n');
const latest = (times: number[]) => discordTime(Math.max(...times), 'D');

/** `/moje-dane` dla każdego i `/dane` dla administracji. Jedno i drugie pokazuje to samo i działa na tych samych zasadach. */
export function createDataCommands(ctx: AppContext): Pick<Feature, 'commands' | 'buttons'> {
  /** Czyje dane i czy patrzący może zobaczyć w nich poufne tickety. */
  function read(viewer: GuildMember, userId: string): { data: PersonalData; isSelf: boolean; confidential: boolean } {
    const isSelf = viewer.id === userId;
    const confidential = isSelf || viewer.permissions.has(PermissionFlagsBits.Administrator);
    return { data: readPersonalData(ctx.db, viewer.guild.id, userId, { confidential }), isSelf, confidential };
  }

  function contactLine(guildId: string): string {
    const { contact } = ctx.settings.get(guildId, General);
    return contact && `Pytania o dane: ${safeLine(contact)}`;
  }

  function summary(viewer: GuildMember, userId: string, note = ''): Card {
    const { data, isSelf, confidential } = read(viewer, userId);
    const withChannel = data.tickets.filter((ticket) => !ticket.finished).length;
    return card({
      title: isSelf ? 'Twoje dane na tym serwerze' : `Dane osoby ${userId}`,
      body: [WHAT_IS_STORED, !confidential && CONFIDENTIAL_NOTE, note].filter(Boolean).join('\n'),
      fields: [
        {
          name: 'W skrócie',
          value: list([
            `Tickety: ${data.tickets.length}${withChannel ? `, w tym z istniejącym kanałem: ${withChannel}` : ''}`,
            `Dodanie do cudzych ticketów: ${data.memberships.length}`,
            `Sprawy moderacyjne: ${data.cases.length}`,
            `Blokada ticketów: ${data.block ? `do ${discordTime(data.block.expiresAt)}` : 'brak'}`,
            `Potwierdzone konto szkolne: ${data.verifiedAt === undefined ? 'nie' : 'tak'}`,
            `Wiadomości bota w dziennikach i transkrypty: ${data.messages.length}`,
          ]),
        },
        ...(data.staffActions.length
          ? [{ name: 'Praca w obsłudze', value: `${list(data.staffActions.map(({ label, count }) => `${label}: ${count}`))}\nTu są tylko liczby, bo te wpisy dotyczą innych osób.` }]
          : []),
      ],
      files: [{ name: 'dane.json', data: toFile(ctx, viewer.guild.id, userId, data) }],
      footer: [isSelf && 'Część danych usuniesz od razu przez /moje-dane usun.', contactLine(viewer.guild.id)].filter(Boolean).join(' '),
    });
  }

  /** Co zostaje mimo usuwania, dlaczego i do kiedy. */
  function whatStays(guildId: string, data: PersonalData): string {
    const { caseDays } = ctx.settings.get(guildId, Retention);
    const { deleteAfterHours } = ctx.settings.get(guildId, Tickets);
    const live = data.tickets.filter((ticket) => !ticket.finished);
    const open = live.filter((ticket) => ticket.status === 'open');
    const closed = live.filter((ticket) => ticket.status === 'closed');
    const moving = live.length - open.length - closed.length;
    const channels = (items: TicketData[]) => items.slice(0, 10).map((ticket) => `<#${ticket.channelId}>`).join(', ');
    const ended = data.cases.flatMap((item) => item.clock ?? []);
    const running = data.cases.length - ended.length;
    return list(
      [
        open.length && `Otwarte tickety (${open.length}): ${channels(open)}. Zamknij je przyciskiem „Zamknij” na ich kanałach.`,
        closed.length && `Zamknięte tickety (${closed.length}): ${channels(closed)}. Kanały znikną do ${latest(closed.map((ticket) => (ticket.closedAt ?? 0) + deleteAfterHours * HOUR))}, potem użyj polecenia jeszcze raz.`,
        moving && `${tickets(moving)} w trakcie otwierania albo usuwania. Spróbuj ponownie za kilka minut.`,
        ended.length && `Sprawy moderacyjne (${ended.length}) i wpisy o nich: znikną same, ostatnia do ${latest(ended.map((clock) => clock + caseDays * DAY))}.`,
        running && `Sprawy, które jeszcze trwają, na przykład ban (${running}): znikną ${caseDays} dni po zakończeniu.`,
        data.block && `Blokada ticketów: do ${discordTime(data.block.expiresAt)}.`,
        data.verifiedAt !== undefined && 'Potwierdzenie konta szkolnego: cofniesz je przez `/weryfikacja`, a po roku zniknie samo.',
        data.memberships.length && `Dodanie do cudzych ticketów (${data.memberships.length}): zniknie razem z nimi i z ich transkryptami.`,
        data.staffActions.length && 'Ślady pracy w obsłudze: znikną razem ze sprawami i ticketami innych osób.',
      ].filter((line): line is string => Boolean(line)),
    );
  }

  function preview(viewer: GuildMember, userId: string): Card {
    const { data, isSelf, confidential } = read(viewer, userId);
    const finished = data.tickets.filter((ticket) => ticket.finished).length;
    const count = (kind: string) => data.messages.filter((message) => message.kind === kind).length;
    const now = [
      finished && `${tickets(finished)} z usuniętym już kanałem`,
      count('transcript') && plural(count('transcript'), 'transkrypt ticketu', 'transkrypty ticketów', 'transkryptów ticketów'),
      count('event') && plural(count('event'), 'wpis w dzienniku zdarzeń', 'wpisy w dzienniku zdarzeń', 'wpisów w dzienniku zdarzeń'),
      // Ktoś bez wglądu w poufne tickety ma wiedzieć, że też znikną, ale nie, czy w ogóle są.
      !confidential && 'zakończone poufne tickety, jeśli jakieś są',
    ].filter((line): line is string => Boolean(line));
    const stays = whatStays(viewer.guild.id, data);
    const staysField = stays ? [{ name: 'Zostaje', value: stays }] : [];
    const footer = contactLine(viewer.guild.id);
    if (!now.length) return card({ tone: 'neutral', title: 'Nie ma teraz czego usuwać', fields: staysField, footer });
    return card({
      tone: 'warning',
      title: isSelf ? 'Usunąć Twoje dane?' : `Usunąć dane osoby ${userId}?`,
      body: 'Tego nie da się cofnąć.',
      fields: [{ name: 'Zniknie teraz', value: list(now) }, ...staysField],
      rows: [row(new ButtonBuilder().setCustomId(customId('privacy.erase', viewer.id, userId)).setLabel('Usuń dane').setStyle(ButtonStyle.Danger))],
      footer,
    });
  }

  function outcome(viewer: GuildMember, userId: string, result: EraseResult, note: string): Card {
    const { data, confidential } = read(viewer, userId);
    const stays = whatStays(viewer.guild.id, data);
    // Liczba ticketów zdradziłaby, że był wśród nich poufny.
    const erased = confidential ? `Usunięto: ${tickets(result.tickets)} i ${messages(result.messages)} bota.` : `Usunięto zakończone tickety i ${messages(result.messages)} bota.`;
    const lines = [
      erased,
      result.failed && `Nie udało się usunąć: ${messages(result.failed)}. Bot będzie próbował dalej co godzinę.`,
      result.waiting && `W kolejce: ${messages(result.waiting)}. Bot usunie je w najbliższych godzinach.`,
      note,
    ];
    const complete = !result.failed && !result.waiting;
    return card({
      tone: complete ? 'success' : 'warning',
      title: complete ? 'Dane usunięte' : 'Nie wszystko udało się usunąć od razu',
      body: lines.filter(Boolean).join('\n'),
      fields: stays ? [{ name: 'Zostaje', value: stays }] : [],
      footer: contactLine(viewer.guild.id),
    });
  }

  /**
   * Ślad, że administracja sięgnęła po czyjeś dane. Celowo bez `userId`: inaczej ta sama osoba skasowałaby
   * wpis przez `/moje-dane usun`. Celowo też nie pisze, o czyje dane chodziło, bo to znów byłby wpis o niej.
   */
  async function recordAccess(viewer: GuildMember, what: string): Promise<string> {
    const entry = card({ tone: 'neutral', body: `<@${viewer.id}> ${what} jednej osoby przez \`/dane\`.` });
    try {
      const result = await writeJournal(ctx, viewer.guild, 'event', entry);
      return result.ok ? '' : `Wpis o tym nie trafił do dziennika zdarzeń. ${explainJournal(result)}`;
    } catch (err) {
      // Prośba o dane nie może czekać na to, aż dziennik zacznie działać.
      ctx.log.warn({ err, guildId: viewer.guild.id }, 'Nie udało się zapisać w dzienniku użycia /dane');
      return 'Wpis o tym nie trafił do dziennika zdarzeń, bo Discord zwrócił błąd.';
    }
  }

  return {
    commands: [
      {
        data: new SlashCommandBuilder()
          .setName('moje-dane')
          .setDescription('Co bot o Tobie wie i jak to usunąć')
          .setContexts(InteractionContextType.Guild)
          .addSubcommand((sub) => sub.setName('pokaz').setDescription('Pokazuje wszystko, co bot zapisał o Tobie na tym serwerze'))
          .addSubcommand((sub) => sub.setName('usun').setDescription('Usuwa Twoje dane. Najpierw zobaczysz, co zniknie, a co zostanie')),
        async execute(interaction) {
          await deferPrivate(interaction);
          const { member } = interaction;
          await respond(interaction, interaction.options.getSubcommand() === 'pokaz' ? summary(member, member.id) : preview(member, member.id));
        },
      },
      {
        data: new SlashCommandBuilder()
          .setName('dane')
          .setDescription('Dane wskazanej osoby, także takiej, której nie ma już na serwerze')
          .setContexts(InteractionContextType.Guild)
          .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
          .addSubcommand((sub) =>
            sub
              .setName('pokaz')
              .setDescription('Pokazuje wszystko, co bot zapisał o tej osobie')
              .addStringOption((option) => option.setName('osoba-id').setDescription('ID osoby, 17-20 cyfr').setRequired(true).setMaxLength(30)),
          )
          .addSubcommand((sub) =>
            sub
              .setName('usun')
              .setDescription('Usuwa dane tej osoby. Najpierw zobaczysz, co zniknie, a co zostanie')
              .addStringOption((option) => option.setName('osoba-id').setDescription('ID osoby, 17-20 cyfr').setRequired(true).setMaxLength(30)),
          ),
        async execute(interaction) {
          const { member } = interaction;
          requirePermission(member, 'ManageGuild');
          const userId = interaction.options.getString('osoba-id', true).trim();
          if (!/^\d{17,20}$/.test(userId)) {
            throw new UserError('To nie jest ID osoby. Włącz w Discordzie tryb dewelopera, kliknij osobę prawym przyciskiem i wybierz „Kopiuj ID użytkownika”.');
          }
          await deferPrivate(interaction);
          if (interaction.options.getSubcommand() === 'usun') await respond(interaction, preview(member, userId));
          else await respond(interaction, summary(member, userId, await recordAccess(member, 'ogląda dane')));
        },
      },
    ],
    buttons: {
      async 'privacy.erase'(interaction, [openerId, userId]) {
        const { member } = interaction;
        if (!userId || openerId !== member.id) throw new UserError('Ten przycisk działa tylko dla osoby, która wpisała polecenie.');
        const isSelf = userId === member.id;
        if (!isSelf) requirePermission(member, 'ManageGuild');
        // Znika też przycisk, więc drugie kliknięcie nie ma już w co trafić.
        await interaction.update(card({ tone: 'neutral', body: 'Usuwam dane. To może potrwać kilka minut.' }));
        const note = isSelf ? '' : await recordAccess(member, 'usuwa dane');
        const result = await erasePersonalData(ctx, interaction.guildId, userId);
        await interaction.editReply(outcome(member, userId, result, note));
      },
    },
  };
}
