import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/service', () => ({ createSupabaseServiceClient: vi.fn() }));
vi.mock('@/lib/request-auth', () => ({ requireSupabaseSession: vi.fn() }));
vi.mock('@/lib/analytics', () => ({ trackApiEvent: vi.fn() }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('@/lib/rate-limit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/rate-limit')>();
  return { ...actual, applyRateLimit: vi.fn(async () => null) };
});
vi.mock('@/lib/storage/media-store', () => ({
  signMediaReadUrl: vi.fn(async (_area: string, path: string) => `https://signed.test/${path}`),
  removeMedia: vi.fn(async () => ({ error: null })),
}));
vi.mock('@/lib/persona-photo', () => ({ rollbackStoragePath: vi.fn(async () => undefined) }));
vi.mock('@/lib/after-response', () => ({ runAfterResponse: vi.fn(async (_label: string, work: () => Promise<unknown>) => { await work(); }) }));
vi.mock('../../take-photo', () => ({ takeUploadedPhoto: vi.fn() }));
const posthogMock = vi.hoisted(() => ({ capture: vi.fn(), captureAs: vi.fn(), captureException: vi.fn(), captureExceptionAs: vi.fn() }));
vi.mock('@/lib/posthog-server', () => ({ getPostHogServer: vi.fn(() => posthogMock) }));

import { GET, POST } from '../route';
import { DELETE } from '../[id]/route';
import { POST as SET_MAIN } from '../[id]/main/route';
import { createSupabaseServiceClient } from '@/lib/supabase/service';
import { requireSupabaseSession } from '@/lib/request-auth';
import { applyRateLimit, CALLER_RATE_LIMITS, RATE_LIMITS } from '@/lib/rate-limit';
import { removeMedia, signMediaReadUrl } from '@/lib/storage/media-store';
import { rollbackStoragePath } from '@/lib/persona-photo';
import { takeUploadedPhoto } from '../../take-photo';
import { ListPersonaPhotosResponseSchema, PERSONA_PHOTO_LIMIT, addPersonaPhoto, setPersonaMainPhoto, deletePersonaPhoto } from '@/lib/contracts/persona-photos';
import { fakeSupabase, hasOp, opArgs, type FakeCall, type FakeResult } from '../../__tests__/fake-supabase';

const USER_ID = 'user-uuid-1';
const PERSONA_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_PERSONA_ID = '22222222-2222-4222-8222-222222222222';
const PHOTO_ID = '33333333-3333-4333-8333-333333333333';
const UPLOAD_ID = '44444444-4444-4444-8444-444444444444';
const PHOTO_ROW = { id: PHOTO_ID, storage_path: `${USER_ID}/${PERSONA_ID}/photos/a.png`, created_at: '2026-12-01T10:00:00.000Z' };

interface Setup {
  persona?: FakeResult;
  photos?: FakeResult;
  count?: FakeResult;
  insert?: FakeResult;
  lookup?: FakeResult;
  deleted?: FakeResult;
  rpc?: { error: { code: string; message: string } | null };
  personaIds?: string[] | null;
}

function setup(options: Setup = {}) {
  const { client, calls } = fakeSupabase((call: FakeCall) => {
    if (call.table === 'personas') return options.persona ?? { data: { id: PERSONA_ID, photo_path: `${USER_ID}/${PERSONA_ID}/photos/main.png` } };
    if (hasOp(call, 'insert')) return options.insert ?? { data: PHOTO_ROW };
    if (hasOp(call, 'delete')) return options.deleted ?? { data: { storage_path: PHOTO_ROW.storage_path } };
    if (hasOp(call, 'maybeSingle')) return options.lookup ?? { data: { id: PHOTO_ID, persona_id: PERSONA_ID } };
    const select = opArgs(call, 'select')[0];
    if ((select?.[1] as { head?: boolean } | undefined)?.head === true) return options.count ?? { count: 2 };
    return options.photos ?? { data: [PHOTO_ROW] };
  });
  const rpc = vi.fn(async () => options.rpc ?? { error: null });
  vi.mocked(createSupabaseServiceClient).mockReturnValue({ ...client, rpc } as never);
  vi.mocked(requireSupabaseSession).mockResolvedValue({
    auth: { userId: USER_ID, accessToken: 'token', isApiKey: options.personaIds !== undefined, personaIds: options.personaIds ?? null },
    error: null,
  } as never);
  return { calls, rpc };
}

