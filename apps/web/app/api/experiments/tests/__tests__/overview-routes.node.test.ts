import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/service', () => ({ createSupabaseServiceClient: vi.fn(() => ({})) }));
vi.mock('@/lib/request-auth', () => ({ requireSupabaseSession: vi.fn() }));
vi.mock('@/lib/rate-limit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/rate-limit')>();
  return { ...actual, applyRateLimit: vi.fn(async () => null) };
});
vi.mock('@/lib/posthog-server', () => ({
  getPostHogServer: vi.fn(() => ({ capture: vi.fn(), captureAs: vi.fn(), captureException: vi.fn(), captureExceptionAs: vi.fn() })),
}));
vi.mock('@/lib/experiments/ab-tests-overview', () => ({ loadCurrentTests: vi.fn(), loadEndedTests: vi.fn() }));

import { NextResponse } from 'next/server';
import { GET as CURRENT } from '../current/route';
import { GET as ENDED } from '../ended/route';
import { requireSupabaseSession } from '@/lib/request-auth';
import { applyRateLimit, CALLER_RATE_LIMITS } from '@/lib/rate-limit';
import { loadCurrentTests, loadEndedTests } from '@/lib/experiments/ab-tests-overview';
import { CurrentTestsResponseSchema, EndedTestsResponseSchema } from '@/lib/contracts/experiment-tests-overview';
import { ExperimentResultSchema, ExperimentTestSchema } from '@/lib/contracts/experiment-tests';

const USER_ID = 'user-1';
const PERSONA_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_PERSONA_ID = '22222222-2222-4222-8222-222222222222';
const TEST = ExperimentTestSchema.parse({
  id: '33333333-3333-4333-8333-333333333333',
  personaId: PERSONA_ID,
  provider: 'youtube',
  accountId: 'UC-ana',
  variable: 'title',
  metric: 'views_lift',
  hypothesis: 'Questions beat statements',
  variantA: { name: 'Statement', description: 'A plain statement title' },
  variantB: { name: 'Question', description: 'A question title' },
  thumbnailTag: null,
  targetPerVariant: 10,
  status: 'running',
  stoppedBy: null,
  queuePosition: 3,
  createdAt: '2026-12-01T00:00:00Z',
  startedAt: '2026-12-01T00:00:00Z',
  endedAt: null,
  result: null,
});
const PARTIAL = ExperimentResultSchema.parse({
  metric: 'views_lift',
  window: '7d',
  pairs: 1,
  label: 'insufficient',
  leader: 'b',
  pValue: 1,
  difference: 200,
  arms: {
    a: { posts: 2, median: 100, lift: null, pValue: null, label: 'insufficient', direction: null },
    b: { posts: 1, median: 300, lift: null, pValue: null, label: 'insufficient', direction: null },
  },
});

function authAs(auth: { isApiKey?: boolean; personaIds?: string[] | null } = {}): void {
  vi.mocked(requireSupabaseSession).mockResolvedValue({ auth: { userId: USER_ID, accessToken: 't', ...auth }, error: null });
}

function current(query: string): Promise<Response> {
  return CURRENT(new Request(`http://localhost/api/experiments/tests/current?${query}`));
}

function ended(query: string): Promise<Response> {
  return ENDED(new Request(`http://localhost/api/experiments/tests/ended?${query}`));
}

beforeEach(() => {
  vi.clearAllMocks();
  authAs();
});

