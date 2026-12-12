import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { FirstCommentError } from '@/lib/first-comment/http';
import type { NativeAdapter, NativeTarget } from '@/lib/native/adapter';
import { ATTEMPT_LEASE_SECONDS } from '@/lib/publisher/constants';
import { blankOutcome } from '@/lib/publisher/outcomes';
import type { NativePublisherDeps } from '@/lib/publisher/native-deps';
import { publishSlot, type PublishSlotDeps } from '@/lib/publisher/publish-slot';
import type { AccountOutcome, PublishSlot } from '@/lib/publisher/types';
import type { PublishFn } from '@/lib/publisher/publish-accounts';
import type { PublisherStore } from '@/lib/publisher/store-types';
import { SLOT_ID, UPLOAD_ID, USER_ID, makeSlot, makeStore } from './helpers';

const VIDEO = `${UPLOAD_ID}.mp4`;
const SLOT_AT = '2026-11-27T18:00:00.000Z';
const ACCESS_CHECK_AT = '2026-11-27T17:45:00.000Z';
const CONFIRM_AT = '2026-11-27T18:05:00.000Z';
const ACCESS_CHECK_FIRE = new Date('2026-11-27T17:50:00.000Z');
const CONFIRM_FIRE = new Date('2026-11-27T18:06:00.000Z');

function scheduled(overrides: Partial<AccountOutcome> = {}): AccountOutcome {
  return {
    ...blankOutcome('youtube', 'yt-1', VIDEO, 1),
    status: 'scheduled',
    native: { network: 'youtube', remoteId: 'vid-1', publishAt: SLOT_AT, syncedVersion: 1, status: 'scheduled' },
    nextEventAt: ACCESS_CHECK_AT,
    ...overrides,
  };
}

function slotWith(outcomes: AccountOutcome[], firstComment: string | null = null): PublishSlot {
  return makeSlot({ slotAt: SLOT_AT, outcomes, mediaKind: 'upload', mediaRef: UPLOAD_ID, firstComment });
}

interface AdapterSpy {
  adapter: NativeAdapter;
  removed: NativeTarget[];
  read: NativeTarget[];
}

function adapter(overrides: Partial<NativeAdapter> = {}): AdapterSpy {
  const removed: NativeTarget[] = [];
  const read: NativeTarget[] = [];
  const base: NativeAdapter = {
    network: 'youtube',
    canDeleteRemote: true,
    remoteUrl: (target) => 'https://www.youtube.com/watch?v=' + target.remoteId,
    update: async () => ({ ok: true, value: { publishAt: new Date(SLOT_AT) } }),
    remove: async (target) => {
      removed.push(target);
      return { ok: true, value: { removed: true } };
    },
    read: async (target) => {
      read.push(target);
      return { ok: true, value: { status: 'published', url: 'https://www.youtube.com/watch?v=vid-1' } };
    },
  };
  return { adapter: { ...base, ...overrides }, removed, read };
}

function build(input: {
  now: Date;
  outcomes: AccountOutcome[];
  adapter?: AdapterSpy;
  accessUntil?: Date | null;
  store?: Partial<PublisherStore>;
  firstComment?: string | null;
}) {
  const store = makeStore(input.store);
  const nativeAdapter = (input.adapter ?? adapter()).adapter;
  const expireSlot = vi.fn(async () => undefined);
  const native: NativePublisherDeps = {
    adapter: () => nativeAdapter,
    accessUntil: async () => (input.accessUntil === undefined ? new Date('2027-01-01T00:00:00.000Z') : input.accessUntil),
    expireSlot,
  };
  const publish = vi.fn<PublishFn>(async () => ({ ok: true, response: { success: true, results: [] } }));
  const deps: PublishSlotDeps = {
    store,
    publish,
    clock: () => input.now,
    track: vi.fn(),
    discord: vi.fn(async () => true),
    mailFailed: vi.fn(async () => undefined),
    mailPartial: vi.fn(async () => undefined),
    mailThumbnail: vi.fn(async () => undefined),
    newLogId: () => 'log-1',
    leaseSeconds: ATTEMPT_LEASE_SECONDS,
    native,
  };
  const slot = slotWith(input.outcomes, input.firstComment ?? null);
  return { deps, store, slot, publish, expireSlot };
}

function lastOutcomes(store: ReturnType<typeof makeStore>): AccountOutcome[] {
  const update = [...store.updates].reverse().find((fields) => fields.publish_outcomes !== undefined);
  return (update?.publish_outcomes ?? []) as AccountOutcome[];
}

