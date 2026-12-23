/**
 * Atrapa Discorda: REST i gateway w pamięci. Prawdziwy klient discord.js łączy się z nią tak samo
 * jak z Discordem, więc testy przechodzą całą drogę: kliknięcie, odpowiedź bota, zmiany na serwerze.
 *
 * Pilnuje tego, na czym boty najczęściej się wykładają: uprawnień bota, hierarchii ról, limitów
 * długości, zamkniętych DM-ów, znikających kanałów i 3 sekund na odpowiedź.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  ApplicationCommandOptionType as Opt,
  ChannelFlags,
  ChannelType,
  ComponentType as C,
  GatewayIntentBits as Intent,
  PermissionFlagsBits as P,
} from 'discord.js';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  EPHEMERAL,
  V2,
  validateCommand,
  validateMessage,
  validateModal,
  walk,
  type RawComponent,
  type RawMessageBody,
  type RawModal,
} from './validate.js';

const EPOCH = 1_420_070_400_000n;
const ALL_PERMISSIONS = Object.values(P).reduce((sum, bit) => sum | bit, 0n);

export interface FakeUser { id: string; username: string; global_name: string | null; discriminator: string; avatar: null; bot: boolean }
export interface FakeOverwrite { id: string; type: number; allow: string; deny: string }
export interface FakeRole { id: string; name: string; permissions: string; position: number; color: number; colors: { primary_color: number; secondary_color: null; tertiary_color: null }; hoist: boolean; managed: boolean; mentionable: boolean; flags: number; tags?: { bot_id: string } }
export interface FakeChannel { id: string; type: number; guild_id?: string; name?: string; topic?: string | null; position?: number; parent_id?: string | null; permission_overwrites?: FakeOverwrite[]; rate_limit_per_user?: number; nsfw?: boolean; recipients?: FakeUser[] }
export interface FakeMember { user: FakeUser; nick: string | null; roles: string[]; joined_at: string; premium_since: null; deaf: boolean; mute: boolean; flags: number; pending: boolean; communication_disabled_until: string | null; avatar: null }
export interface FakeAttachment { id: string; filename: string; size: number; url: string; proxy_url: string; content_type?: string; text?: string }
export interface FakeMessage { id: string; channel_id: string; author: FakeUser; content: string; timestamp: string; edited_timestamp: string | null; tts: boolean; mention_everyone: boolean; mentions: FakeUser[]; mention_roles: string[]; attachments: FakeAttachment[]; embeds: unknown[]; components: RawComponent[]; pinned: boolean; type: number; flags: number; webhook_id?: string; allowed_mentions?: RawMessageBody['allowed_mentions'] }
export interface FakeGuild { id: string; name: string; owner_id: string; roles: Map<string, FakeRole>; channels: Map<string, FakeChannel>; members: Map<string, FakeMember>; bans: Map<string, { user: FakeUser; reason: string | null }>; automod: Map<string, Record<string, unknown> & { id: string }>; commands: RawCommand[] }
interface RawOption { type: number; name: string; required?: boolean; options?: RawOption[]; autocomplete?: boolean; choices?: { name: string; value: string | number }[]; min_value?: number; max_value?: number; min_length?: number; max_length?: number }
interface RawCommand { id: string; name: string; description: string; options?: RawOption[]; default_member_permissions?: string | null }

export interface RequestLog { method: string; path: string; body: unknown; reason: string | null; status: number }

/** Co użytkownik zobaczył po swojej akcji. */
export class Outcome {
  /** Wszystkie odpowiedzi w tej interakcji, w ostatniej wersji po edycjach. */
  readonly replies: FakeMessage[] = [];
  modal?: RawModal;
  choices?: { name: string; value: string | number }[];
  deferred = false;
  acknowledged = false;

  get last(): FakeMessage {
    const reply = this.replies.at(-1);
    if (!reply) throw new Error('Bot nie odpowiedział żadną wiadomością');
    return reply;
  }
  /** Cały tekst wszystkich odpowiedzi. */
  get text(): string {
    return this.replies.map(textOf).join('\n');
  }
  get isPrivate(): boolean {
    return (this.last.flags & EPHEMERAL) !== 0;
  }
}

export function textOf(message: FakeMessage): string {
  const parts = [message.content];
  for (const component of walk(message.components)) {
    if (component.type === C.TextDisplay) parts.push(component.content ?? '');
    if (component.type === C.Button) parts.push(`[${component.label ?? ''}]`);
    if (component.type === C.StringSelect) parts.push(...(component.options ?? []).map((option) => `(${option.label})`));
  }
  return parts.filter(Boolean).join('\n');
}

export function buttonsOf(message: FakeMessage): RawComponent[] {
  return [...walk(message.components)].filter((component) => component.type === C.Button);
}

class ApiError extends Error {
  constructor(readonly status: number, readonly code: number, message: string, readonly errors?: unknown) {
    super(message);
  }
}
const missingPermissions = () => new ApiError(403, 50_013, 'Missing Permissions');
const missingAccess = () => new ApiError(403, 50_001, 'Missing Access');
const invalid = (problems: string[]) => new ApiError(400, 50_035, `Invalid Form Body: ${problems.join('; ')}`, problems);

interface Pending { outcome: Outcome; guildId: string; channelId: string; source?: FakeMessage; deferFlags: number; callbacks: number }
type Body = Record<string, unknown>;
interface Call { method: string; path: string; query: URLSearchParams; body: Body; files: { name: string; data: Buffer }[]; reason: string | null }

export class FakeDiscord {
  readonly bot: FakeUser;
  readonly guild: FakeGuild;
  readonly botRole: FakeRole;
  readonly everyone: FakeRole;
  readonly users = new Map<string, FakeUser>();
  readonly messages = new Map<string, FakeMessage[]>();
  readonly requests: RequestLog[] = [];
  /** Własne emoji serwera. */
  readonly emojis = new Map<string, { id: string; name: string; animated: boolean }>();
  /** Osoby, które nie przyjmują DM-ów od bota. */
  readonly closedDms = new Set<string>();
  /** 1 znaczy, że serwer wymaga od moderatorów weryfikacji dwuetapowej. */
  mfaLevel = 0;
  /** Bieżący czas atrapy. Zmień go razem z zegarem bota. */
  now: () => number = Date.now;
  url = '';

  private http!: Server;
  private wss!: WebSocketServer;
  private socket: WebSocket | null = null;
  private intents = 0;
  private sequence = 0;
  private counter = 0;
  private readonly dms = new Map<string, FakeChannel>();
  private readonly pending = new Map<string, Pending>();
  private readonly failures: { method: string; path: RegExp; error: ApiError; times: number }[] = [];
  private readonly acks: (() => void)[] = [];

  private constructor() {
    this.bot = this.addUser('gorkaadmin', { bot: true });
    const guildId = this.id();
    this.guild = { id: guildId, name: 'Serwer testowy', owner_id: '', roles: new Map(), channels: new Map(), members: new Map(), bans: new Map(), automod: new Map(), commands: [] };
    this.everyone = this.makeRole('@everyone', P.ViewChannel | P.SendMessages | P.ReadMessageHistory | P.UseApplicationCommands | P.AddReactions, 0, guildId);
    this.botRole = this.makeRole('GórkaAdmin', 0n, 50);
    this.botRole.managed = true;
    this.botRole.tags = { bot_id: this.bot.id };
    this.member(this.bot, [this.botRole.id]);
    this.guild.owner_id = this.addMember('wlasciciel').id;
  }

