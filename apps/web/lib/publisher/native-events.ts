import { PROVIDER_LABELS } from '@/lib/account-options';
import type { FirstCommentWarningCode } from '@/lib/contracts/first-comment';
import type { NativeTarget } from '@/lib/native/adapter';
import { nativeTargetKind } from '@/lib/native/plan';
import { NATIVE_MAX_CONFIRM_CHECKS, nativeConfirmAt, nativeEventTimes } from '@/lib/native/types';
import type { NativeState } from '@/lib/native/types';
import { MAX_PUBLISH_ATTEMPTS, PUBLISH_RETRY_DELAY_SECONDS } from '@/lib/publisher/constants';
import type { NativePublisherDeps } from '@/lib/publisher/native-deps';
import { postNativeFirstComment } from '@/lib/publisher/native-first-comment';
import { failOutcome, publishOutcome } from '@/lib/publisher/outcomes';
import { scrubErrorText } from '@/lib/publisher/scrub-error';
import { attemptsOf, type AccountOutcome, type PublishSlot } from '@/lib/publisher/types';

type NativeStep = 'access_check' | 'confirm';
export type NativeEventsResult = 'waiting' | 'expired' | 'published';
export type ScheduledOutcome = AccountOutcome & { native: NativeState };

export interface NativeEventsInput {
  slot: PublishSlot;
  deps: NativePublisherDeps;
  now: Date;
  persist: (fields: Record<string, unknown>) => Promise<void>;
}

const ACCESS_LAPSED_CODE = 'access_lapsed';
const UNKNOWN_CODE = 'publish_unknown';
const REMOVAL_RETRY_LIMIT = MAX_PUBLISH_ATTEMPTS;

export function isScheduledNative(outcome: AccountOutcome): outcome is ScheduledOutcome {
  return outcome.native !== undefined && outcome.native.status === 'scheduled';
}

function nativeStep(native: NativeState, now: Date): NativeStep | null {
  const times = nativeEventTimes(native.publishAt, now);
  if (times === null) return null;
  if (now.getTime() >= times.confirmAt.getTime()) return 'confirm';
  if (now.getTime() >= times.accessCheckAt.getTime()) return 'access_check';
  return null;
}

function ownEventDue(outcome: AccountOutcome, now: Date): boolean {
  if (outcome.nextEventAt === undefined) return true;
  const at = Date.parse(outcome.nextEventAt);
  return Number.isNaN(at) || at <= now.getTime();
}

function ownerOf(slot: PublishSlot): string | null {
  return slot.userId === null ? slot.schedule.userId : slot.userId;
}

function targetOf(outcome: ScheduledOutcome, slot: PublishSlot): NativeTarget | null {
  const userId = ownerOf(slot);
  if (userId === null) return null;
  return {
    network: outcome.native.network,
    userId,
    accountId: outcome.accountId,
    remoteId: outcome.native.remoteId,
    kind: nativeTargetKind(slot.mediaKind),
  };
}

function nextConfirmAt(native: NativeState, checks: number): string | null {
  const at = nativeConfirmAt(native.publishAt, checks);
  return at === null ? null : at.toISOString();
}

async function accessLapsed(input: NativeEventsInput): Promise<boolean> {
  const userId = ownerOf(input.slot);
  if (userId === null) return false;
  const until = await input.deps.accessUntil(userId);
  if (until === null) return true;
  return until.getTime() <= input.now.getTime();
}

function basedOn(native: NativeState, changes: Partial<NativeState>): NativeState {
  return { ...native, ...changes };
}

function markOutOfSync(outcome: ScheduledOutcome, reason: string, itemUrl: string | null): void {
  outcome.native = basedOn(outcome.native, {
    status: 'out_of_sync',
    outOfSyncReason: scrubErrorText(reason, 200),
    ...(itemUrl === null ? {} : { remoteUrl: itemUrl }),
  });
  delete outcome.nextEventAt;
}

function removalRetryAt(outcome: AccountOutcome, now: Date): Date {
  const used = attemptsOf(outcome);
  outcome.attempts = used + 1;
  const index = Math.min(Math.max(used - 1, 0), PUBLISH_RETRY_DELAY_SECONDS.length - 1);
  return new Date(now.getTime() + (PUBLISH_RETRY_DELAY_SECONDS[index] ?? 0) * 1000);
}