describe('the access check before a native publish', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('only moves the next event to the confirm time while access holds', async () => {
    const spy = adapter();
    const { deps, store, slot, publish, expireSlot } = build({
      now: ACCESS_CHECK_FIRE,
      outcomes: [scheduled()],
      adapter: spy,
    });

    const published = await publishSlot(deps, slot);

    expect(published).toBe(false);
    expect(spy.removed).toEqual([]);
    expect(expireSlot).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(lastOutcomes(store)[0]?.nextEventAt).toBe(CONFIRM_AT);
    expect(store.updates.at(-1)).toMatchObject({ status: 'publishing' });
  });

  it('removes the scheduled item and expires the slot once access lapsed', async () => {
    const spy = adapter();
    const { deps, store, slot, expireSlot } = build({
      now: ACCESS_CHECK_FIRE,
      outcomes: [scheduled()],
      accessUntil: new Date('2026-11-27T17:00:00.000Z'),
      adapter: spy,
    });

    await publishSlot(deps, slot);

    expect(spy.removed).toEqual([{
      network: 'youtube',
      userId: USER_ID,
      accountId: 'yt-1',
      remoteId: 'vid-1',
      kind: 'video',
    }]);
    expect(expireSlot).toHaveBeenCalledWith(SLOT_ID);
    const outcome = lastOutcomes(store)[0];
    expect(outcome).toMatchObject({ status: 'failed', code: 'access_lapsed', requiresUser: true });
    expect(outcome?.notice).toContain('removed from YouTube');
    expect(outcome?.native?.status).toBe('cancelled');
    expect(store.updates.some((fields) => fields.status === 'failed')).toBe(false);
  });

  it('keeps the item and retries the removal when the network fails transiently', async () => {
    const native = adapter({
      remove: vi.fn<NativeAdapter['remove']>(async () => ({ ok: false, code: 'transient', message: 'network down' })),
    });
    const { deps, store, slot, expireSlot } = build({
      now: ACCESS_CHECK_FIRE,
      outcomes: [scheduled()],
      adapter: native,
      accessUntil: new Date('2026-11-27T17:00:00.000Z'),
    });

    await publishSlot(deps, slot);

    expect(expireSlot).not.toHaveBeenCalled();
    const outcome = lastOutcomes(store)[0];
    expect(outcome?.native?.status).toBe('scheduled');
    expect(outcome?.nextEventAt).toBe(new Date(ACCESS_CHECK_FIRE.getTime() + 30_000).toISOString());
  });

  it('ends the retry chain and tells the owner to delete the item on the network', async () => {
    const native = adapter({
      remove: vi.fn<NativeAdapter['remove']>(async () => ({ ok: false, code: 'transient', message: 'network down' })),
    });
    const { deps, store, slot, expireSlot } = build({
      now: ACCESS_CHECK_FIRE,
      outcomes: [scheduled({ attempts: 3 })],
      adapter: native,
      accessUntil: new Date('2026-11-27T17:00:00.000Z'),
    });

    await publishSlot(deps, slot);

    expect(expireSlot).toHaveBeenCalledWith(SLOT_ID);
    const outcome = lastOutcomes(store)[0];
    expect(outcome?.native?.status).toBe('out_of_sync');
    expect(outcome?.native?.remoteUrl).toBe('https://www.youtube.com/watch?v=vid-1');
    expect(outcome?.notice).toContain('could not be removed from YouTube');
  });

  it('still removes the item inside the freeze window, while the network has not published', async () => {
    const spy = adapter();
    const { deps, store, slot, expireSlot } = build({
      now: new Date('2026-11-27T17:59:00.000Z'),
      outcomes: [scheduled()],
      adapter: spy,
      accessUntil: new Date('2026-11-27T17:00:00.000Z'),
    });

    await publishSlot(deps, slot);

    expect(spy.removed).toHaveLength(1);
    expect(spy.read).toEqual([]);
    expect(expireSlot).toHaveBeenCalledWith(SLOT_ID);
    expect(lastOutcomes(store)[0]?.native?.status).toBe('cancelled');
  });

  it('reads the item instead of deleting it once the publish time has passed', async () => {
    const spy = adapter();
    const { deps, store, slot, expireSlot } = build({
      now: new Date('2026-11-27T18:02:00.000Z'),
      outcomes: [scheduled()],
      adapter: spy,
      accessUntil: new Date('2026-11-27T17:00:00.000Z'),
    });

    const published = await publishSlot(deps, slot);

    expect(published).toBe(false);
    expect(spy.removed).toEqual([]);
    expect(spy.read).toHaveLength(1);
    expect(expireSlot).not.toHaveBeenCalled();
    const outcome = lastOutcomes(store)[0];
    expect(outcome).toMatchObject({ status: 'published', videoUrl: 'https://www.youtube.com/watch?v=vid-1' });
    expect(outcome?.native?.status).toBe('confirmed');
    expect(store.updates.at(-1)).toMatchObject({ status: 'published', publish_not_before: null });
  });
});