describe('GET /api/experiments/tests/current', () => {
  it('answers the running tests with their progress and the queue', async () => {
    vi.mocked(loadCurrentTests).mockResolvedValue({ running: [{ test: TEST, posts: { a: 2, b: 1 }, nextArm: 'b', partial: PARTIAL }], queued: [] });
    const response = await current(`personaId=${PERSONA_ID}&accountId=UC-ana`);
    expect(response.status).toBe(200);
    expect(CurrentTestsResponseSchema.parse(await response.json()).running[0]).toMatchObject({ nextArm: 'b', posts: { a: 2, b: 1 } });
    expect(loadCurrentTests).toHaveBeenCalledWith(expect.anything(), USER_ID, PERSONA_ID, 'UC-ana');
    expect(applyRateLimit).toHaveBeenCalledWith(expect.any(Request), CALLER_RATE_LIMITS.experimentTests.browser, USER_ID);
  });

  it('refuses a missing persona and an unknown query parameter before reading', async () => {
    expect((await current('')).status).toBe(400);
    expect((await current(`personaId=${PERSONA_ID}&status=running`)).status).toBe(400);
    expect((await current('personaId=nope')).status).toBe(400);
    expect(loadCurrentTests).not.toHaveBeenCalled();
  });

  it('keeps an API key to its persona scope, an empty scope included, and rate limits it as a key', async () => {
    authAs({ isApiKey: true, personaIds: [OTHER_PERSONA_ID] });
    expect((await current(`personaId=${PERSONA_ID}`)).status).toBe(403);
    authAs({ isApiKey: true, personaIds: [] });
    expect((await current(`personaId=${PERSONA_ID}`)).status).toBe(403);
    expect(loadCurrentTests).not.toHaveBeenCalled();
    expect(applyRateLimit).toHaveBeenCalledWith(expect.any(Request), CALLER_RATE_LIMITS.experimentTests.machine, USER_ID);
  });

  it('stops at the rate limit and at a missing session', async () => {
    vi.mocked(applyRateLimit).mockResolvedValueOnce(NextResponse.json({ error: 'slow down' }, { status: 429 }));
    expect((await current(`personaId=${PERSONA_ID}`)).status).toBe(429);
    vi.mocked(requireSupabaseSession).mockResolvedValueOnce({ auth: null, error: NextResponse.json({ error: 'auth' }, { status: 401 }) });
    expect((await current(`personaId=${PERSONA_ID}`)).status).toBe(401);
    expect(loadCurrentTests).not.toHaveBeenCalled();
  });

  it('answers 500 when the read fails', async () => {
    vi.mocked(loadCurrentTests).mockRejectedValue(new Error('down'));
    expect((await current(`personaId=${PERSONA_ID}`)).status).toBe(500);
  });
});

describe('GET /api/experiments/tests/ended', () => {
  it('answers one page of ended tests with the cursor of the next', async () => {
    const endedTest = ExperimentTestSchema.parse({ ...TEST, status: 'stopped', stoppedBy: 'owner', endedAt: '2026-12-10T00:00:00Z' });
    vi.mocked(loadEndedTests).mockResolvedValue({ tests: [{ test: endedTest, memoryId: null, proposal: null }], nextCursor: '3' });
    const response = await ended(`personaId=${PERSONA_ID}&cursor=9`);
    expect(response.status).toBe(200);
    expect(EndedTestsResponseSchema.parse(await response.json())).toMatchObject({ nextCursor: '3', tests: [{ memoryId: null }] });
    expect(loadEndedTests).toHaveBeenCalledWith(expect.anything(), USER_ID, { personaId: PERSONA_ID, cursor: '9' });
  });

  it.each(['cursor=0', 'cursor=abc', 'cursor=-1', 'cursor=1.5'])('refuses the cursor %s', async (cursor) => {
    const response = await ended(`personaId=${PERSONA_ID}&${cursor}`);
    expect(response.status).toBe(400);
    expect(loadEndedTests).not.toHaveBeenCalled();
  });

  it('keeps an API key to its persona scope', async () => {
    authAs({ isApiKey: true, personaIds: [OTHER_PERSONA_ID] });
    expect((await ended(`personaId=${PERSONA_ID}`)).status).toBe(403);
    expect(loadEndedTests).not.toHaveBeenCalled();
  });

  it('answers 500 when the read fails', async () => {
    vi.mocked(loadEndedTests).mockRejectedValue(new Error('down'));
    expect((await ended(`personaId=${PERSONA_ID}`)).status).toBe(500);
  });
});
