import { isSlotMutable } from '@/lib/contracts/slot-lifecycle';

const PUBLISHING_STATUS = 'publishing';
const TERMINAL_OUTCOME_STATUSES: readonly string[] = ['published', 'failed'];
const WAITING_NATIVE_STATUSES: readonly string[] = ['scheduled', 'out_of_sync'];

export interface SlotWaitingState {
  status: string;
  publishNotBefore?: string | null;
  outcomes?: readonly unknown[];
}

interface PendingOutcome {
  nativeWaiting: boolean;
  eventAt: number | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function timeOf(value: unknown): number | null {
  if (typeof value !== 'string' || value === '') return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function pendingOutcomeOf(raw: unknown): PendingOutcome | null {
  if (!isRecord(raw)) return null;
  const status = typeof raw.status === 'string' ? raw.status : '';
  if (TERMINAL_OUTCOME_STATUSES.includes(status)) return null;
  const native = isRecord(raw.native) ? raw.native : null;
  const nativeStatus = native !== null && typeof native.status === 'string' ? native.status : null;
  return {
    nativeWaiting: nativeStatus !== null && WAITING_NATIVE_STATUSES.includes(nativeStatus),
    eventAt: timeOf(raw.nextEventAt),
  };
}

function pendingOutcomes(outcomes: readonly unknown[] | undefined): PendingOutcome[] {
  if (outcomes === undefined) return [];
  return outcomes.flatMap((raw) => {
    const outcome = pendingOutcomeOf(raw);
    return outcome === null ? [] : [outcome];
  });
}

function earliestEvent(pending: readonly PendingOutcome[]): number | null {
  let found: number | null = null;
  for (const outcome of pending) {
    if (outcome.eventAt === null) continue;
    if (found === null || outcome.eventAt < found) found = outcome.eventAt;
  }
  return found;
}

export function nativeWaitingRows(
  status: string,
  outcomes: readonly unknown[] | undefined,
  now: Date,
): boolean {
  if (status !== PUBLISHING_STATUS) return false;
  const pending = pendingOutcomes(outcomes);
  if (pending.length === 0) return false;
  if (!pending.some((outcome) => outcome.nativeWaiting)) return false;
  return pending.every((outcome) => outcome.nativeWaiting || outcome.eventAt === null || outcome.eventAt > now.getTime());
}

export function isNativeWaitingSlot(slot: SlotWaitingState, now: Date): boolean {
  if (!nativeWaitingRows(slot.status, slot.outcomes, now)) return false;
  const hold = timeOf(slot.publishNotBefore ?? null);
  if (hold === null) return true;
  const earliest = earliestEvent(pendingOutcomes(slot.outcomes));
  return earliest !== null && hold <= earliest;
}

export function isSlotMutableWithNative(slot: SlotWaitingState, now: Date): boolean {
  return isSlotMutable(slot.status) || isNativeWaitingSlot(slot, now);
}