describe('the confirm check after a native publish', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('marks the post published with its public URL once the network shows it', async () => {
    const spy = adapter();
    const { deps, store, slot } = build({
      now: CONFIRM_FIRE,
      outcomes: [scheduled({ nextEventAt: CONFIRM_AT })],
      adapter: spy,
    });

    const published = await publishSlot(deps, slot);

    expect(published).toBe(true);
    expect(spy.read).toHaveLength(1);
    const outcome = lastOutcomes(store)[0];
    expect(outcome).toMatchObject({ status: 'published', videoUrl: 'https://www.youtube.com/watch?v=vid-1' });
    expect(outcome?.native?.status).toBe('confirmed');
    expect(outcome?.nextEventAt).toBeUndefined();
    expect(store.updates.at(-1)).toMatchObject({ status: 'published' });
  });

  it('checks three times, then marks the account unknown with a link to the network', async () => {
    const pending = adapter({
      read: vi.fn<NativeAdapter['read']>(async () => ({ ok: true, value: { status: 'scheduled', url: null } })),
    });
    const first = build({ now: CONFIRM_FIRE, outcomes: [scheduled({ nextEventAt: CONFIRM_AT })], adapter: pending });
    await publishSlot(first.deps, first.slot);
    const afterFirst = lastOutcomes(first.store)[0];
    expect(afterFirst).toMatchObject({ status: 'scheduled', native: { checks: 1 } });
    expect(afterFirst?.nextEventAt).toBe(new Date('2026-11-27T18:10:00.000Z').toISOString());

    const second = build({
      now: new Date('2026-11-27T18:11:00.000Z'),
      outcomes: afterFirst === undefined ? [] : [afterFirst],
      adapter: pending,
    });
    await publishSlot(second.deps, second.slot);
    const afterSecond = lastOutcomes(second.store)[0];
    expect(afterSecond).toMatchObject({ native: { checks: 2 } });

    const third = build({
      now: new Date('2026-11-27T18:26:00.000Z'),
      outcomes: afterSecond === undefined ? [] : [afterSecond],
      adapter: pending,
    });
    await publishSlot(third.deps, third.slot);

    const outcome = lastOutcomes(third.store)[0];
    expect(outcome).toMatchObject({ status: 'failed', code: 'publish_unknown', requiresUser: true });
    expect(outcome?.native?.status).toBe('unknown');
    expect(outcome?.notice).toContain('Check YouTube');
    expect(third.store.updates.at(-1)).toMatchObject({ status: 'failed' });
  });

  it('fails the account with a clear message when the item is gone', async () => {
    const gone = adapter({
      read: vi.fn<NativeAdapter['read']>(async () => ({ ok: true, value: { status: 'missing', url: null } })),
    });
    const { deps, store, slot } = build({
      now: CONFIRM_FIRE,
      outcomes: [scheduled({ nextEventAt: CONFIRM_AT })],
      adapter: gone,
    });

    await publishSlot(deps, slot);

    const outcome = lastOutcomes(store)[0];
    expect(outcome).toMatchObject({ status: 'failed' });
    expect(outcome?.native?.status).toBe('cancelled');
    expect(outcome?.error).toContain('no longer has this scheduled post');
    expect(outcome?.nextEventAt).toBeUndefined();
  });
});

