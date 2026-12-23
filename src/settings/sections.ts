import { z } from 'zod';
import type { SettingsSection } from './store.js';

const id = z.string().nullable().default(null);

function section<T extends object>(key: string, schema: z.ZodType<T>): SettingsSection<T> {
  // Od razu przy starcie wychodzi, że jakieś pole nie ma wartości domyślnej.
  schema.parse({});
  return { key, schema };
}

/** Role i kanały, których bot używa. Zakłada je `/konfiguracja start`, zmienia `/ustawienia`. */
export const Bindings = section(
  'bindings',
  z.object({
    /** Moderacja: ma na Discordzie uprawnienia do kar. */
    moderatorRoleId: id,
    /** Obsługa ticketów: dostęp do ticketów i nic poza tym. */
    ticketRoleId: id,
    /** Zaufana osoba (najlepiej dorosła) od poufnych spraw. */
    trustedRoleId: id,
    /** Kategoria Discorda, w której powstają kanały ticketów. */
    ticketParentId: id,
    /** Kanał z panelem ticketów. */
    ticketPanelChannelId: id,
    caseLogChannelId: id,
    eventLogChannelId: id,
    transcriptChannelId: id,
    /** Dostaje ją każdy, kto potwierdzi konto szkolne przez `/weryfikacja`. */
    verifiedRoleId: id,
  }),
);

export const General = section(
  'general',
  z.object({
    /** Do kogo iść z odwołaniem albo pytaniem o dane, np. „pani Kowalska, sala 12”. Bez tego nie ma panelu ticketów. */
    contact: z.string().max(200).default(''),
  }),
);

export const Tickets = section(
  'tickets',
  z.object({
    panelChannelId: id,
    panelMessageId: id,
    maxPerUser: z.number().int().min(1).max(5).default(2),
    cooldownSeconds: z.number().int().min(0).max(3_600).default(60),
    /** Po tylu godzinach ciszy autora bot przypomina. 0 wyłącza. */
    inactivityHours: z.number().int().min(0).max(720).default(72),
    /** Tyle godzin po przypomnieniu bot zamyka ticket. */
    graceHours: z.number().int().min(1).max(168).default(24),
    /** Tyle godzin po zamknięciu bot usuwa kanał. */
    deleteAfterHours: z.number().int().min(1).max(168).default(72),
  }),
);

/** Ile dni trzymamy dane. Górne limity są celowe: nie ma ustawienia „na zawsze”. */
export const Retention = section(
  'retention',
  z.object({
    ticketDays: z.number().int().min(1).max(180).default(30),
    caseDays: z.number().int().min(30).max(365).default(180),
    eventDays: z.number().int().min(7).max(90).default(30),
  }),
);

/** Domyślnie wyłączone jest wszystko, co opisuje zachowanie zwykłych członków. */
export const EventLog = section(
  'event-log',
  z.object({
    members: z.boolean().default(false),
    moderation: z.boolean().default(true),
    server: z.boolean().default(true),
  }),
);

/** Kanał z wpisami o GórkaGuesserze i to, co już na nim było. */
export const GameNews = section(
  'game-news',
  z.object({
    channelId: id,
    launched: z.boolean().default(false),
    /** Ostatnie odliczanie (liczba dni) i data ostatniej układanki. */
    countdown: z.string().default(''),
    puzzle: z.string().default(''),
  }),
);

export const Welcome = section(
  'welcome',
  z.object({
    channelId: id,
    text: z.string().max(1_000).default('Cześć {osoba}! Miło, że jesteś na {serwer}.'),
    autoroleId: id,
  }),
);
