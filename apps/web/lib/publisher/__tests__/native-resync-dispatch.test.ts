import { describe, expect, it, vi } from 'vitest';
import type { NativeAdapter } from '@/lib/native/adapter';
import { clearNativeForReupload, resyncNativeAccount, type NativeSyncDeps, type NativeSyncSlot } from '@/lib/native/sync';
import { blankOutcome } from '@/lib/publisher/outcomes';
import type { AccountOutcome } from '@/lib/publisher/types';
import { dispatchAtOf } from './migration-131-dispatch-at';

const NOW = new Date('2026-12-11T12:00:00.000Z');
const PUBLISH_AT = '2026-12-20T18:00:00.000Z';
const ACCESS_CHECK_AT = '2026-12-20T17:45:00.000Z';

function nativeOutcome(status: 'scheduled' | 'out_of_sync'): AccountOutcome {
  const outcome: AccountOutcome = {
    ...blankOutcome('facebook', 'page-1', 'clip.mp4', 1),
    status,
    native: {
      network: 'facebook',
      remoteId: '1_2',
      publishAt: PUBLISH_AT,
      syncedVersion: 1,
      status,
    },
  };
  if (status === 'scheduled') outcome.nextEventAt = ACCESS_CHECK_AT;
  return outcome;
}

function slotOf(outcomes: AccountOutcome[]): NativeSyncSlot {
  return {
    id: 'slot-1',
    userId: 'user-1',
    slotAt: PUBLISH_AT,
    publishNotBefore: ACCESS_CHECK_AT,
    mediaKind: 'upload',
    title: 'Title',
    description: 'Copy',
    tags: null,
    outcomes,
  };
}

interface Save {
  publishNotBefore: string | null;
}

function deps(): { deps: NativeSyncDeps; saves: Save[] } {
  const saves: Save[] = [];
  const adapter: NativeAdapter = {
    network: 'facebook',
    canDeleteRemote: true,
    remoteUrl: (target) => `https://www.facebook.com/${target.remoteId}`,
    update: vi.fn(async () => ({ ok: true as const, value: { publishAt: new Date(PUBLISH_AT) } })),
    remove: vi.fn(async () => ({ ok: true as const, value: { removed: true as const } })),
    read: vi.fn(async () => ({ ok: true as const, value: { status: 'scheduled' as const, url: null } })),
  };
  return {
    saves,
    deps: {
      adapter: () => adapter,
      saveSlot: async (_slotId, _outcomes, publishNotBefore) => {
        saves.push({ publishNotBefore });
      },
      clock: () => NOW,
    },
  };
}

describe('the wake-up time after the account is cleared for a new upload', () => {
  it('fires now after a resync, not at the old access check', async () => {
    const slot = slotOf([nativeOutcome('out_of_sync')]);
    const fixture = deps();

    const result = await resyncNativeAccount({ slot, provider: 'facebook', accountId: 'page-1' }, fixture.deps);

    expect(result.ok).toBe(true);
    const at = dispatchAtOf({
      status: 'publishing',
      slotAt: slot.slotAt,
      publishNotBefore: fixture.saves[0]?.publishNotBefore ?? null,
      outcomes: slot.outcomes,
    });
    expect(at).toEqual(NOW);
  });

  it('fires now after a media replacement deletes the item', async () => {
    const slot = slotOf([nativeOutcome('scheduled')]);
    const fixture = deps();

    await clearNativeForReupload({ slot }, fixture.deps);

    const at = dispatchAtOf({
      status: 'ready',
      slotAt: slot.slotAt,
      publishNotBefore: null,
      outcomes: slot.outcomes,
    });
    expect(at).toEqual(NOW);
  });
});
