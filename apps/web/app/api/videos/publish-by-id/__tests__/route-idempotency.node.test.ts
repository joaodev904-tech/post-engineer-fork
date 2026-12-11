import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { PublishByIdResponseSchema } from '@/lib/contracts/videos';

vi.mock('@/lib/access', () => ({ assertAccessActive: vi.fn(async () => null) }));
vi.mock('@/lib/request-auth', () => ({ requireSupabaseSession: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({
  applyRateLimit: vi.fn(async () => null),
  RATE_LIMITS: { signedVideoUpload: {}, publishById: {} },
}));
vi.mock('@/lib/posthog-server', () => ({
  getPostHogServer: vi.fn(() => ({ capture: vi.fn(), captureAs: vi.fn() })),
}));
vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), generateLogId: vi.fn(() => 'log-1') },
}));
vi.mock('@/lib/upload/publish-handlers', () => ({ PUBLISH_HANDLERS: {} }));
vi.mock('@/lib/upload/handlers', () => ({
  buildUploadErrorResponse: vi.fn(() => NextResponse.json({ success: false }, { status: 500 })),
}));
vi.mock('@/lib/videos/signed-upload', () => ({
  VideoUploadError: class VideoUploadError extends Error {},
  createSupabaseVideoUploadStore: vi.fn(() => ({})),
}));
vi.mock('@/lib/supabase/service', () => ({
  createSupabaseServiceClient: vi.fn(() => ({
    from: (table: string) =>
      table === 'personas'
        ? { select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: '33333333-3333-4333-8333-333333333333' }, error: null }) }) }) }) }
        : { select: () => ({ eq: async () => ({ data: [{ provider: 'instagram', provider_account_id: 'ig-1' }], error: null }) }) },
  })),
}));
vi.mock('@/lib/videos/upload-slot-reference', () => ({ assertUploadNotScheduled: vi.fn(async () => undefined) }));
vi.mock('@/lib/videos/upload-storage', () => ({ createVideoUploadStorage: vi.fn(() => ({})) }));
vi.mock('@/lib/dispatch/dispatch', () => ({ syncSlotDispatch: vi.fn(async () => 'interval') }));
vi.mock('../direct-slot', () => {
  class DirectScheduleExistsError extends Error {}
  return {
    DirectScheduleExistsError,
    findDirectReplay: vi.fn(async () => null),
    queueDirectPublish: vi.fn(async () => ({ id: SLOT_ID, slotAt: '2026-12-11T10:00:00.000Z', status: 'ready' })),
  };
});

import { POST } from '../route';
import { DirectScheduleExistsError, findDirectReplay, queueDirectPublish, type DirectSlotDeps } from '../direct-slot';
import { requireSupabaseSession } from '@/lib/request-auth';
import { assertUploadNotScheduled } from '@/lib/videos/upload-slot-reference';
import { deterministicUuid, PUBLISH_BY_ID_NAMESPACE } from '@/lib/idempotency';

const USER = 'user-uuid-1';
const UPLOAD_ID = '11111111-1111-4111-8111-111111111111';
const PERSONA_ID = '33333333-3333-4333-8333-333333333333';
const SLOT_ID = '44444444-4444-4444-8444-444444444444';
const KEYED_SCHEDULE = deterministicUuid(PUBLISH_BY_ID_NAMESPACE, `${USER}:retry-key-1`);
const PUBLISHED = { id: SLOT_ID, slotAt: '2026-12-11T10:00:00+00:00', status: 'published' };

function post(extra: Record<string, unknown> = {}) {
  return POST(
    new Request('https://post-engineer.com/api/videos/publish-by-id', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        personaId: PERSONA_ID,
        uploadId: UPLOAD_ID,
        provider: 'instagram',
        accountIds: ['ig-1'],
        caption: 'hi',
        firstComment: 'Link in bio',
        ...extra,
      }),
    }),
  );
}

function queuedDeps(): DirectSlotDeps {
  const call = vi.mocked(queueDirectPublish).mock.calls[0];
  if (call === undefined) throw new Error('queueDirectPublish was not called');
  return call[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireSupabaseSession).mockResolvedValue({ auth: { userId: USER, accessToken: 'token' }, error: null } as never);
});

describe('POST /api/videos/publish-by-id with an idempotencyKey', () => {
  it('stores the schedule under an id derived from the caller and the key', async () => {
    const response = await post({ idempotencyKey: ' retry-key-1 ' });
    expect(response.status).toBe(200);
    expect(await response.json()).not.toHaveProperty('replayed');
    expect(findDirectReplay).toHaveBeenCalledWith(expect.anything(), USER, KEYED_SCHEDULE);
    expect(queuedDeps().newId()).toBe(KEYED_SCHEDULE);
  });

  it('replays the first answer without touching the upload when the key was used before', async () => {
    vi.mocked(findDirectReplay).mockResolvedValueOnce(PUBLISHED);
    const response = await post({ idempotencyKey: 'retry-key-1', uploadId: '22222222-2222-4222-8222-222222222222' });
    const payload = (await response.json()) as Record<string, unknown>;
    expect(response.status).toBe(200);
    expect(payload).toEqual({ success: true, status: 'queued', provider: 'instagram', slot: PUBLISHED, replayed: true, logId: 'log-1' });
    expect(PublishByIdResponseSchema.safeParse(payload).success).toBe(true);
    expect(assertUploadNotScheduled).not.toHaveBeenCalled();
    expect(queueDirectPublish).not.toHaveBeenCalled();
  });

  it('replays a concurrent request that stored the schedule first', async () => {
    vi.mocked(queueDirectPublish).mockRejectedValueOnce(new DirectScheduleExistsError(KEYED_SCHEDULE));
    vi.mocked(findDirectReplay).mockResolvedValueOnce(null).mockResolvedValueOnce(PUBLISHED);
    const response = await post({ idempotencyKey: 'retry-key-1' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ replayed: true, slot: PUBLISHED });
  });

  it('answers 409 while the first request has not stored its slot yet', async () => {
    vi.mocked(queueDirectPublish).mockRejectedValueOnce(new DirectScheduleExistsError(KEYED_SCHEDULE));
    const response = await post({ idempotencyKey: 'retry-key-1' });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'PUBLISH_IN_PROGRESS', field: 'idempotencyKey' });
  });

  it('draws a fresh schedule id per call without a key', async () => {
    await post();
    expect(findDirectReplay).not.toHaveBeenCalled();
    const deps = queuedDeps();
    expect(deps.newId()).not.toBe(deps.newId());
  });
});