  static async start(): Promise<FakeDiscord> {
    const discord = new FakeDiscord();
    discord.http = createServer((request, response) => {
      void discord.serve(request).then(({ status, body }) => {
        // Pusta odpowiedź 204 nie może udawać JSON-a, bo discord.js próbowałby ją odczytać.
        response.writeHead(status, body === undefined ? {} : { 'content-type': 'application/json' });
        response.end(body === undefined ? undefined : JSON.stringify(body));
      });
    });
    discord.wss = new WebSocketServer({ server: discord.http });
    discord.wss.on('connection', (socket) => discord.connect(socket));
    await new Promise<void>((resolve) => discord.http.listen(0, '127.0.0.1', resolve));
    discord.url = `127.0.0.1:${(discord.http.address() as AddressInfo).port}`;
    return discord;
  }

  async stop(): Promise<void> {
    for (const client of this.wss.clients) client.terminate();
    this.wss.close();
    this.http.closeAllConnections();
    await new Promise((resolve) => this.http.close(resolve));
  }

  get apiUrl(): string {
    return `http://${this.url}/api`;
  }

  // ---- budowanie sceny ------------------------------------------------------

  id(at = this.now()): string {
    return (((BigInt(at) - EPOCH) << 22n) | BigInt(this.counter++ & 0x3fffff)).toString();
  }

  addUser(name: string, options: { bot?: boolean; createdAt?: number } = {}): FakeUser {
    const user: FakeUser = { id: this.id(options.createdAt), username: name.toLowerCase().replace(/[^a-z0-9_.]/g, '_'), global_name: name, discriminator: '0', avatar: null, bot: options.bot ?? false };
    this.users.set(user.id, user);
    return user;
  }

  private member(user: FakeUser, roles: string[]): FakeMember {
    const member: FakeMember = { user, nick: null, roles, joined_at: new Date(this.now()).toISOString(), premium_since: null, deaf: false, mute: false, flags: 0, pending: false, communication_disabled_until: null, avatar: null };
    this.guild.members.set(user.id, member);
    return member;
  }

  /** Dodaje osobę na serwer. Po połączeniu bota wysyła zdarzenie dołączenia. */
  addMember(name: string, roles: FakeRole[] = [], options: { bot?: boolean; createdAt?: number; pending?: boolean } = {}): FakeUser {
    const user = this.addUser(name, options);
    const member = this.member(user, roles.map((role) => role.id));
    member.pending = options.pending ?? false;
    this.dispatch('GUILD_MEMBER_ADD', { ...member, guild_id: this.guild.id }, Intent.GuildMembers);
    return user;
  }

  /** Osoba z `pending: true` akceptuje regulamin serwera. */
  acceptRules(userId: string): void {
    const member = this.guild.members.get(userId);
    if (!member) throw new Error('Nie ma takiej osoby');
    member.pending = false;
    this.dispatch('GUILD_MEMBER_UPDATE', { ...member, guild_id: this.guild.id }, Intent.GuildMembers);
  }

  removeMember(userId: string): void {
    const member = this.guild.members.get(userId);
    if (!member) return;
    this.guild.members.delete(userId);
    this.dispatch('GUILD_MEMBER_REMOVE', { guild_id: this.guild.id, user: member.user }, Intent.GuildMembers);
  }

  /** Osoba, która wyszła, wraca na serwer: bez ról i bez pseudonimu. */
  rejoin(userId: string): void {
    const user = this.users.get(userId);
    if (!user) throw new Error('Nie ma takiej osoby');
    this.dispatch('GUILD_MEMBER_ADD', { ...this.member(user, []), guild_id: this.guild.id }, Intent.GuildMembers);
  }

  private makeRole(name: string, permissions: bigint, position: number, id = this.id()): FakeRole {
    const role: FakeRole = { id, name, permissions: permissions.toString(), position, color: 0, colors: { primary_color: 0, secondary_color: null, tertiary_color: null }, hoist: false, managed: false, mentionable: false, flags: 0 };
    this.guild.roles.set(role.id, role);
    return role;
  }

  addRole(name: string, options: { permissions?: bigint; position?: number; managed?: boolean } = {}): FakeRole {
    const role = this.makeRole(name, options.permissions ?? 0n, options.position ?? 5);
    role.managed = options.managed ?? false;
    this.dispatch('GUILD_ROLE_CREATE', { guild_id: this.guild.id, role }, Intent.Guilds);
    return role;
  }

  /** Nadaje roli bota dokładnie te uprawnienia. */
  setBotPermissions(permissions: bigint): void {
    this.botRole.permissions = permissions.toString();
    this.dispatch('GUILD_ROLE_UPDATE', { guild_id: this.guild.id, role: this.botRole }, Intent.Guilds);
  }

  /** Administrator zmienia rolę ręcznie. */
  editRole(id: string, patch: { permissions?: bigint; position?: number }): void {
    const role = this.guild.roles.get(id);
    if (!role) throw new Error('Nie ma takiej roli');
    if (patch.permissions !== undefined) role.permissions = patch.permissions.toString();
    if (patch.position !== undefined) role.position = patch.position;
    this.dispatch('GUILD_ROLE_UPDATE', { guild_id: this.guild.id, role }, Intent.Guilds);
  }

  setRoles(userId: string, roles: FakeRole[]): void {
    const member = this.guild.members.get(userId);
    if (!member) throw new Error('Nie ma takiej osoby');
    member.roles = roles.map((role) => role.id);
    this.dispatch('GUILD_MEMBER_UPDATE', { ...member, guild_id: this.guild.id }, Intent.GuildMembers);
  }

  addChannel(name: string, options: { type?: number; parentId?: string; overwrites?: FakeOverwrite[] } = {}): FakeChannel {
    const channel: FakeChannel = { id: this.id(), type: options.type ?? ChannelType.GuildText, guild_id: this.guild.id, name, topic: null, position: this.guild.channels.size, parent_id: options.parentId ?? null, permission_overwrites: options.overwrites ?? [], rate_limit_per_user: 0, nsfw: false };
    this.guild.channels.set(channel.id, channel);
    this.messages.set(channel.id, []);
    this.dispatch('CHANNEL_CREATE', this.asBotSees(channel), Intent.Guilds);
    return channel;
  }

  addEmoji(name: string): { id: string; name: string; animated: boolean } {
    const emoji = { id: this.id(), name, animated: false };
    this.emojis.set(emoji.id, emoji);
    this.emojisChanged();
    return emoji;
  }

  removeEmoji(id: string): void {
    this.emojis.delete(id);
    this.emojisChanged();
  }

  private emojisChanged(): void {
    this.dispatch('GUILD_EMOJIS_UPDATE', { guild_id: this.guild.id, emojis: [...this.emojis.values()] }, Intent.GuildExpressions);
  }

  /** Ktoś usuwa kanał ręcznie, z pominięciem bota. */
  deleteChannel(id: string): void {
    const channel = this.guild.channels.get(id);
    if (!channel) return;
    this.guild.channels.delete(id);
    this.messages.delete(id);
    this.dispatch('CHANNEL_DELETE', channel, Intent.Guilds);
  }

  deleteRole(id: string): void {
    this.guild.roles.delete(id);
    for (const member of this.guild.members.values()) member.roles = member.roles.filter((role) => role !== id);
    this.dispatch('GUILD_ROLE_DELETE', { guild_id: this.guild.id, role_id: id }, Intent.Guilds);
  }

  /** Ktoś wyrzuca bota z serwera. Od tej chwili Discord odmawia mu dostępu do wszystkiego, co na nim jest. */
  kickBot(): void {
    this.guild.members.delete(this.bot.id);
    this.dispatch('GUILD_DELETE', { id: this.guild.id }, Intent.Guilds);
  }

  inviteBot(): void {
    this.member(this.bot, [this.botRole.id]);
    this.dispatch('GUILD_CREATE', this.joinPayload(), Intent.Guilds);
  }

  /** Awaria Discorda: bot dalej jest na serwerze, ale serwer znika mu na chwilę z oczu. */
  startOutage(): void {
    this.dispatch('GUILD_DELETE', { id: this.guild.id, unavailable: true }, Intent.Guilds);
  }

