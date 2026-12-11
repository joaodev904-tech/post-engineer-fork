import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

import type { PostEngineerClient } from '../client.js';
import { publishVideoDirect } from '../client-publish-file.js';
import { publishUploadedVideo } from '../client-publish-uploaded.js';
import { PublishVideoDirectSchema } from '../publish-direct-shape.js';
import { PublishUploadedVideoSchema } from '../publish-uploaded-shape.js';
import { handlePublishVideoDirect } from '../tools.js';
import { handlePublishUploadedVideo } from '../tools-publish-uploaded.js';

vi.mock('../analytics.js', () => ({
  mcpTelemetryHeaders: () => ({}),
  withTelemetryHeaders: (_headers: unknown, run: () => Promise<unknown>) => run(),
  withToolCall: (_tool: string, _action: string, run: () => Promise<unknown>) => run(),
  withTracking: (_toolName: string, handler: (args: unknown) => Promise<unknown>) => async (args: unknown) =>
    handler(args),
}));
vi.mock('../signed-upload.js', () => ({ uploadBytes: vi.fn(async () => UPLOAD_ID) }));

const PERSONA_ID = '33333333-3333-4333-8333-333333333333';
const UPLOAD_ID = '22222222-2222-4222-8222-222222222222';
const SLOT = { id: '44444444-4444-4444-8444-444444444444', slotAt: '2026-12-11T10:00:00+00:00', status: 'published' };
const dir = mkdtempSync(join(tmpdir(), 'pe-mcp-idem-'));
const videoPath = join(dir, 'clip.mp4');
writeFileSync(videoPath, Buffer.alloc(8, 0));

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function fakeClient(reply: Record<string, unknown>) {
  const request = vi.fn(async (_path: string, _init?: unknown): Promise<unknown> => ({
    success: true,
    status: 'queued',
    provider: 'instagram',
    slot: SLOT,
    logId: 'log-1',
    ...reply,
  }));
  const client = {
    request,
    getHeaders: () => ({ 'Content-Type': 'application/json' }),
    publishVideoDirect: (input: Parameters<typeof publishVideoDirect>[1]) => publishVideoDirect(client as unknown as PostEngineerClient, input),
  };
  return { client: client as unknown as PostEngineerClient, request };
}

function sentBody(request: ReturnType<typeof vi.fn>, index = 0): Record<string, unknown> {
  const calls = request.mock.calls.filter(([path]) => path === '/api/videos/publish-by-id') as Array<[string, { body: string }]>;
  const call = calls[index];
  if (call === undefined) throw new Error('publish-by-id was not called that often');
  return JSON.parse(call[1].body) as Record<string, unknown>;
}

function textOf(response: { content: Array<{ type: string; text?: string }> }): string {
  const block = response.content[0];
  return block?.type === 'text' && typeof block.text === 'string' ? block.text : '';
}

const INSTAGRAM = { personaId: PERSONA_ID, provider: 'instagram' as const, accountIds: ['ig-1'], caption: 'hi', firstComment: 'First!' };

describe('idempotencyKey on direct publishes', () => {
  it('takes a trimmed key of at most 200 characters on from_file and publish_upload', () => {
    expect(PublishVideoDirectSchema.parse({ ...INSTAGRAM, videoPath, idempotencyKey: ' key-1 ' }).idempotencyKey).toBe('key-1');
    expect(PublishUploadedVideoSchema.parse({ ...INSTAGRAM, uploadId: UPLOAD_ID, idempotencyKey: 'key-1' }).idempotencyKey).toBe('key-1');
    expect(PublishVideoDirectSchema.safeParse({ ...INSTAGRAM, videoPath, idempotencyKey: 'k'.repeat(201) }).success).toBe(false);
    expect(PublishVideoDirectSchema.safeParse({ ...INSTAGRAM, videoPath, idempotencyKey: '  ' }).success).toBe(false);
  });

  it('sends the from_file key to publish-by-id after the upload and reports a replay', async () => {
    const { client, request } = fakeClient({ replayed: true });
    const response = await handlePublishVideoDirect(client, { ...INSTAGRAM, videoPath, idempotencyKey: 'retry-1' });
    expect(response.isError).toBeUndefined();
    expect(sentBody(request)).toMatchObject({ uploadId: UPLOAD_ID, idempotencyKey: 'retry-1' });
    const text = textOf(response);
    expect(text).toContain('Already queued for instagram with this idempotencyKey (replayed, nothing new was queued)');
    expect(text).toContain(`has status published`);
    expect(text).toContain('"replayed":true');
  });

  it('sends no key when the caller gave none and keeps a fresh answer unmarked', async () => {
    const { client, request } = fakeClient({ slot: { ...SLOT, status: 'ready' } });
    const result = await publishVideoDirect(client, { ...INSTAGRAM, videoPath });
    expect(sentBody(request)).not.toHaveProperty('idempotencyKey');
    expect(result).not.toHaveProperty('replayed');
    expect(textOf(await handlePublishVideoDirect(client, { ...INSTAGRAM, videoPath }))).toContain('is due now (status ready)');
  });

  it('passes the publish_upload key through too', async () => {
    const { client, request } = fakeClient({});
    await publishUploadedVideo(client, { ...INSTAGRAM, uploadId: UPLOAD_ID, idempotencyKey: ' retry-2 ' });
    expect(sentBody(request).idempotencyKey).toBe('retry-2');
    await handlePublishUploadedVideo(client, { ...INSTAGRAM, uploadId: UPLOAD_ID, idempotencyKey: 'retry-3' });
    expect(sentBody(request, 1).idempotencyKey).toBe('retry-3');
  });
});
