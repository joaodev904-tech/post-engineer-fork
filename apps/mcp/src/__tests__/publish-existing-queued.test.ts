import { describe, expect, it, vi } from 'vitest';

import type { PostEngineerClient } from '../client.js';
import type { PublishExistingInput } from '../client-types.js';
import { publishExisting } from '../client-publish-existing.js';
import type { PublishExistingArgs } from '../publish-existing-shape.js';
import { handlePublishExisting } from '../tools-publish-existing.js';

vi.mock('../analytics.js', () => ({
  mcpTelemetryHeaders: () => ({}),
  withTelemetryHeaders: (_headers: unknown, run: () => Promise<unknown>) => run(),
  withToolCall: (_tool: string, _action: string, run: () => Promise<unknown>) => run(),
  withTracking: (_toolName: string, handler: (args: unknown) => Promise<unknown>) => async (args: unknown) =>
    handler(args),
}));

const PERSONA_ID = '33333333-3333-4333-8333-333333333333';
const SLOT = { id: 'slot-7', slotAt: '2026-12-11T12:00:00.000Z', status: 'ready' };
const QUEUED_REPLY = { success: true, mode: 'asap', status: 'queued', approvalRequired: false, slot: SLOT };

function fakeClient(reply: unknown): PostEngineerClient {
  const request = vi.fn(async (path: string): Promise<unknown> => {
    if (path.startsWith('/api/persona/publishing-accounts')) return { success: true, defaults: { youtube: [] } };
    if (path === '/api/media/publish-existing') return reply;
    throw new Error(`unexpected request ${path}`);
  });
  return {
    request,
    getHeaders: () => ({ 'Content-Type': 'application/json' }),
    listSocialAccounts: vi.fn(async () => ({
      authenticated: true,
      accounts: [{ provider: 'youtube', recordId: 'rec-1', channelId: 'UC1', channelName: 'Maria Cooks' }],
    })),
    listPersonas: vi.fn(async () => ({ personas: [] })),
  } as unknown as PostEngineerClient;
}

const INPUT: PublishExistingInput = {
  media: { kind: 'upload', uploadId: '33333333-3333-4333-8333-333333333333' },
  accounts: { youtube: ['UC1'] },
  personaId: PERSONA_ID,
  title: 'T',
  firstComment: 'First!',
  description: 'D',
  mode: 'asap',
  timezone: 'UTC',
  idempotencyKey: 'key-1',
};

const ARGS: PublishExistingArgs = {
  mediaKind: 'upload',
  uploadId: '33333333-3333-4333-8333-333333333333',
  accounts: ['UC1'],
  personaId: PERSONA_ID,
  title: 'T',
  firstComment: 'First!',
  description: 'D',
  mode: 'asap',
  timezone: 'UTC',
  noPrompt: true,
};

function textOf(response: { content: Array<{ type: string; text?: string }> }): string {
  const block = response.content[0];
  return block?.type === 'text' && typeof block.text === 'string' ? block.text : '';
}

describe('publish_existing queued in the background', () => {
  it('narrows a queued asap reply to its post due now', async () => {
    const result = await publishExisting(fakeClient({ ...QUEUED_REPLY, replayed: true }), INPUT);
    expect(result).toEqual({ mode: 'asap', success: true, replayed: true, held: false, queued: true, slot: SLOT });
  });

  it('rejects a queued reply without a well-formed slot', async () => {
    await expect(publishExisting(fakeClient({ ...QUEUED_REPLY, slot: { id: 'slot-7' } }), INPUT)).rejects.toThrow(
      /Malformed publish-existing/,
    );
  });

  it('tells the agent that nothing is live yet and to poll the post', async () => {
    const response = await handlePublishExisting(fakeClient(QUEUED_REPLY), ARGS);
    expect(response.isError).toBeUndefined();
    const text = textOf(response);
    expect(text).toContain('Queued existing upload: post slot-7 is due now (status ready).');
    expect(text).toContain('poll posts (action: get, id: slot-7)');
    expect(text).toContain('"status":"queued"');
    expect(text).not.toContain('Published existing');
  });

  it('notes a replayed queue', async () => {
    const text = textOf(await handlePublishExisting(fakeClient({ ...QUEUED_REPLY, replayed: true }), ARGS));
    expect(text).toContain('(replayed: the same request was already queued)');
  });
});
