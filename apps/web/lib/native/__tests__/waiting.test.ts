import { describe, expect, it } from 'vitest';
import { isNativeWaitingSlot, isSlotMutableWithNative, nativeWaitingRows } from '@/lib/native/waiting';

const NOW = new Date('2026-12-11T12:00:00.000Z');
const ACCESS_CHECK = '2026-12-11T17:45:00.000Z';
const PUBLISH_AT = '2026-12-11T18:00:00.000Z';
const CONFIRM = '2026-12-11T18:05:00.000Z';

function nativeOutcome(overrides: Record<string, unknown> = {}) {
  return {
    provider: 'youtube',
    accountId: 'yt-1',
    video: 'clip.mp4',
    status: 'scheduled',
    attempts: 1,
    code: null,
    requiresUser: false,
    notice: null,
    error: null,
    retryAt: null,
    nextEventAt: ACCESS_CHECK,
    native: {
      network: 'youtube',
      remoteId: 'vid-1',
      publishAt: PUBLISH_AT,
      syncedVersion: 1,
      status: 'scheduled',
    },
    ...overrides,
  };
}

function publishing(outcomes: readonly unknown[], publishNotBefore: string | null = ACCESS_CHECK) {
  return { status: 'publishing', publishNotBefore, outcomes };
}

describe('a slot that only waits on the network', () => {
  it('is waiting while every pending account holds a scheduled item', () => {
    expect(isNativeWaitingSlot(publishing([nativeOutcome()]), NOW)).toBe(true);
    expect(isNativeWaitingSlot(publishing([nativeOutcome({ nextEventAt: CONFIRM })], CONFIRM), NOW)).toBe(true);
  });

  it('is waiting after the network refused an edit', () => {
    const outOfSync = nativeOutcome({
      native: { network: 'youtube', remoteId: 'vid-1', publishAt: PUBLISH_AT, syncedVersion: 1, status: 'out_of_sync' },
      nextEventAt: undefined,
    });
    expect(isNativeWaitingSlot(publishing([outOfSync], null), NOW)).toBe(true);
  });

  it('is no longer waiting while a live claim holds the slot past its next event', () => {
    const due = nativeOutcome({ nextEventAt: '2026-12-11T11:59:00.000Z' });
    expect(isNativeWaitingSlot(publishing([due], '2026-12-11T12:06:00.000Z'), NOW)).toBe(false);
    expect(isNativeWaitingSlot(publishing([nativeOutcome({ nextEventAt: CONFIRM })], '2026-12-11T18:31:00.000Z'), NOW)).toBe(false);
  });

  it('is not waiting when the only pending item is a claim without an event left', () => {
    const outOfSync = nativeOutcome({
      native: { network: 'youtube', remoteId: 'vid-1', publishAt: PUBLISH_AT, syncedVersion: 1, status: 'out_of_sync' },
      nextEventAt: undefined,
    });
    expect(isNativeWaitingSlot(publishing([outOfSync], '2026-12-11T12:06:00.000Z'), NOW)).toBe(false);
  });

  it('is not waiting while an alarm account still has to publish', () => {
    const alarm = {
      provider: 'instagram',
      accountId: 'ig-1',
      video: 'clip.mp4',
      status: 'retrying',
      attempts: 1,
      code: 'transient',
      requiresUser: false,
      notice: null,
      error: null,
      retryAt: '2026-12-11T12:01:00.000Z',
      nextEventAt: '2026-12-11T12:01:00.000Z',
    };
    expect(isNativeWaitingSlot(publishing([nativeOutcome(), alarm], ACCESS_CHECK), NOW)).toBe(false);
  });

  it('is waiting on a mixed post whose alarm account is still ahead of its time', () => {
    const alarm = {
      provider: 'instagram',
      accountId: 'ig-1',
      video: '',
      status: 'scheduled_pending',
      attempts: 0,
      code: null,
      requiresUser: false,
      notice: null,
      error: null,
      retryAt: null,
      nextEventAt: PUBLISH_AT,
    };
    expect(isNativeWaitingSlot(publishing([nativeOutcome(), alarm], ACCESS_CHECK), NOW)).toBe(true);
  });

  it('is not waiting once every account reached a terminal state', () => {
    const published = nativeOutcome({ status: 'published', nextEventAt: undefined });
    expect(isNativeWaitingSlot(publishing([published], ACCESS_CHECK), NOW)).toBe(false);
    expect(isNativeWaitingSlot(publishing([], null), NOW)).toBe(false);
  });

  it('is not waiting outside the publishing status', () => {
    expect(isNativeWaitingSlot({ status: 'ready', publishNotBefore: null, outcomes: [nativeOutcome()] }, NOW)).toBe(false);
    expect(isNativeWaitingSlot({ status: 'published', publishNotBefore: null, outcomes: [published()] }, NOW)).toBe(false);
  });

  it('ignores rows it cannot read', () => {
    expect(nativeWaitingRows('publishing', ['nope', null, 3], NOW)).toBe(false);
    expect(nativeWaitingRows('publishing', undefined, NOW)).toBe(false);
  });
});

function published() {
  return nativeOutcome({ status: 'published', nextEventAt: undefined });
}

describe('isSlotMutableWithNative', () => {
  it('keeps every settled status editable', () => {
    for (const status of ['ready', 'awaiting_approval', 'failed', 'expired']) {
      expect(isSlotMutableWithNative({ status, publishNotBefore: null, outcomes: [] }, NOW)).toBe(true);
    }
  });

  it('lets a network-waiting slot be edited, deleted or replaced', () => {
    expect(isSlotMutableWithNative(publishing([nativeOutcome()]), NOW)).toBe(true);
  });

  it('keeps a really publishing slot on the alarm path', () => {
    expect(
      isSlotMutableWithNative(
        publishing([nativeOutcome({ nextEventAt: '2026-12-11T11:59:00.000Z' })], '2026-12-11T12:06:00.000Z'),
        NOW,
      ),
    ).toBe(false);
    expect(
      isSlotMutableWithNative(
        publishing([nativeOutcome({ status: 'retrying', native: undefined, nextEventAt: undefined })]),
        NOW,
      ),
    ).toBe(false);
  });

  it('refuses an unknown status', () => {
    expect(isSlotMutableWithNative({ status: 'nonsense', outcomes: [] }, NOW)).toBe(false);
  });
});
