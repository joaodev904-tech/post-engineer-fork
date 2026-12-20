import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fakeSupabase, hasOp, opArgs, type FakeCall, type FakeResult } from '@/app/api/persona/__tests__/fake-supabase';
import { CurrentTestsResponseSchema, EndedTestsResponseSchema } from '@/lib/contracts/experiment-tests-overview';
import { EXPERIMENT_ENDED_PAGE_SIZE } from '@/lib/contracts/experiment-tests';
import { loadCurrentTests, loadEndedTests } from '../ab-tests-overview';

vi.mock('server-only', () => ({}));

const USER = 'user-1';
const PERSONA = '11111111-1111-4111-8111-111111111111';

function testRow(id: string, status: string, queuePosition: number) {
  const finished = status === 'finished';
  return {
    id,
    persona_id: PERSONA,
    provider: 'youtube',
    account_id: 'UC-ana',
    variable: 'title',
    metric: 'views_lift',
    hypothesis: 'Questions beat statements',
    variant_a_name: 'Statement',
    variant_a_description: 'A plain statement title',
    variant_b_name: 'Question',
    variant_b_description: 'A question title',
    thumbnail_tag: null,
    target_per_variant: 6,
    status,
    stopped_by: status === 'stopped' ? 'owner' : null,
    queue_position: queuePosition,
    created_at: '2026-12-01T00:00:00Z',
    started_at: status === 'queued' ? null : '2026-12-01T00:00:00Z',
    ended_at: status === 'finished' || status === 'stopped' ? '2026-12-10T00:00:00Z' : null,
    result: finished
      ? {
          metric: 'views_lift',
          window: '7d',
          pairs: 6,
          label: 'clear',
          leader: 'b',
          pValue: 0.03,
          difference: 120,
          arms: {
            a: { posts: 6, median: 100, lift: null, pValue: null, label: 'insufficient', direction: null },
            b: { posts: 6, median: 220, lift: null, pValue: null, label: 'insufficient', direction: null },
          },
        }
      : null,
  };
}

const POSTS = [
  { id: 'post-a1', status: 'published', published_at: '2026-12-02T10:00:00Z', experiment_assignments: { arm: 'a' } },
  { id: 'post-b1', status: 'published', published_at: '2026-12-03T10:00:00Z', experiment_assignments: { arm: 'b' } },
  { id: 'post-a2', status: 'pending', published_at: null, experiment_assignments: { arm: 'a' } },
];

function metricRow(postId: string, views: number) {
  return {
    post_id: postId,
    provider: 'youtube',
    account_id: 'UC-ana',
    external_id: `yt-${postId}`,
    metrics_window: '7d',
    views,
    likes: 1,
    comments: 0,
    average_view_percentage: 40,
    collected_at: '2026-12-15T00:00:00Z',
  };
}

interface Setup {
  tests: FakeResult;
  progress?: { data: unknown; error: { message: string } | null };
  memories?: FakeResult;
  proposals?: FakeResult;
}

function setup(options: Setup) {
  const { client, calls } = fakeSupabase((call: FakeCall) => {
    if (call.table === 'experiments') return options.tests;
    if (call.table === 'scheduled_posts') return { data: POSTS };
    if (call.table === 'post_metrics') return { data: [metricRow('post-a1', 100), metricRow('post-b1', 300)] };
    if (call.table === 'persona_memories') return options.memories ?? { data: [] };
    if (call.table === 'persona_bible_proposals') return options.proposals ?? { data: [] };
    throw new Error(`unexpected table ${call.table}`);
  });
  const rpc = vi.fn(async () => options.progress ?? { data: [], error: null });
  const supabase = Object.assign(client, { rpc }) as unknown as SupabaseClient;
  return { supabase, calls, rpc };
}