type RemovalOutcome = 'retry' | 'removed';

async function removeOne(outcome: ScheduledOutcome, input: NativeEventsInput): Promise<RemovalOutcome> {
  const target = targetOf(outcome, input.slot);
  if (target === null) {
    markOutOfSync(outcome, 'the slot has no owner to cancel with', null);
    return 'removed';
  }
  const adapter = input.deps.adapter(outcome.native.network);
  const removed = await adapter.remove(target);
  if (removed.ok) {
    outcome.native = basedOn(outcome.native, { status: 'cancelled' });
    return 'removed';
  }
  if (removed.code === 'transient' && attemptsOf(outcome) < REMOVAL_RETRY_LIMIT) {
    outcome.nextEventAt = removalRetryAt(outcome, input.now).toISOString();
    return 'retry';
  }
  markOutOfSync(outcome, removed.message, adapter.remoteUrl(target));
  return 'removed';
}

function removableNow(native: NativeState, now: Date): boolean {
  const publishAt = Date.parse(native.publishAt);
  return Number.isNaN(publishAt) || now.getTime() < publishAt;
}

function lapsedItems(input: NativeEventsInput): { remove: ScheduledOutcome[]; confirm: ScheduledOutcome[] } {
  const items: { remove: ScheduledOutcome[]; confirm: ScheduledOutcome[] } = { remove: [], confirm: [] };
  for (const outcome of input.slot.outcomes.filter(isScheduledNative)) {
    if (removableNow(outcome.native, input.now)) items.remove.push(outcome);
    else items.confirm.push(outcome);
  }
  return items;
}

async function removeScheduled(items: ScheduledOutcome[], input: NativeEventsInput): Promise<RemovalOutcome> {
  let retry = false;
  for (const outcome of items) {
    if ((await removeOne(outcome, input)) === 'retry') retry = true;
  }
  return retry ? 'retry' : 'removed';
}

function expiredNotice(label: string, kept: boolean): string {
  return (
    `${label} did not publish this post because the access for this account ended. ` +
    (kept
      ? `The scheduled item could not be removed from ${label}: delete it there before scheduling it again.`
      : `The scheduled item was removed from ${label}: restore access and schedule the post again.`)
  );
}

function expireOutcomes(input: NativeEventsInput): void {
  for (const outcome of input.slot.outcomes) {
    if (outcome.native === undefined) continue;
    if (outcome.status === 'failed' || outcome.native.status === 'confirmed') continue;
    const label = PROVIDER_LABELS[outcome.native.network];
    const kept = outcome.native.status === 'out_of_sync';
    outcome.status = 'failed';
    outcome.code = ACCESS_LAPSED_CODE;
    outcome.requiresUser = true;
    outcome.error = null;
    outcome.retryAt = null;
    delete outcome.nextEventAt;
    outcome.notice = expiredNotice(label, kept);
  }
}

async function closeLapsedSlot(items: ScheduledOutcome[], input: NativeEventsInput): Promise<NativeEventsResult> {
  expireOutcomes(input);
  if (!items.some((outcome) => outcome.native.status === 'confirmed')) {
    await input.persist({ publish_outcomes: input.slot.outcomes });
    await input.deps.expireSlot(input.slot.id);
    return 'expired';
  }
  await input.persist({
    publish_outcomes: input.slot.outcomes,
    status: 'published',
    published_at: input.now.toISOString(),
    publish_not_before: null,
  });
  return 'published';
}

export async function settleLapsedAccess(input: NativeEventsInput): Promise<NativeEventsResult> {
  const items = lapsedItems(input);
  const removal = await removeScheduled(items.remove, input);
  for (const outcome of items.confirm) await confirmOutcome(outcome, input);
  const waiting = items.confirm.some((outcome) => outcome.native.status === 'scheduled');
  if (removal === 'retry' || waiting) {
    await input.persist({ publish_outcomes: input.slot.outcomes });
    return 'waiting';
  }
  return closeLapsedSlot(items.confirm, input);
}

function confirmedLink(network: NativeState['network'], url: string | null): Record<string, string> {
  if (url === null) return {};
  if (network === 'youtube') return { videoUrl: url };
  return { permalink: url };
}

