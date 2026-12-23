import { OverwriteType, PermissionFlagsBits as P } from 'discord.js';
import { z } from 'zod';

/** Same obliczenia, bez Discorda: co zmienić w uprawnieniach kanału, żeby go zablokować i potem wiernie odblokować. */

export interface Overwrite {
  id: string;
  type: OverwriteType;
  allow: bigint;
  deny: bigint;
}
export type Overwrites = ReadonlyMap<string, Overwrite>;
/** `remove`: usuń całe nadpisanie, zamiast je zmieniać. */
export type Change = Overwrite & { remove: boolean };

const WRITE = P.SendMessages | P.SendMessagesInThreads;
/** Wątki też: bez tego zablokowany kanał dalej żyje w nowych wątkach. */
export const LOCK_BITS = [P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads, P.CreatePrivateThreads];
const MASK = LOCK_BITS.reduce((sum, bit) => sum | bit, 0n);

const bits = z.string().transform(BigInt);
const StepSchema = z.object({
  id: z.string(),
  type: z.enum(OverwriteType),
  existed: z.boolean(),
  prevAllow: bits,
  prevDeny: bits,
  setAllow: bits,
  setDeny: bits,
});
/** Co było w nadpisaniu i co wpisuje blokada. Tylko bity blokady, reszty nie ruszamy. */
export type LockStep = z.infer<typeof StepSchema>;

/** JSON nie zna BigInt, więc bity zapisujemy jako tekst. */
export function writeSnapshot(steps: LockStep[]): string {
  return JSON.stringify(steps, (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value));
}

export function readSnapshot(json: string): LockStep[] {
  return z.array(StepSchema).parse(JSON.parse(json));
}

/**
 * Sam zakaz dla @everyone nie wystarcza: zgoda wpisana przy roli albo osobie jest od niego silniejsza,
 * więc trzeba odebrać każdą taką zgodę. `keepIds` to bot, jego własna rola i moderatorzy, ich nie ruszamy.
 *
 * @everyone jest na końcu, bo ten zakaz ucisza też bota. Gdy coś padnie wcześniej, kanał jeszcze działa.
 */
export function planLock(overwrites: Overwrites, who: { everyoneId: string; staffRoleId: string | null; keepIds: string[] }): LockStep[] {
  const { everyoneId, staffRoleId, keepIds } = who;
  const others = [...overwrites.values()].filter(({ id, allow }) => allow & MASK && ![everyoneId, staffRoleId, ...keepIds].includes(id));
  const step = (id: string, type: OverwriteType, setAllow: bigint, setDeny: bigint): LockStep => {
    const current = overwrites.get(id);
    return { id, type, existed: current !== undefined, prevAllow: (current?.allow ?? 0n) & MASK, prevDeny: (current?.deny ?? 0n) & MASK, setAllow, setDeny };
  };
  return [
    ...(staffRoleId ? [step(staffRoleId, OverwriteType.Role, WRITE, 0n)] : []),
    ...others.map(({ id, type, allow }) => step(id, type, 0n, allow & MASK)),
    step(everyoneId, OverwriteType.Role, 0n, MASK),
  ];
}

export function applyLock(overwrites: Overwrites, steps: LockStep[]): Change[] {
  return steps.map(({ id, type, setAllow, setDeny }) => {
    const { allow, deny } = overwrites.get(id) ?? { allow: 0n, deny: 0n };
    const touched = setAllow | setDeny;
    return { id, type, allow: (allow & ~touched) | setAllow, deny: (deny & ~touched) | setDeny, remove: false };
  });
}

/**
 * Przywraca tylko te bity, które dalej mają wartość wpisaną przez blokadę. Jeśli ktoś w trakcie
 * zmienił coś ręcznie, jego zmiana zostaje. Nadpisania usunięte ręcznie też nie wracają.
 */
export function planUnlock(overwrites: Overwrites, steps: LockStep[]): Change[] {
  return [...steps].reverse().flatMap((step) => {
    const current = overwrites.get(step.id);
    if (!current) return [];
    let { allow, deny } = current;
    for (const bit of LOCK_BITS) {
      const untouched = !((step.setAllow | step.setDeny) & bit);
      const changedByHand = (allow & bit) !== (step.setAllow & bit) || (deny & bit) !== (step.setDeny & bit);
      if (untouched || changedByHand) continue;
      allow = (allow & ~bit) | (step.prevAllow & bit);
      deny = (deny & ~bit) | (step.prevDeny & bit);
    }
    return [{ id: step.id, type: current.type, allow, deny, remove: !step.existed && allow === 0n && deny === 0n }];
  });
}