describe('loadCurrentTests', () => {
  it('returns each running test with its live arm counts, next arm and partial comparison, and the queue in order', async () => {
    const { supabase, calls, rpc } = setup({
      tests: { data: [testRow('run-1', 'running', 1), testRow('queue-1', 'queued', 2), testRow('queue-2', 'queued', 3)] },
      progress: { data: [{ experiment_id: 'run-1', a_count: 2, b_count: 1, next_arm: 'b' }], error: null },
    });
    const current = await loadCurrentTests(supabase, USER, PERSONA, undefined);
    expect(CurrentTestsResponseSchema.parse({ success: true, ...current })).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith('experiment_progress', { p_user_id: USER, p_experiment_ids: ['run-1'] });
    expect(current.running).toHaveLength(1);
    expect(current.running[0]).toMatchObject({ posts: { a: 2, b: 1 }, nextArm: 'b', partial: { pairs: 1, leader: 'b', difference: 200 } });
    expect(current.queued.map((test) => test.id)).toEqual(['queue-1', 'queue-2']);
    const listCall = calls.find((call) => call.table === 'experiments');
    expect(listCall === undefined ? [] : opArgs(listCall, 'in')).toEqual([['status', ['running', 'queued']]]);
    expect(listCall === undefined ? [] : opArgs(listCall, 'order')).toEqual([['queue_position', { ascending: true }]]);
  });

  it('filters by account and skips the progress read when nothing runs', async () => {
    const { supabase, calls, rpc } = setup({ tests: { data: [testRow('queue-1', 'queued', 2)] } });
    const current = await loadCurrentTests(supabase, USER, PERSONA, 'UC-ana');
    expect(current).toMatchObject({ running: [], queued: [{ id: 'queue-1' }] });
    expect(rpc).not.toHaveBeenCalled();
    const listCall = calls.find((call) => call.table === 'experiments');
    expect(listCall === undefined ? [] : opArgs(listCall, 'eq')).toContainEqual(['account_id', 'UC-ana']);
  });

  it('fails loudly when the progress read errors or misses a running test', async () => {
    const failing = setup({ tests: { data: [testRow('run-1', 'running', 1)] }, progress: { data: null, error: { message: 'boom' } } });
    await expect(loadCurrentTests(failing.supabase, USER, PERSONA, undefined)).rejects.toThrow('experiment progress read failed: boom');
    const missing = setup({ tests: { data: [testRow('run-1', 'running', 1)] } });
    await expect(loadCurrentTests(missing.supabase, USER, PERSONA, undefined)).rejects.toThrow('no progress row for the running test run-1');
  });
});

describe('loadEndedTests', () => {
  it('links each ended test to the memory it wrote and the bible proposal it backs', async () => {
    const { supabase, calls } = setup({
      tests: { data: [testRow('done-1', 'finished', 5), testRow('stop-1', 'stopped', 4)] },
      memories: { data: [{ id: 'mem-1', source: 'experiment:done-1' }] },
      proposals: { data: [{ id: 'prop-1', experiment_id: 'done-1', status: 'applied', layer: 'style', applied_version: 3 }] },
    });
    const page = await loadEndedTests(supabase, USER, { personaId: PERSONA, accountId: undefined, cursor: undefined });
    expect(EndedTestsResponseSchema.parse({ success: true, ...page })).toBeTruthy();
    expect(page.nextCursor).toBeNull();
    expect(page.tests[0]).toMatchObject({ memoryId: 'mem-1', proposal: { id: 'prop-1', status: 'applied', layer: 'style', appliedVersion: 3 } });
    expect(page.tests[1]).toMatchObject({ memoryId: null, proposal: null });
    const memoryCall = calls.find((call) => call.table === 'persona_memories');
    expect(memoryCall === undefined ? [] : opArgs(memoryCall, 'in')).toEqual([['source', ['experiment:done-1', 'experiment:stop-1']]]);
  });

  it('pages newest first by queue position and hands back the cursor of the last test shown', async () => {
    const rows = Array.from({ length: EXPERIMENT_ENDED_PAGE_SIZE + 1 }, (_, index) => testRow(`done-${index}`, 'finished', 100 - index));
    const { supabase, calls } = setup({ tests: { data: rows } });
    const page = await loadEndedTests(supabase, USER, { personaId: PERSONA, accountId: undefined, cursor: '120' });
    expect(page.tests).toHaveLength(EXPERIMENT_ENDED_PAGE_SIZE);
    expect(page.nextCursor).toBe(String(100 - EXPERIMENT_ENDED_PAGE_SIZE + 1));
    const listCall = calls.find((call) => call.table === 'experiments');
    expect(listCall === undefined ? [] : opArgs(listCall, 'lt')).toEqual([['queue_position', 120]]);
    expect(listCall === undefined ? [] : opArgs(listCall, 'limit')).toEqual([[EXPERIMENT_ENDED_PAGE_SIZE + 1]]);
    expect(listCall === undefined ? [] : opArgs(listCall, 'order')).toEqual([['queue_position', { ascending: false }]]);
  });

  it('reads no links for an empty page', async () => {
    const { supabase, calls } = setup({ tests: { data: [] } });
    expect(await loadEndedTests(supabase, USER, { personaId: PERSONA, accountId: undefined, cursor: undefined })).toEqual({ tests: [], nextCursor: null });
    expect(calls.some((call) => call.table === 'persona_memories' || call.table === 'persona_bible_proposals')).toBe(false);
    expect(calls.every((call) => !hasOp(call, 'lt'))).toBe(true);
  });
});