function publishConfirmed(outcome: ScheduledOutcome, url: string | null, warnings: FirstCommentWarningCode[]): void {
  outcome.native = basedOn(outcome.native, { status: 'confirmed', ...(url === null ? {} : { remoteUrl: url }) });
  const link = confirmedLink(outcome.native.network, url);
  publishOutcome(outcome, warnings.length === 0 ? link : { ...link, warnings });
  delete outcome.nextEventAt;
}

function checkOnNetwork(outcome: ScheduledOutcome, detail: string | null): void {
  const label = PROVIDER_LABELS[outcome.native.network];
  outcome.native = basedOn(outcome.native, { status: 'unknown' });
  outcome.status = 'failed';
  outcome.code = UNKNOWN_CODE;
  outcome.requiresUser = true;
  outcome.error = detail === null ? null : scrubErrorText(detail, 200);
  outcome.notice =
    `${label} did not tell us whether it published this post. Check ${label} before posting it again: ` +
    'this slot will not publish it a second time.';
  outcome.retryAt = null;
  delete outcome.nextEventAt;
}

function pendingAgain(outcome: ScheduledOutcome, detail: string | null): void {
  const checks = (outcome.native.checks ?? 0) + 1;
  if (checks >= NATIVE_MAX_CONFIRM_CHECKS) {
    outcome.native = basedOn(outcome.native, { checks });
    checkOnNetwork(outcome, detail);
    return;
  }
  outcome.native = basedOn(outcome.native, { checks });
  outcome.status = 'scheduled';
  outcome.error = detail === null ? null : scrubErrorText(detail, 200);
  const next = nextConfirmAt(outcome.native, checks);
  if (next === null) delete outcome.nextEventAt;
  else outcome.nextEventAt = next;
}

function missingItem(outcome: ScheduledOutcome, now: Date): void {
  const label = PROVIDER_LABELS[outcome.native.network];
  outcome.native = basedOn(outcome.native, { status: 'cancelled' });
  failOutcome(outcome, `${label} no longer has this scheduled post, so it was not published`, UNKNOWN_CODE, now);
  delete outcome.nextEventAt;
}

function firstCommentOf(
  outcome: ScheduledOutcome,
  input: NativeEventsInput,
  target: NativeTarget,
): Promise<FirstCommentWarningCode[]> {
  return postNativeFirstComment({
    adapter: input.deps.adapter(outcome.native.network),
    native: outcome.native,
    target,
    accountId: outcome.accountId,
    text: input.slot.firstComment,
    record: (result) => {
      outcome.native = basedOn(outcome.native, { firstComment: result });
    },
  });
}

async function confirmOutcome(outcome: ScheduledOutcome, input: NativeEventsInput): Promise<void> {
  const target = targetOf(outcome, input.slot);
  if (target === null) {
    missingItem(outcome, input.now);
    return;
  }
  const reading = await input.deps.adapter(outcome.native.network).read(target);
  if (!reading.ok) {
    pendingAgain(outcome, reading.message);
    return;
  }
  if (reading.value.status === 'published') {
    publishConfirmed(outcome, reading.value.url, await firstCommentOf(outcome, input, target));
    return;
  }
  if (reading.value.status === 'missing') {
    missingItem(outcome, input.now);
    return;
  }
  pendingAgain(outcome, null);
}

function settleAccessCheck(outcome: ScheduledOutcome): void {
  const next = nextConfirmAt(outcome.native, outcome.native.checks ?? 0);
  if (next === null) delete outcome.nextEventAt;
  else outcome.nextEventAt = next;
  outcome.status = 'scheduled';
  outcome.error = null;
}

export async function runNativeEvents(input: NativeEventsInput): Promise<NativeEventsResult> {
  const due = input.slot.outcomes.filter(
    (outcome): outcome is ScheduledOutcome => isScheduledNative(outcome) && ownEventDue(outcome, input.now),
  );
  if (due.length === 0) return 'waiting';
  const stepOf = (outcome: ScheduledOutcome): NativeStep | null => nativeStep(outcome.native, input.now);
  if (due.some((outcome) => stepOf(outcome) === 'access_check') && (await accessLapsed(input))) {
    return settleLapsedAccess(input);
  }
  for (const outcome of due) {
    if (stepOf(outcome) === 'confirm') await confirmOutcome(outcome, input);
    else settleAccessCheck(outcome);
  }
  await input.persist({ publish_outcomes: input.slot.outcomes });
  return 'waiting';
}