function photoCall(calls: FakeCall[], method: string): FakeCall | undefined {
  return calls.find((call) => call.table === 'persona_photos' && hasOp(call, method));
}

function postRequest(body: unknown): Request {
  return new Request('http://localhost/api/persona/photos', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const context = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(takeUploadedPhoto).mockResolvedValue({ ok: true, photoPath: `${USER_ID}/${PERSONA_ID}/photos/new.png` });
});

describe('GET /api/persona/photos', () => {
  it('answers 401 without a session', async () => {
    setup();
    vi.mocked(requireSupabaseSession).mockResolvedValue({ auth: null, error: NextResponse.json({ success: false }, { status: 401 }) } as never);
    expect((await GET(new Request(`http://localhost/api/persona/photos?personaId=${PERSONA_ID}`))).status).toBe(401);
  });

  it('lists the main photo and the gallery with signed links, oldest first', async () => {
    const { calls } = setup();
    const res = await GET(new Request(`http://localhost/api/persona/photos?personaId=${PERSONA_ID}`));
    expect(res.status).toBe(200);
    const body = ListPersonaPhotosResponseSchema.parse(await res.json());
    expect(body).toEqual({
      success: true,
      mainUrl: `https://signed.test/${USER_ID}/${PERSONA_ID}/photos/main.png`,
      photos: [{ id: PHOTO_ID, url: `https://signed.test/${PHOTO_ROW.storage_path}`, createdAt: PHOTO_ROW.created_at }],
      limit: PERSONA_PHOTO_LIMIT,
    });
    const list = photoCall(calls, 'order') as FakeCall;
    expect(opArgs(list, 'eq')).toEqual([['persona_id', PERSONA_ID], ['user_id', USER_ID]]);
    expect(opArgs(list, 'order')).toEqual([['created_at', { ascending: true }], ['id', { ascending: true }]]);
    expect(vi.mocked(applyRateLimit).mock.calls[0]?.[1]).toBe(CALLER_RATE_LIMITS.personaPhotos.browser);
  });

  it('answers mainUrl null when the persona has no photo', async () => {
    setup({ persona: { data: { id: PERSONA_ID, photo_path: null } }, photos: { data: [] } });
    const body = ListPersonaPhotosResponseSchema.parse(await (await GET(new Request(`http://localhost/api/persona/photos?personaId=${PERSONA_ID}`))).json());
    expect(body.mainUrl).toBeNull();
    expect(body.photos).toEqual([]);
  });

  it('refuses a persona outside the key scope before reading anything', async () => {
    const { calls } = setup({ personaIds: [OTHER_PERSONA_ID] });
    const res = await GET(new Request(`http://localhost/api/persona/photos?personaId=${PERSONA_ID}`));
    expect(res.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it('refuses an empty key scope', async () => {
    const { calls } = setup({ personaIds: [] });
    expect((await GET(new Request(`http://localhost/api/persona/photos?personaId=${PERSONA_ID}`))).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it('refuses a missing or malformed personaId and unknown query keys', async () => {
    setup();
    expect((await GET(new Request('http://localhost/api/persona/photos'))).status).toBe(400);
    expect((await GET(new Request('http://localhost/api/persona/photos?personaId=nope'))).status).toBe(400);
    expect((await GET(new Request(`http://localhost/api/persona/photos?personaId=${PERSONA_ID}&limit=3`))).status).toBe(400);
  });

  it('answers 404 for a persona the user does not own', async () => {
    setup({ persona: { data: null } });
    expect((await GET(new Request(`http://localhost/api/persona/photos?personaId=${PERSONA_ID}`))).status).toBe(404);
  });

  it('fails loudly when a link cannot be signed', async () => {
    setup();
    vi.mocked(signMediaReadUrl).mockRejectedValueOnce(new Error('r2 down'));
    expect((await GET(new Request(`http://localhost/api/persona/photos?personaId=${PERSONA_ID}`))).status).toBe(500);
  });
});

describe('POST /api/persona/photos', () => {
  it('takes the completed upload and stores it in the gallery', async () => {
    const { calls } = setup();
    const res = await POST(postRequest({ personaId: PERSONA_ID, photoUploadId: UPLOAD_ID }));
    expect(res.status).toBe(201);
    const body = addPersonaPhoto.response.parse(await res.json());
    expect(body.photo).toEqual({ id: PHOTO_ID, url: `https://signed.test/${PHOTO_ROW.storage_path}`, createdAt: PHOTO_ROW.created_at });
    expect(takeUploadedPhoto).toHaveBeenCalledWith('POST /api/persona/photos', USER_ID, PERSONA_ID, UPLOAD_ID);
    expect(opArgs(photoCall(calls, 'insert') as FakeCall, 'insert')).toEqual([[
      { persona_id: PERSONA_ID, user_id: USER_ID, storage_path: `${USER_ID}/${PERSONA_ID}/photos/new.png` },
    ]]);
    expect(vi.mocked(applyRateLimit).mock.calls[0]?.[1]).toBe(RATE_LIMITS.personaWrite);
  });

  it('refuses a full gallery before it consumes the upload', async () => {
    setup({ count: { count: PERSONA_PHOTO_LIMIT } });
    const res = await POST(postRequest({ personaId: PERSONA_ID, photoUploadId: UPLOAD_ID }));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'PERSONA_PHOTO_LIMIT_REACHED' });
    expect(takeUploadedPhoto).not.toHaveBeenCalled();
  });

  it('answers the limit and deletes the copied photo when the database cap wins a race', async () => {
    setup({ insert: { error: { code: 'PT409', message: 'persona_photo_limit_reached' } } });
    const res = await POST(postRequest({ personaId: PERSONA_ID, photoUploadId: UPLOAD_ID }));
    expect(res.status).toBe(409);
    expect(rollbackStoragePath).toHaveBeenCalledWith(expect.anything(), `${USER_ID}/${PERSONA_ID}/photos/new.png`);
  });

  it('deletes the copied photo and answers 500 when the insert fails', async () => {
    setup({ insert: { error: { code: 'XX000', message: 'boom' } } });
    expect((await POST(postRequest({ personaId: PERSONA_ID, photoUploadId: UPLOAD_ID }))).status).toBe(500);
    expect(rollbackStoragePath).toHaveBeenCalledTimes(1);
  });

  it('passes on the upload error', async () => {
    setup();
    vi.mocked(takeUploadedPhoto).mockResolvedValueOnce({ ok: false, response: NextResponse.json({ code: 'VIDEO_UPLOAD_NOT_READY' }, { status: 409 }) });
    const res = await POST(postRequest({ personaId: PERSONA_ID, photoUploadId: UPLOAD_ID }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: 'VIDEO_UPLOAD_NOT_READY' });
  });

  it.each([
    [{ personaId: PERSONA_ID }],
    [{ personaId: PERSONA_ID, photoUploadId: 'not-a-uuid' }],
    [{ personaId: PERSONA_ID, photoUploadId: UPLOAD_ID, caption: 'x' }],
  ])('refuses an invalid body %j', async (body) => {
    setup();
    expect((await POST(postRequest(body))).status).toBe(400);
    expect(takeUploadedPhoto).not.toHaveBeenCalled();
  });

  it('refuses a persona outside the key scope', async () => {
    const { calls } = setup({ personaIds: [OTHER_PERSONA_ID] });
    expect((await POST(postRequest({ personaId: PERSONA_ID, photoUploadId: UPLOAD_ID }))).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it('answers 404 for a persona the user does not own', async () => {
    setup({ persona: { data: null } });
    expect((await POST(postRequest({ personaId: PERSONA_ID, photoUploadId: UPLOAD_ID }))).status).toBe(404);
    expect(takeUploadedPhoto).not.toHaveBeenCalled();
  });
});

describe('POST /api/persona/photos/[id]/main', () => {
  it('swaps the photo with the main photo in one database call', async () => {
    const { rpc } = setup();
    const res = await SET_MAIN(new Request(`http://localhost/api/persona/photos/${PHOTO_ID}/main`, { method: 'POST' }), context(PHOTO_ID));
    expect(res.status).toBe(200);
    expect(setPersonaMainPhoto.response.parse(await res.json())).toEqual({ success: true, id: PHOTO_ID });
    expect(rpc).toHaveBeenCalledWith('set_persona_main_photo', { p_user_id: USER_ID, p_photo_id: PHOTO_ID });
  });

  it('answers 404 for an unknown photo', async () => {
    const { rpc } = setup({ lookup: { data: null } });
    const res = await SET_MAIN(new Request(`http://localhost/api/persona/photos/${PHOTO_ID}/main`, { method: 'POST' }), context(PHOTO_ID));
    expect(res.status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('answers 404 when the photo disappears before the swap', async () => {
    setup({ rpc: { error: { code: 'PT404', message: 'persona_photo_not_found' } } });
    expect((await SET_MAIN(new Request(`http://localhost/api/persona/photos/${PHOTO_ID}/main`, { method: 'POST' }), context(PHOTO_ID))).status).toBe(404);
  });

  it('refuses a photo of a persona outside the key scope', async () => {
    const { rpc } = setup({ personaIds: [OTHER_PERSONA_ID] });
    expect((await SET_MAIN(new Request(`http://localhost/api/persona/photos/${PHOTO_ID}/main`, { method: 'POST' }), context(PHOTO_ID))).status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('refuses a malformed id', async () => {
    const { calls } = setup();
    expect((await SET_MAIN(new Request('http://localhost/api/persona/photos/x/main', { method: 'POST' }), context('x'))).status).toBe(400);
    expect(calls).toEqual([]);
  });
});

describe('DELETE /api/persona/photos/[id]', () => {
  it('deletes the row, then the stored object it held', async () => {
    const { calls } = setup();
    const res = await DELETE(new Request(`http://localhost/api/persona/photos/${PHOTO_ID}`, { method: 'DELETE' }), context(PHOTO_ID));
    expect(res.status).toBe(200);
    expect(deletePersonaPhoto.response.parse(await res.json())).toEqual({ success: true, id: PHOTO_ID });
    expect(opArgs(photoCall(calls, 'delete') as FakeCall, 'eq')).toEqual([['id', PHOTO_ID], ['user_id', USER_ID]]);
    expect(removeMedia).toHaveBeenCalledWith('personas', [PHOTO_ROW.storage_path]);
  });

  it('removes the object the deleted row held, not the one read before', async () => {
    setup({ deleted: { data: { storage_path: `${USER_ID}/${PERSONA_ID}/photos/old-main.png` } } });
    await DELETE(new Request(`http://localhost/api/persona/photos/${PHOTO_ID}`, { method: 'DELETE' }), context(PHOTO_ID));
    expect(removeMedia).toHaveBeenCalledWith('personas', [`${USER_ID}/${PERSONA_ID}/photos/old-main.png`]);
  });

  it('answers 404 and removes nothing when the row is already gone', async () => {
    setup({ deleted: { data: null } });
    expect((await DELETE(new Request(`http://localhost/api/persona/photos/${PHOTO_ID}`, { method: 'DELETE' }), context(PHOTO_ID))).status).toBe(404);
    expect(removeMedia).not.toHaveBeenCalled();
  });

  it('refuses a photo of a persona outside the key scope', async () => {
    const { calls } = setup({ personaIds: [] });
    expect((await DELETE(new Request(`http://localhost/api/persona/photos/${PHOTO_ID}`, { method: 'DELETE' }), context(PHOTO_ID))).status).toBe(403);
    expect(photoCall(calls, 'delete')).toBeUndefined();
  });
});