describe('the first comment of a natively scheduled post', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function withComment(post: NativeAdapter['postFirstComment']): AdapterSpy {
    return adapter({ postFirstComment: post });
  }

  it('posts the comment once the network shows the item published', async () => {
    const post = vi.fn<NonNullable<NativeAdapter['postFirstComment']>>(async () => undefined);
    const { deps, store, slot } = build({
      now: CONFIRM_FIRE,
      outcomes: [scheduled({ nextEventAt: CONFIRM_AT })],
      adapter: withComment(post),
      firstComment: 'Link in bio',
    });

    const published = await publishSlot(deps, slot);

    expect(published).toBe(true);
    expect(post).toHaveBeenCalledWith(
      { network: 'youtube', userId: USER_ID, accountId: 'yt-1', remoteId: 'vid-1', kind: 'video' },
      'Link in bio',
    );
    const outcome = lastOutcomes(store)[0];
    expect(outcome).toMatchObject({ status: 'published', videoUrl: 'https://www.youtube.com/watch?v=vid-1' });
    expect(outcome?.native).toMatchObject({ status: 'confirmed', firstComment: 'posted' });
    expect(outcome?.warnings).toBeUndefined();
  });

  it('never posts it a second time for an item that already recorded it', async () => {
    const post = vi.fn<NonNullable<NativeAdapter['postFirstComment']>>(async () => undefined);
    const { deps, slot } = build({
      now: CONFIRM_FIRE,
      outcomes: [
        scheduled({
          nextEventAt: CONFIRM_AT,
          native: {
            network: 'youtube',
            remoteId: 'vid-1',
            publishAt: SLOT_AT,
            syncedVersion: 1,
            status: 'scheduled',
            firstComment: 'posted',
          },
        }),
      ],
      adapter: withComment(post),
      firstComment: 'Link in bio',
    });

    await publishSlot(deps, slot);

    expect(post).not.toHaveBeenCalled();
  });

  it('keeps the post published and warns the owner when the comment fails', async () => {
    const { deps, store, slot } = build({
      now: CONFIRM_FIRE,
      outcomes: [scheduled({ nextEventAt: CONFIRM_AT })],
      adapter: withComment(
        vi.fn<NonNullable<NativeAdapter['postFirstComment']>>(async () => {
          throw new FirstCommentError('FACEBOOK_COMMENT_FAILED: boom', 500);
        }),
      ),
      firstComment: 'Link in bio',
    });

    await publishSlot(deps, slot);

    const outcome = lastOutcomes(store)[0];
    expect(outcome).toMatchObject({ status: 'published', warnings: ['FIRST_COMMENT_FAILED'] });
    expect(outcome?.native).toMatchObject({ status: 'confirmed', firstComment: 'failed' });
  });

  it('asks the owner to reconnect when the network refuses the comment for permissions', async () => {
    const { deps, store, slot } = build({
      now: CONFIRM_FIRE,
      outcomes: [scheduled({ nextEventAt: CONFIRM_AT })],
      adapter: withComment(
        vi.fn<NonNullable<NativeAdapter['postFirstComment']>>(async () => {
          throw new FirstCommentError('YOUTUBE_COMMENT_FAILED: scopes', 401);
        }),
      ),
      firstComment: 'Link in bio',
    });

    await publishSlot(deps, slot);

    expect(lastOutcomes(store)[0]).toMatchObject({
      status: 'published',
      warnings: ['FIRST_COMMENT_RECONNECT_REQUIRED'],
    });
  });

  it('leaves the post alone when the slot has no first comment', async () => {
    const post = vi.fn<NonNullable<NativeAdapter['postFirstComment']>>(async () => undefined);
    const { deps, store, slot } = build({
      now: CONFIRM_FIRE,
      outcomes: [scheduled({ nextEventAt: CONFIRM_AT })],
      adapter: withComment(post),
    });

    await publishSlot(deps, slot);

    expect(post).not.toHaveBeenCalled();
    expect(lastOutcomes(store)[0]).toMatchObject({ status: 'published' });
  });

  it('does not comment on a network that has no first comment', async () => {
    const post = vi.fn<NonNullable<NativeAdapter['postFirstComment']>>(async () => undefined);
    const fanvue: AccountOutcome = {
      ...scheduled({ nextEventAt: CONFIRM_AT }),
      provider: 'fanvue',
      accountId: 'fv-1',
      native: { network: 'fanvue', remoteId: 'post-1', publishAt: SLOT_AT, syncedVersion: 1, status: 'scheduled' },
    };
    const fanvueRead = adapter({
      network: 'fanvue',
      postFirstComment: post,
      read: vi.fn<NativeAdapter['read']>(async () => ({
        ok: true,
        value: { status: 'published', url: 'https://www.fanvue.com/posts/post-1' },
      })),
    });
    const { deps, store, slot } = build({
      now: CONFIRM_FIRE,
      outcomes: [fanvue],
      adapter: fanvueRead,
      firstComment: 'Link in bio',
    });

    await publishSlot(deps, slot);

    expect(post).not.toHaveBeenCalled();
    expect(lastOutcomes(store)[0]).toMatchObject({
      status: 'published',
      permalink: 'https://www.fanvue.com/posts/post-1',
    });
  });
});