  endOutage(): void {
    this.dispatch('GUILD_CREATE', this.joinPayload(), Intent.Guilds);
  }

  /** Administrator zmienia uprawnienia kanału ręcznie. */
  setOverwrites(channelId: string, overwrites: FakeOverwrite[]): void {
    const channel = this.getChannel(channelId);
    channel.permission_overwrites = overwrites;
    this.dispatch('CHANNEL_UPDATE', this.asBotSees(channel), Intent.Guilds);
  }

  /** Administrator zdejmuje bana ręcznie, z pominięciem bota. */
  unban(userId: string): void {
    const ban = this.guild.bans.get(userId);
    if (!ban) throw new Error('Ta osoba nie ma bana');
    this.guild.bans.delete(userId);
    this.dispatch('GUILD_BAN_REMOVE', { guild_id: this.guild.id, user: ban.user }, Intent.GuildModeration);
  }

  /** Najbliższe pasujące żądania kończą się błędem, np. `failNext('POST', /\/channels$/, 50013)`. */
  failNext(method: string, path: RegExp, code: number, options: { status?: number; times?: number } = {}): void {
    this.failures.push({ method, path, error: new ApiError(options.status ?? 403, code, `Wymuszony błąd ${code}`), times: options.times ?? 1 });
  }

  channelByName(name: string | RegExp): FakeChannel {
    const found = [...this.guild.channels.values()].find((channel) => (typeof name === 'string' ? channel.name === name : name.test(channel.name ?? '')));
    if (!found) throw new Error(`Nie ma kanału ${String(name)}. Są: ${[...this.guild.channels.values()].map((channel) => channel.name).join(', ')}`);
    return found;
  }

  messagesIn(channelId: string): FakeMessage[] {
    return this.messages.get(channelId) ?? [];
  }

  /** Wiadomości prywatne od bota do tej osoby. */
  dmsTo(userId: string): FakeMessage[] {
    const channel = this.dms.get(userId);
    return channel ? this.messagesIn(channel.id) : [];
  }

  /** Uprawnienia osoby na serwerze albo w kanale, liczone tak jak robi to Discord. */
  permissionsOf(userId: string, channelId?: string): bigint {
    if (userId === this.guild.owner_id) return ALL_PERMISSIONS;
    const member = this.guild.members.get(userId);
    if (!member) return 0n;
    let bits = BigInt(this.everyone.permissions);
    for (const id of member.roles) bits |= BigInt(this.guild.roles.get(id)?.permissions ?? 0);
    if (bits & P.Administrator) return ALL_PERMISSIONS;
    const channel = channelId ? this.guild.channels.get(channelId) : undefined;
    if (!channel) return bits;
    const overwrites = channel.permission_overwrites ?? [];
    const apply = (list: FakeOverwrite[]) => {
      let allow = 0n;
      let deny = 0n;
      for (const overwrite of list) {
        allow |= BigInt(overwrite.allow);
        deny |= BigInt(overwrite.deny);
      }
      bits = (bits & ~deny) | allow;
    };
    apply(overwrites.filter((overwrite) => overwrite.id === this.guild.id));
    apply(overwrites.filter((overwrite) => overwrite.type === 0 && overwrite.id !== this.guild.id && member.roles.includes(overwrite.id)));
    apply(overwrites.filter((overwrite) => overwrite.type === 1 && overwrite.id === userId));
    return bits & P.ViewChannel ? bits : 0n;
  }

  can(userId: string, permission: bigint, channelId?: string): boolean {
    return (this.permissionsOf(userId, channelId) & permission) === permission;
  }

  private topRole(userId: string): number {
    if (userId === this.guild.owner_id) return Infinity;
    return Math.max(0, ...(this.guild.members.get(userId)?.roles ?? []).map((id) => this.guild.roles.get(id)?.position ?? 0));
  }

  // ---- akcje użytkowników ---------------------------------------------------

  /**
   * Wysyła wiadomość jako zwykły użytkownik. `at` pozwala podłożyć starą wiadomość.
   */
  say(userId: string, channelId: string, content: string, options: { at?: number; attachments?: { filename: string; size?: number }[] } = {}): FakeMessage {
    const author = this.users.get(userId);
    const list = this.messages.get(channelId);
    if (!author || !list) throw new Error('Nie ma takiej osoby albo kanału');
    const at = options.at ?? this.now();
    const message = this.makeMessage(channelId, author, { content }, at);
    message.attachments = (options.attachments ?? []).map((file) => ({ id: this.id(), filename: file.filename, size: file.size ?? 100, url: `https://cdn.discordapp.com/${file.filename}?ex=1`, proxy_url: `https://media.discordapp.net/${file.filename}` }));
    list.push(message);
    list.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
    this.emitMessage('MESSAGE_CREATE', message);
    return message;
  }

  /**
   * Polecenie jako tekst: `command(osoba, 'ticket dodaj', { osoba: id })`. Typy opcji bierze z definicji
   * zarejestrowanej przez bota, więc literówka w nazwie opcji od razu wywraca test.
   */
  command(userId: string, path: string, options: Record<string, string | number | boolean> = {}, context: { channelId?: string; force?: boolean } = {}): Outcome {
    const { data, command } = this.commandData(path, options);
    // Discord ukrywa polecenie przed osobami bez uprawnienia. `force` udaje serwer, który to nadpisał.
    const needed = BigInt(command.default_member_permissions ?? 0);
    if (!context.force && needed && !this.can(userId, needed)) throw new Error(`Discord nie pokaże /${path} tej osobie`);
    return this.interact(userId, 2, data, context.channelId ?? this.anyTextChannel());
  }

  autocomplete(userId: string, path: string, focused: string, value: string, context: { channelId?: string } = {}): Outcome {
    const { data } = this.commandData(path, { [focused]: value }, focused);
    return this.interact(userId, 4, data, context.channelId ?? this.anyTextChannel());
  }

  /** Klika przycisk o podanym napisie albo custom_id. */
  click(userId: string, message: FakeMessage, button: string): Outcome {
    const buttons = buttonsOf(message);
    const target = buttons.find((item) => item.custom_id === button || item.label === button);
    if (!target?.custom_id) throw new Error(`Nie ma przycisku „${button}”. Są: ${buttons.map((item) => item.label).join(', ')}`);
    if (target.disabled) throw new Error(`Przycisk „${button}” jest wyłączony`);
    return this.interact(userId, 3, { custom_id: target.custom_id, component_type: C.Button }, message.channel_id, message);
  }

  /** Wysyła kliknięcie z dowolnym custom_id, tak jak zrobiłby to zmodyfikowany klient. */
  forgeClick(userId: string, customId: string, channelId: string): Outcome {
    const message = this.makeMessage(channelId, this.bot, { content: 'podrobione' }, this.now());
    return this.interact(userId, 3, { custom_id: customId, component_type: C.Button }, channelId, message);
  }

  /** Wybiera wartości z listy. Bez `customId` bierze pierwszą listę w wiadomości. */
  select(userId: string, message: FakeMessage, values: string[], customId?: string): Outcome {
    const lists = [...walk(message.components)].filter((item) => item.type === C.StringSelect || (item.type >= C.UserSelect && item.type <= C.ChannelSelect));
    const target = customId ? lists.find((item) => item.custom_id === customId) : lists[0];
    if (!target?.custom_id) throw new Error('Nie ma takiej listy');
    if (target.type === C.StringSelect) {
      for (const value of values) if (!target.options?.some((option) => option.value === value)) throw new Error(`Nie ma opcji ${value}`);
    }
    const data = { custom_id: target.custom_id, component_type: target.type, values, resolved: this.resolve(values) };
    return this.interact(userId, 3, data, message.channel_id, message);
  }

