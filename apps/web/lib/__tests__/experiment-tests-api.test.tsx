import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, type InfiniteData } from '@tanstack/react-query';
import type { CurrentTests, EndedTestsPage } from '@/lib/contracts/experiment-tests-overview';
import { ExperimentTestSchema } from '@/lib/contracts/experiment-tests';
import { useDecideTestProposalMutation, useStopTestMutation } from '../experiment-tests-api';

const PERSONA_ID = '11111111-1111-4111-8111-111111111111';
const TEST = ExperimentTestSchema.parse({
  id: 'test-1',
  personaId: PERSONA_ID,
  provider: 'youtube',
  accountId: 'UC-ana',
  variable: 'title',
  metric: 'views_lift',
  hypothesis: 'Questions win',
  variantA: { name: 'Statement', description: 'A plain title' },
  variantB: { name: 'Question', description: 'A question title' },
  thumbnailTag: null,
  targetPerVariant: 10,
  status: 'queued',
  stoppedBy: null,
  queuePosition: 1,
  createdAt: '2026-12-01T00:00:00Z',
  startedAt: null,
  endedAt: null,
  result: null,
});
const CURRENT: CurrentTests = { success: true, running: [], queued: [TEST] };
const ENDED: InfiniteData<EndedTestsPage, string | null> = {
  pageParams: [null],
  pages: [{ success: true, nextCursor: null, tests: [{ test: { ...TEST, status: 'finished' }, memoryId: null, proposal: { id: 'prop-1', status: 'pending', layer: 'style', appliedVersion: null } }] }],
};

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
  client.setQueryData(['experiment-tests-current', PERSONA_ID], CURRENT);
  client.setQueryData(['experiment-tests-ended', PERSONA_ID], ENDED);
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, invalidate, wrapper };
}

function invalidatedKeys(invalidate: ReturnType<typeof setup>['invalidate']): unknown[] {
  return invalidate.mock.calls.map(([filters]) => filters?.queryKey);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useStopTestMutation', () => {
  it('drops a queued test from the cache before the answer and rolls back on failure', async () => {
    let release: (response: Response) => void = () => undefined;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { release = resolve; })));
    const { client, wrapper, invalidate } = setup();
    const { result } = renderHook(() => useStopTestMutation(PERSONA_ID), { wrapper });
    act(() => result.current.mutate('test-1'));
    await waitFor(() => expect(client.getQueryData<CurrentTests>(['experiment-tests-current', PERSONA_ID])?.queued).toEqual([]));
    act(() => release(Response.json({ success: false }, { status: 500 })));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(client.getQueryData<CurrentTests>(['experiment-tests-current', PERSONA_ID])?.queued).toEqual([TEST]);
    expect(invalidatedKeys(invalidate)).toEqual(expect.arrayContaining([['experiment-tests-current', PERSONA_ID], ['experiment-tests-ended', PERSONA_ID]]));
  });
});

describe('useDecideTestProposalMutation', () => {
  it('marks the proposal applied, refreshes the bible, its history and the proposal list on success', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      success: true,
      proposal: {
        id: 'prop-1', personaId: PERSONA_ID, experimentId: 'test-1', layer: 'style', status: 'applied', reason: 'won', decidedBy: 'owner',
        appliedVersion: 5, createdAt: '2026-12-11T00:00:00Z', decidedAt: '2026-12-12T00:00:00Z', fields: [],
        test: { id: 'test-1', hypothesis: 'Questions win', label: 'clear', winner: 'Question', pairs: 10, postsA: 10, postsB: 10, difference: 3 },
      },
    })));
    const { client, wrapper, invalidate } = setup();
    const { result } = renderHook(() => useDecideTestProposalMutation(PERSONA_ID), { wrapper });
    act(() => result.current.mutate({ id: 'prop-1', approve: true }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const proposal = client.getQueryData<InfiniteData<EndedTestsPage, string | null>>(['experiment-tests-ended', PERSONA_ID])?.pages[0]?.tests[0]?.proposal;
    expect(proposal).toEqual({ id: 'prop-1', status: 'applied', layer: 'style', appliedVersion: 5 });
    expect(invalidatedKeys(invalidate)).toEqual(expect.arrayContaining([
      ['persona-bible', PERSONA_ID],
      ['persona-bible-versions', PERSONA_ID],
      ['persona-bible-proposals', PERSONA_ID],
    ]));
  });

  it('restores the pending proposal when the rejection fails and leaves the bible alone', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ success: false }, { status: 500 })));
    const { client, wrapper, invalidate } = setup();
    const { result } = renderHook(() => useDecideTestProposalMutation(PERSONA_ID), { wrapper });
    act(() => result.current.mutate({ id: 'prop-1', approve: false }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(client.getQueryData<InfiniteData<EndedTestsPage, string | null>>(['experiment-tests-ended', PERSONA_ID])?.pages[0]?.tests[0]?.proposal?.status).toBe('pending');
    expect(invalidatedKeys(invalidate)).not.toContainEqual(['persona-bible', PERSONA_ID]);
  });
});