  /** Wysyła formularz. Klucze w `values` to etykiety pól albo ich custom_id. */
  submit(userId: string, modal: RawModal, values: Record<string, string | string[] | boolean>, channelId: string, source?: FakeMessage): Outcome {
    const unused = new Set(Object.keys(values));
    const picked: string[] = [];
    const components = modal.components.filter((label) => label.type === C.Label).map((label) => {
      const field = label.component;
      if (!field) throw new Error('Etykieta bez pola');
      const key = [label.label, field.custom_id].find((name) => name !== undefined && name in values);
      if (key) unused.delete(key);
      const value = key === undefined ? field.value : values[key];
      const base = { type: field.type, custom_id: field.custom_id };
      if (field.type === C.TextInput) {
        const text = typeof value === 'string' ? value : '';
        if ((field.required ?? true) && !text) throw new Error(`Pole „${label.label}” jest wymagane`);
        if (text && (text.length < (field.min_length ?? 0) || text.length > (field.max_length ?? 4_000))) throw new Error(`Pole „${label.label}” ma złą długość`);
        return { type: C.Label, component: { ...base, value: text } };
      }
      if (field.type === C.Checkbox || field.type === C.RadioGroup) return { type: C.Label, component: { ...base, value: value ?? null } };
      const list = Array.isArray(value) ? value : typeof value === 'string' ? [value] : (field.options ?? []).filter((option) => option.default).map((option) => option.value);
      if ((field.required ?? true) && list.length === 0) throw new Error(`Pole „${label.label}” jest wymagane`);
      picked.push(...list);
      return { type: C.Label, component: { ...base, values: list } };
    });
    if (unused.size) throw new Error(`Formularz nie ma pól: ${[...unused].join(', ')}. Są: ${modal.components.map((label) => label.label).join(', ')}`);
    return this.interact(userId, 5, { custom_id: modal.custom_id, components, resolved: this.resolve(picked) }, channelId, source);
  }

  private anyTextChannel(): string {
    const channel = [...this.guild.channels.values()].find((item) => item.type === ChannelType.GuildText) ?? this.addChannel('ogolny');
    return channel.id;
  }

  private commandData(path: string, values: Record<string, unknown>, focused?: string) {
    const [name = '', ...rest] = path.split(' ');
    const command = this.guild.commands.find((item) => item.name === name);
    if (!command) throw new Error(`Bot nie zarejestrował /${name}. Są: ${this.guild.commands.map((item) => item.name).join(', ')}`);
    const nest = (options: RawOption[] | undefined, steps: string[]): unknown[] => {
      const [step, ...others] = steps;
      if (step !== undefined) {
        const sub = options?.find((option) => option.name === step && option.type <= 2);
        if (!sub) throw new Error(`/${path}: nie ma podpolecenia ${step}. Są: ${options?.map((option) => option.name).join(', ')}`);
        return [{ type: sub.type, name: step, options: nest(sub.options, others) }];
      }
      if (options?.some((option) => option.type <= 2)) throw new Error(`/${path}: brakuje podpolecenia`);
      const unknown = Object.keys(values).filter((key) => !options?.some((option) => option.name === key));
      if (unknown.length) throw new Error(`/${path}: nie ma opcji ${unknown.join(', ')}. Są: ${options?.map((option) => option.name).join(', ')}`);
      return (options ?? []).flatMap((option) => {
        const value = values[option.name];
        if (value === undefined) {
          if (option.required && focused === undefined) throw new Error(`/${path}: brakuje opcji ${option.name}`);
          return [];
        }
        if (option.choices && !option.choices.some((choice) => choice.value === value)) throw new Error(`/${path}: ${option.name} nie ma wyboru ${String(value)}`);
        if (typeof value === 'number' && (value < (option.min_value ?? -Infinity) || value > (option.max_value ?? Infinity))) throw new Error(`/${path}: ${option.name} poza zakresem`);
        if (typeof value === 'string' && option.type === Opt.String && (value.length < (option.min_length ?? 0) || value.length > (option.max_length ?? 6_000)) && focused === undefined) throw new Error(`/${path}: ${option.name} ma złą długość`);
        return [{ type: option.type, name: option.name, value, ...(option.name === focused && { focused: true }) }];
      });
    };
    const options = nest(command.options, rest);
    const data = { id: command.id, name, type: 1, guild_id: this.guild.id, options, resolved: this.resolve(Object.values(values)) };
    return { data, command };
  }

  private resolve(values: unknown[]) {
    const resolved = { users: {} as Body, members: {} as Body, roles: {} as Body, channels: {} as Body };
    for (const value of values) {
      if (typeof value !== 'string') continue;
      const user = this.users.get(value);
      if (user) resolved.users[value] = user;
      const member = this.guild.members.get(value);
      if (member) resolved.members[value] = { ...member, user: undefined, permissions: this.permissionsOf(value).toString() };
      const role = this.guild.roles.get(value);
      if (role) resolved.roles[value] = role;
      const channel = this.guild.channels.get(value);
      if (channel) resolved.channels[value] = { ...channel, permissions: '0' };
    }
    return resolved;
  }

  private interact(userId: string, type: number, data: Body, channelId: string, message?: FakeMessage): Outcome {
    const member = this.guild.members.get(userId);
    const channel = this.guild.channels.get(channelId);
    if (!member || !channel) throw new Error('Interakcja od osoby albo z kanału, których nie ma na serwerze');
    const id = this.id();
    const token = `token-interakcji-${id}`;
    const outcome = new Outcome();
    this.pending.set(token, { outcome, guildId: this.guild.id, channelId, deferFlags: 0, callbacks: 0, ...(message && { source: message }) });
    this.dispatch('INTERACTION_CREATE', {
      id, token, type, data, version: 1, application_id: this.bot.id, guild_id: this.guild.id, channel_id: channelId, channel,
      guild: { id: this.guild.id, locale: 'pl', features: [] }, member: { ...member, permissions: this.permissionsOf(userId, channelId).toString() },
      app_permissions: this.permissionsOf(this.bot.id, channelId).toString(), locale: 'pl', guild_locale: 'pl', entitlements: [], context: 0,
      authorizing_integration_owners: { 0: this.guild.id }, attachment_size_limit: 10_485_760, ...(message && { message }),
    });
    return outcome;
  }

  // ---- gateway --------------------------------------------------------------

  private connect(socket: WebSocket): void {
    this.socket = socket;
    socket.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 45_000 } }));
    socket.on('message', (raw: Buffer) => {
      const { op, d } = JSON.parse(raw.toString()) as { op: number; d: Body };
      if (op === 1) {
        socket.send(JSON.stringify({ op: 11 }));
        this.acks.shift()?.();
      }
      if (op === 2) {
        this.intents = Number(d.intents);
        const joined = this.guild.members.has(this.bot.id);
        this.dispatch('READY', { v: 10, user: this.bot, guilds: joined ? [{ id: this.guild.id, unavailable: true }] : [], session_id: 'sesja', resume_gateway_url: `ws://${this.url}`, application: { id: this.bot.id, flags: 0 } });
        if (joined) this.dispatch('GUILD_CREATE', this.joinPayload());
      }
      if (op === 8) {
        const wanted = (Array.isArray(d.user_ids) ? d.user_ids : d.user_ids ? [d.user_ids] : [...this.guild.members.keys()]) as string[];
        const members = wanted.flatMap((userId) => this.guild.members.get(userId) ?? []);
        this.dispatch('GUILD_MEMBERS_CHUNK', { guild_id: this.guild.id, members, chunk_index: 0, chunk_count: 1, not_found: wanted.filter((userId) => !this.guild.members.has(userId)), nonce: d.nonce });
      }
    });
  }

  /** O kanale, którego bot nie widzi, Discord zdradza tylko ID, typ i miejsce. Reszta jest zmyślona. */
  private asBotSees(channel: FakeChannel): Body {
    if (this.can(this.bot.id, P.ViewChannel, channel.id)) return { ...channel, flags: 0 };
    const { id, type, guild_id, position, parent_id } = channel;
    const overwrites: FakeOverwrite[] = [{ id: this.guild.id, type: 0, allow: '0', deny: P.ViewChannel.toString() }];
    return { id, type, guild_id, position, parent_id, name: '___hidden___', flags: ChannelFlags.ChannelObfuscated, permission_overwrites: overwrites };
  }

  /** Przy łączeniu Discord bez intentu obecności podaje samego bota. Resztę członków trzeba pobrać. */
  private joinPayload(): Body {
    return { ...this.guildPayload(), members: [...this.guild.members.values()].filter((member) => member.user.id === this.bot.id) };
  }

  private guildPayload(): Body {
    const { guild } = this;
    return {
      id: guild.id, name: guild.name, owner_id: guild.owner_id, icon: null, features: [], preferred_locale: 'pl', premium_tier: 0, premium_subscription_count: 0,
      verification_level: 1, explicit_content_filter: 0, default_message_notifications: 1, mfa_level: this.mfaLevel, nsfw_level: 0, afk_timeout: 300, system_channel_flags: 0,
      roles: [...guild.roles.values()], channels: [...guild.channels.values()].map((channel) => this.asBotSees(channel)), members: [...guild.members.values()], member_count: guild.members.size, joined_at: new Date().toISOString(),
      large: false, unavailable: false, emojis: [...this.emojis.values()], stickers: [], threads: [], presences: [], voice_states: [], stage_instances: [], guild_scheduled_events: [], soundboard_sounds: [],
    };
  }

  private dispatch(event: string, data: unknown, intent = 0): void {
    if (!this.socket || (intent && !(this.intents & intent))) return;
    this.socket.send(JSON.stringify({ op: 0, t: event, s: ++this.sequence, d: data }));
  }

  private emitMessage(event: 'MESSAGE_CREATE' | 'MESSAGE_UPDATE', message: FakeMessage): void {
    if (!this.guild.channels.has(message.channel_id)) return;
    this.dispatch(event, { ...this.visible(message), guild_id: this.guild.id, member: { ...this.guild.members.get(message.author.id), user: undefined } }, Intent.GuildMessages);
  }

  /** Bez uprzywilejowanego intentu Message Content bot widzi cudze wiadomości puste. */
  private visible(message: FakeMessage): FakeMessage {
    if (this.intents & Intent.MessageContent || message.author.id === this.bot.id) return message;
    return { ...message, content: '', attachments: [], embeds: [], components: [] };
  }

  private audit(action: number, targetId: string, reason: string | null, changes: unknown[] = []): void {
    this.auditBy(this.bot.id, action, targetId, { changes, ...(reason && { reason }) });
  }

  /** Wpis w dzienniku zdarzeń serwera, jaki zostawia ktoś, kto zrobił coś ręcznie w Discordzie. */
  auditBy(userId: string, action: number, targetId: string | null, entry: { changes?: unknown[]; options?: Record<string, string>; reason?: string } = {}): void {
    if (!this.can(this.bot.id, P.ViewAuditLog)) return;
    this.dispatch('GUILD_AUDIT_LOG_ENTRY_CREATE', { guild_id: this.guild.id, id: this.id(), user_id: userId, target_id: targetId, action_type: action, ...entry }, Intent.GuildModeration);
  }

  /** Czeka, aż klient przetworzy wszystko, co atrapa już mu wysłała. */
  async flush(): Promise<void> {
    if (this.socket?.readyState !== 1) return;
    const done = new Promise<void>((resolve) => this.acks.push(resolve));
    this.socket.send(JSON.stringify({ op: 1, d: null }));
    await done;
  }

  // ---- REST -----------------------------------------------------------------

  private async serve(request: IncomingMessage): Promise<{ status: number; body?: unknown }> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks);
    const url = new URL(request.url ?? '/', 'http://atrapa');
    const type = request.headers['content-type'] ?? '';
    const files: Call['files'] = [];
    let body: Body = {};
    if (type.startsWith('multipart/form-data')) {
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- dane przysyła tu tylko nasz własny klient
      const form = await new Response(raw, { headers: { 'content-type': type } }).formData();
      for (const [key, value] of form) {
        if (typeof value === 'string') body = JSON.parse(value) as Body;
        else if (key.startsWith('files')) files.push({ name: value.name, data: Buffer.from(await value.arrayBuffer()) });
      }
    } else if (raw.length) body = JSON.parse(raw.toString()) as Body;
    const reason = request.headers['x-audit-log-reason'];
    const call: Call = { method: request.method ?? 'GET', path: decodeURIComponent(url.pathname).replace(/^\/api\/v10/, ''), query: url.searchParams, body, files, reason: typeof reason === 'string' ? decodeURIComponent(reason) : null };
    let result: { status: number; body?: unknown };
    try {
      if (call.reason && call.reason.length > 512) throw invalid(['powód w dzienniku zdarzeń dłuższy niż 512 znaków']);
      const failure = this.failures.find((item) => item.times > 0 && item.method === call.method && item.path.test(call.path));
      if (failure) {
        failure.times--;
        throw failure.error;
      }
      const reply = this.route(call);
      result = reply === undefined ? { status: 204 } : { status: 200, body: reply };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      result = { status: error.status, body: { code: error.code, message: error.message, ...(error.errors !== undefined && { errors: error.errors }) } };
    }
    this.requests.push({ method: call.method, path: call.path, body: call.body, reason: call.reason, status: result.status });
    return result;
  }

  private need(permission: bigint, channelId?: string): void {
    if (channelId && !this.can(this.bot.id, P.ViewChannel, channelId)) throw missingAccess();
    if (!this.can(this.bot.id, permission, channelId)) throw missingPermissions();
  }

  private needAbove(userId: string): void {
    if (userId === this.guild.owner_id || this.topRole(userId) >= this.topRole(this.bot.id)) throw missingPermissions();
  }

  private getChannel(id: string): FakeChannel {
    const channel = this.guild.channels.get(id) ?? [...this.dms.values()].find((dm) => dm.id === id);
    if (!channel) throw new ApiError(404, 10_003, 'Unknown Channel');
    return channel;
  }

  /** Bot może nadać w kanale tylko te uprawnienia, które sam ma, a „Zarządzanie rolami” tylko jako administrator. */
  private checkOverwrites(overwrites: FakeOverwrite[], own: bigint): FakeOverwrite[] {
    return overwrites.map((overwrite) => {
      const bits = BigInt(overwrite.allow ?? 0) | BigInt(overwrite.deny ?? 0);
      if (!(own & P.Administrator) && (bits & ~own || bits & P.ManageRoles)) throw missingPermissions();
      if (overwrite.type === 0 && !this.guild.roles.has(overwrite.id)) throw new ApiError(404, 10_011, 'Unknown Role');
      return { id: overwrite.id, type: overwrite.type, allow: String(overwrite.allow ?? 0), deny: String(overwrite.deny ?? 0) };
    });
  }

  private checkParent(parentId: unknown, movingId?: string): void {
    if (typeof parentId !== 'string') return;
    if (this.guild.channels.get(parentId)?.type !== ChannelType.GuildCategory) throw invalid(['parent_id nie jest kategorią']);
    const children = [...this.guild.channels.values()].filter((channel) => channel.parent_id === parentId && channel.id !== movingId);
    if (children.length >= 50) throw new ApiError(400, 50_035, 'Invalid Form Body: kategoria ma już 50 kanałów');
  }

  private makeMessage(channelId: string, author: FakeUser, body: RawMessageBody, at = this.now(), files: Call['files'] = []): FakeMessage {
    const message: FakeMessage = {
      id: this.id(at), channel_id: channelId, author, content: body.content ?? '', timestamp: new Date(at).toISOString(), edited_timestamp: null, tts: false, mention_everyone: false, mentions: [], mention_roles: [],
      attachments: [], embeds: body.embeds ?? [], components: this.withIds(body.components ?? []), pinned: false, type: 0, flags: body.flags ?? 0,
    };
    if (body.allowed_mentions) message.allowed_mentions = body.allowed_mentions;
    message.attachments = files.map((file) => this.attachment(file));
    return message;
  }

  private attachment(file: Call['files'][number]): FakeAttachment {
    const id = this.id();
    return { id, filename: file.name, size: file.data.length, url: `https://cdn.discordapp.com/attachments/${id}/${file.name}`, proxy_url: `https://media.discordapp.net/${id}`, text: file.data.toString('utf8') };
  }

  private withIds(components: RawComponent[]): RawComponent[] {
    let next = 1;
    for (const component of walk(components)) (component as RawComponent & { id?: number }).id ??= next++;
    return components;
  }

  private checkMessage(body: RawMessageBody, files: Call['files'], wasV2 = false): void {
    const isV2 = wasV2 || ((body.flags ?? 0) & V2) !== 0;
    const problems = validateMessage(body, files.map((file) => file.name), isV2);
    if (!wasV2 && !body.content && !body.embeds?.length && !body.components?.length && !files.length) problems.push('pusta wiadomość');
    // Jedno złe emoji na przycisku albo liście odrzuca całą wiadomość.
    for (const item of [...walk(body.components)].flatMap((component) => [component, ...(component.options ?? [])])) {
      const { emoji } = item as { emoji?: { id?: string; name?: string } };
      if (emoji && (emoji.id ? !this.emojis.has(emoji.id) : !/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(emoji.name ?? ''))) problems.push('COMPONENT_INVALID_EMOJI');
    }
    if (problems.length) throw invalid(problems);
  }

  private editMessage(message: FakeMessage, body: RawMessageBody, files: Call['files']): FakeMessage {
    this.checkMessage(body, files, (message.flags & V2) !== 0);
    if (body.content !== undefined) message.content = body.content ?? '';
    if (body.embeds) message.embeds = body.embeds;
    if (body.components) message.components = this.withIds(body.components);
    if (body.flags !== undefined) message.flags |= body.flags & V2;
    if (files.length || body.attachments) message.attachments = files.map((file) => this.attachment(file));
    message.edited_timestamp = new Date(this.now()).toISOString();
    return message;
  }

  private callback(token: string, body: Body, files: Call['files']): unknown {
    const pending = this.pending.get(token);
    if (!pending) throw new ApiError(404, 10_062, 'Unknown interaction');
    if (pending.callbacks++ > 0) throw new ApiError(400, 40_060, 'Interaction has already been acknowledged');
    const { outcome } = pending;
    const type = Number(body.type);
    const data = (body.data ?? {}) as RawMessageBody & RawModal & { choices?: Outcome['choices'] };
    outcome.acknowledged = true;
    if (type === 4) {
      this.checkMessage(data, files);
      const message = this.makeMessage(pending.channelId, this.bot, data, this.now(), files);
      outcome.replies.push(message);
      if (!(message.flags & EPHEMERAL)) {
        this.messages.get(pending.channelId)?.push(message);
        this.emitMessage('MESSAGE_CREATE', message);
      }
    } else if (type === 5) {
      outcome.deferred = true;
      pending.deferFlags = data.flags ?? 0;
    } else if (type === 7) {
      if (!pending.source) throw invalid(['nie ma wiadomości do aktualizacji']);
      outcome.replies.push(this.editMessage(pending.source, data, files));
    } else if (type === 8) {
      if ((data.choices?.length ?? 0) > 25) throw invalid(['ponad 25 podpowiedzi']);
      for (const choice of data.choices ?? []) {
        if (!choice.name || choice.name.length > 100 || String(choice.value).length > 100) throw invalid(['podpowiedź dłuższa niż 100 znaków']);
      }
      outcome.choices = data.choices ?? [];
    } else if (type === 9) {
      const problems = validateModal(data);
      if (problems.length) throw invalid(problems);
      outcome.modal = data;
    }
    return undefined;
  }

  private route(call: Call): unknown {
    const { method, path, body, files, reason } = call;
    const { guild } = this;
    const at = (pattern: string): RegExpMatchArray | null => path.match(new RegExp(`^${pattern}$`));
    const is = (wanted: string, pattern: string) => (method === wanted ? at(pattern) : null);
    let m: RegExpMatchArray | null;

    if (is('GET', '/gateway/bot')) return { url: `ws://${this.url}`, shards: 1, session_start_limit: { total: 1_000, remaining: 999, reset_after: 0, max_concurrency: 1 } };
    if (is('GET', '/users/@me')) return this.bot;
    if (is('GET', '/applications/@me')) return { id: this.bot.id, name: 'gorkaadmin', flags: 0 };

    // interakcje
    if ((m = is('POST', '/interactions/(\\d+)/([^/]+)/callback'))) return this.callback(m[2] ?? '', body, files);
    if ((m = at('/webhooks/\\d+/([^/]+)(?:/messages/(@original|\\d+))?'))) {
      const pending = this.pending.get(m[1] ?? '');
      if (!pending?.callbacks) throw new ApiError(404, 10_015, 'Unknown Webhook');
      const { outcome } = pending;
      if (method === 'POST') {
        this.checkMessage(body, files);
        const message = this.makeMessage(pending.channelId, this.bot, body, this.now(), files);
        outcome.replies.push(message);
        if (!(message.flags & EPHEMERAL)) this.messages.get(pending.channelId)?.push(message);
        return message;
      }
      if (method === 'PATCH' && m[2] === '@original' && outcome.deferred && outcome.replies.length === 0) {
        this.checkMessage(body, files);
        const message = this.makeMessage(pending.channelId, this.bot, { ...body, flags: (Number(body.flags ?? 0) | pending.deferFlags) }, this.now(), files);
        outcome.replies.push(message);
        if (!(message.flags & EPHEMERAL)) this.messages.get(pending.channelId)?.push(message);
        return message;
      }
      const message = m[2] === '@original' ? (outcome.replies[0] ?? pending.source) : outcome.replies.find((reply) => reply.id === m?.[2]);
      if (!message) throw new ApiError(404, 10_008, 'Unknown Message');
      if (method === 'PATCH') {
        // Po deferUpdate() edycja @original zmienia wiadomość, w której kliknięto.
        if (!outcome.replies.includes(message)) outcome.replies.push(message);
        return this.editMessage(message, body, files);
      }
      if (method === 'GET') return message;
      if (method === 'DELETE') {
        outcome.replies.splice(outcome.replies.indexOf(message), 1);
        return undefined;
      }
    }

    // polecenia
    if ((m = is('PUT', '/applications/\\d+/guilds/(\\d+)/commands'))) {
      const commands = body as unknown as Omit<RawCommand, 'id'>[];
      const problems = commands.flatMap((command) => validateCommand(command as Parameters<typeof validateCommand>[0]));
      if (commands.length > 100) problems.push('ponad 100 poleceń');
      if (problems.length) throw invalid(problems);
      guild.commands = commands.map((command) => ({ ...command, id: this.id() }));
      return guild.commands.map((command) => ({ ...command, application_id: this.bot.id, guild_id: guild.id, version: this.id(), type: 1 }));
    }

    // wiadomości prywatne
    if (is('POST', '/users/@me/channels')) {
      const user = this.users.get(String(body.recipient_id));
      if (!user) throw new ApiError(404, 10_013, 'Unknown User');
      const dm = this.dms.get(user.id) ?? { id: this.id(), type: ChannelType.DM, recipients: [user] };
      this.dms.set(user.id, dm);
      if (!this.messages.has(dm.id)) this.messages.set(dm.id, []);
      return dm;
    }
    if ((m = is('GET', '/users/(\\d+)'))) {
      const user = this.users.get(m[1] ?? '');
      if (!user) throw new ApiError(404, 10_013, 'Unknown User');
      return user;
    }

    if ((m = at('/channels/(\\d+)(/.*)?'))) return this.routeChannel(call, m[1] ?? '', m[2] ?? '');

    if ((m = at('/guilds/(\\d+)(/.*)?'))) {
      if (m[1] !== guild.id) throw missingAccess();
      return this.routeGuild(call, m[2] ?? '');
    }
    throw new Error(`Atrapa nie zna ${method} ${path}${reason ? ` (${reason})` : ''}. Dopisz obsługę w tests/support/fake-discord.ts`);
  }

  private routeChannel({ method, path, query, body, files, reason }: Call, channelId: string, rest: string): unknown {
    const channel = this.getChannel(channelId);
    const isDm = channel.type === ChannelType.DM;
    const list = this.messages.get(channelId) ?? [];
    const own = isDm ? ALL_PERMISSIONS : this.permissionsOf(this.bot.id, channelId);
    // Dokumentacja: w nadpisaniach liczą się uprawnienia bota na serwerze albo w kategorii, a nie w samym kanale.
    const grantable = this.permissionsOf(this.bot.id, channel.parent_id ?? undefined);
    if (!isDm && !(own & P.ViewChannel)) throw missingAccess();
    const need = (permission: bigint) => {
      if ((own & permission) !== permission) throw missingPermissions();
    };
    const find = (id: string | undefined): FakeMessage => {
      const message = list.find((item) => item.id === id);
      if (!message) throw new ApiError(404, 10_008, 'Unknown Message');
      return message;
    };
    let m: RegExpMatchArray | null;

    if (rest === '') {
      if (method === 'GET') return channel;
      need(P.ManageChannels);
      if (method === 'DELETE') {
        this.deleteChannel(channelId);
        this.audit(12, channelId, reason);
        return channel;
      }
      if (method === 'PATCH') {
        const patch = body as Partial<FakeChannel>;
        if (patch.name !== undefined && (patch.name.length < 1 || patch.name.length > 100)) throw invalid(['nazwa kanału 1-100 znaków']);
        if ((patch.topic?.length ?? 0) > 1_024) throw invalid(['temat kanału ponad 1024 znaki']);
        if ((patch.rate_limit_per_user ?? 0) > 21_600) throw invalid(['tryb powolny ponad 6 godzin']);
        this.checkParent(patch.parent_id, channelId);
        if (patch.permission_overwrites) {
          need(P.ManageRoles);
          patch.permission_overwrites = this.checkOverwrites(patch.permission_overwrites, grantable);
        }
        Object.assign(channel, patch);
        this.dispatch('CHANNEL_UPDATE', this.asBotSees(channel), Intent.Guilds);
        this.audit(11, channelId, reason);
        return channel;
      }
    }
    if ((m = rest.match(/^\/permissions\/(\d+)$/))) {
      need(P.ManageRoles);
      const id = m[1] ?? '';
      const others = (channel.permission_overwrites ?? []).filter((overwrite) => overwrite.id !== id);
      channel.permission_overwrites = method === 'PUT' ? [...others, ...this.checkOverwrites([{ ...(body as unknown as FakeOverwrite), id }], grantable)] : others;
      this.dispatch('CHANNEL_UPDATE', this.asBotSees(channel), Intent.Guilds);
      return undefined;
    }
    if (rest === '/messages' && method === 'GET') {
      need(P.ReadMessageHistory);
      const limit = Number(query.get('limit') ?? 50);
      const before = query.get('before');
      const after = query.get('after');
      if (after) return list.filter((item) => BigInt(item.id) > BigInt(after)).slice(0, limit).reverse().map((item) => this.visible(item));
      return list.filter((item) => !before || BigInt(item.id) < BigInt(before)).slice(-limit).reverse().map((item) => this.visible(item));
    }
    if (rest === '/messages' && method === 'POST') {
      const recipient = channel.recipients?.[0]?.id;
      if (recipient && (this.closedDms.has(recipient) || !this.guild.members.has(recipient))) throw new ApiError(403, 50_007, 'Cannot send messages to this user');
      need(P.SendMessages);
      if (files.length) need(P.AttachFiles);
      this.checkMessage(body, files);
      const message = this.makeMessage(channelId, this.bot, body, this.now(), files);
      list.push(message);
      if (!isDm) this.emitMessage('MESSAGE_CREATE', message);
      return message;
    }
    if (rest === '/messages/bulk-delete') {
      need(P.ManageMessages);
      const ids = body.messages as string[];
      if (ids.length < 2 || ids.length > 100) throw invalid([`bulk-delete przyjmuje 2-100 wiadomości, dostał ${ids.length}`]);
      const oldest = BigInt(this.now() - 14 * 86_400_000) - EPOCH;
      if (ids.some((id) => BigInt(id) >> 22n < oldest)) throw new ApiError(400, 50_034, 'You can only bulk delete messages that are under 14 days old.');
      this.messages.set(channelId, list.filter((item) => !ids.includes(item.id)));
      this.dispatch('MESSAGE_DELETE_BULK', { ids, channel_id: channelId, guild_id: this.guild.id }, Intent.GuildMessages);
      return undefined;
    }
    if ((m = rest.match(/^\/(?:messages\/)?pins(?:\/(\d+))?$/))) {
      need(P.PinMessages);
      find(m[1]).pinned = method === 'PUT';
      return undefined;
    }
    if ((m = rest.match(/^\/messages\/(\d+)$/))) {
      const message = find(m[1]);
      if (method === 'GET') return this.visible(message);
      if (method === 'PATCH') {
        if (message.author.id !== this.bot.id) throw new ApiError(403, 50_005, 'Cannot edit a message authored by another user');
        this.editMessage(message, body, files);
        this.emitMessage('MESSAGE_UPDATE', message);
        return message;
      }
      if (method === 'DELETE') {
        if (message.author.id !== this.bot.id) need(P.ManageMessages);
        list.splice(list.indexOf(message), 1);
        this.dispatch('MESSAGE_DELETE', { id: message.id, channel_id: channelId, guild_id: this.guild.id }, Intent.GuildMessages);
        return undefined;
      }
    }
    throw new Error(`Atrapa nie zna ${method} ${path}. Dopisz obsługę w tests/support/fake-discord.ts`);
  }

  /** Przerwę daje tylko reguła słów (1) i wzmianek (5), a do tego bot musi sam móc wysyłać na przerwę. */
  private checkAutomodActions(trigger: number, body: Body): void {
    for (const { type, metadata } of (body.actions ?? []) as { type: number; metadata?: { custom_message?: string; channel_id?: string } }[]) {
      if ((metadata?.custom_message?.length ?? 0) > 150) throw invalid(['custom_message ponad 150 znaków']);
      if (type === 2 && !this.guild.channels.has(metadata?.channel_id ?? '')) throw invalid(['nie ma kanału alertów']);
      if (type === 3) {
        if (trigger !== 1 && trigger !== 5) throw invalid(['ta reguła nie może dawać przerwy']);
        this.need(P.ModerateMembers);
      }
    }
  }

  private routeGuild({ method, path, query, body, reason }: Call, rest: string): unknown {
    const { guild } = this;
    let m: RegExpMatchArray | null;
    if (rest === '' && method === 'GET') return this.guildPayload();
    if (rest === '/channels') {
      if (method === 'GET') return [...guild.channels.values()].filter((channel) => this.can(this.bot.id, P.ViewChannel, channel.id));
      this.need(P.ManageChannels);
      if (guild.channels.size >= 500) throw new ApiError(400, 30_013, 'Maximum number of guild channels reached (500)');
      const input = body as Partial<FakeChannel> & { name: string };
      if (!input.name || input.name.length > 100) throw invalid(['nazwa kanału 1-100 znaków']);
      if ((input.topic?.length ?? 0) > 1_024) throw invalid(['temat kanału ponad 1024 znaki']);
      this.checkParent(input.parent_id);
      const parent = input.parent_id ? guild.channels.get(input.parent_id) : undefined;
      const overwrites = input.permission_overwrites ? this.checkOverwrites(input.permission_overwrites, this.permissionsOf(this.bot.id, parent?.id)) : [...(parent?.permission_overwrites ?? [])];
      const type = input.type ?? ChannelType.GuildText;
      const name = type === ChannelType.GuildText ? input.name.toLowerCase().replace(/\s+/g, '-') : input.name;
      const channel = this.addChannel(name, { type, overwrites, ...(input.parent_id && { parentId: input.parent_id }) });
      if (input.topic) channel.topic = input.topic;
      this.audit(10, channel.id, reason);
      return channel;
    }
    if ((m = rest.match(/^\/members\/(\d+)$/))) {
      const id = m[1] ?? '';
      const member = guild.members.get(id);
      if (!member) throw new ApiError(404, 10_007, 'Unknown Member');
      if (method === 'GET') return member;
      if (method === 'DELETE') {
        this.need(P.KickMembers);
        this.needAbove(id);
        this.removeMember(id);
        this.audit(20, id, reason);
        return undefined;
      }
      if (method === 'PATCH') {
        if ('communication_disabled_until' in body) {
          this.need(P.ModerateMembers);
          this.needAbove(id);
          // Administratora nie da się wyciszyć, nawet gdy stoi niżej w hierarchii.
          if (body.communication_disabled_until && this.can(id, P.Administrator)) throw missingPermissions();
          const until = body.communication_disabled_until as string | null;
          if (until && Date.parse(until) - this.now() > 28 * 86_400_000 + 1_000) throw invalid(['wyciszenie może trwać najwyżej 28 dni']);
          member.communication_disabled_until = until;
        }
        if ('nick' in body) {
          this.need(P.ManageNicknames);
          this.needAbove(id);
          member.nick = body.nick as string | null;
        }
        if ('roles' in body) {
          this.need(P.ManageRoles);
          member.roles = body.roles as string[];
        }
        this.dispatch('GUILD_MEMBER_UPDATE', { ...member, guild_id: guild.id }, Intent.GuildMembers);
        this.audit(24, id, reason);
        return member;
      }
    }
    if ((m = rest.match(/^\/emojis\/(\d+)$/)) && method === 'GET') {
      const emoji = this.emojis.get(m[1] ?? '');
      if (!emoji) throw new ApiError(404, 10_014, 'Unknown Emoji');
      return emoji;
    }
    if (rest === '/members' && method === 'GET') return [...guild.members.values()].slice(0, Number(query.get('limit') ?? 1));
    if ((m = rest.match(/^\/members\/(\d+)\/roles\/(\d+)$/))) {
      this.need(P.ManageRoles);
      const member = guild.members.get(m[1] ?? '');
      const role = guild.roles.get(m[2] ?? '');
      if (!member) throw new ApiError(404, 10_007, 'Unknown Member');
      if (!role) throw new ApiError(404, 10_011, 'Unknown Role');
      if (role.managed || role.id === guild.id || role.position >= this.topRole(this.bot.id)) throw missingPermissions();
      member.roles = member.roles.filter((id) => id !== role.id);
      if (method === 'PUT') member.roles.push(role.id);
      this.dispatch('GUILD_MEMBER_UPDATE', { ...member, guild_id: guild.id }, Intent.GuildMembers);
      this.audit(25, member.user.id, reason, [{ key: method === 'PUT' ? '$add' : '$remove', new_value: [{ id: role.id, name: role.name }] }]);
      return undefined;
    }
    if (rest === '/roles') {
      if (method === 'GET') return [...guild.roles.values()];
      this.need(P.ManageRoles);
      const input = body as { name?: string; permissions?: string; color?: number };
      const permissions = BigInt(input.permissions ?? 0);
      if (permissions & ~this.permissionsOf(this.bot.id)) throw missingPermissions();
      const role = this.addRole(input.name ?? 'new role', { permissions, position: 1 });
      this.audit(30, role.id, reason);
      return role;
    }
    if ((m = rest.match(/^\/roles\/(\d+)$/))) {
      const role = guild.roles.get(m[1] ?? '');
      if (!role) throw new ApiError(404, 10_011, 'Unknown Role');
      if (method === 'GET') return role;
      this.need(P.ManageRoles);
      if (role.position >= this.topRole(this.bot.id)) throw missingPermissions();
      if (method === 'DELETE') {
        this.deleteRole(role.id);
        return undefined;
      }
      Object.assign(role, body);
      this.dispatch('GUILD_ROLE_UPDATE', { guild_id: guild.id, role }, Intent.Guilds);
      return role;
    }
    if (rest === '/bans' && method === 'GET') {
      this.need(P.BanMembers);
      return [...guild.bans.values()];
    }
    if ((m = rest.match(/^\/bans\/(\d+)$/))) {
      this.need(P.BanMembers);
      const id = m[1] ?? '';
      const user = this.users.get(id);
      if (!user) throw new ApiError(404, 10_013, 'Unknown User');
      if (method === 'GET') {
        const ban = guild.bans.get(id);
        if (!ban) throw new ApiError(404, 10_026, 'Unknown Ban');
        return ban;
      }
      if (method === 'PUT') {
        if (guild.members.has(id)) this.needAbove(id);
        guild.bans.set(id, { user, reason });
        this.dispatch('GUILD_BAN_ADD', { guild_id: guild.id, user }, Intent.GuildModeration);
        this.removeMember(id);
        this.audit(22, id, reason);
        return undefined;
      }
      if (!guild.bans.delete(id)) throw new ApiError(404, 10_026, 'Unknown Ban');
      this.dispatch('GUILD_BAN_REMOVE', { guild_id: guild.id, user }, Intent.GuildModeration);
      this.audit(23, id, reason);
      return undefined;
    }
    if (rest === '/auto-moderation/rules') {
      this.need(P.ManageGuild);
      if (method === 'GET') return [...guild.automod.values()];
      const limits: Record<number, number> = { 1: 6, 3: 1, 4: 1, 5: 1, 6: 1 };
      const type = Number(body.trigger_type);
      this.checkAutomodActions(type, body);
      const same = [...guild.automod.values()].filter((rule) => rule.trigger_type === type).length;
      if (same >= (limits[type] ?? 1)) throw invalid(['AUTO_MODERATION_MAX_RULES_OF_TYPE_EXCEEDED']);
      const rule = { exempt_roles: [], exempt_channels: [], enabled: false, trigger_metadata: {}, ...body, id: this.id(), guild_id: guild.id, creator_id: this.bot.id };
      guild.automod.set(rule.id, rule);
      return rule;
    }
    if ((m = rest.match(/^\/auto-moderation\/rules\/(\d+)$/))) {
      this.need(P.ManageGuild);
      const rule = guild.automod.get(m[1] ?? '');
      if (!rule) throw new ApiError(404, 10_066, 'Unknown Auto Moderation Rule');
      if (method === 'DELETE') {
        guild.automod.delete(rule.id);
        return undefined;
      }
      if (method === 'PATCH') {
        this.checkAutomodActions(Number(rule.trigger_type), body);
        Object.assign(rule, body);
      }
      return rule;
    }
    throw new Error(`Atrapa nie zna ${method} ${path}. Dopisz obsługę w tests/support/fake-discord.ts`);
  }
}
