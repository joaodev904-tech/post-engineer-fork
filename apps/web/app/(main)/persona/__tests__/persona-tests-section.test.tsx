import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PersonaTestsSection } from '../persona-tests-section';

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: ReactNode }) => <a href={href} {...props}>{children}</a>,
}));
vi.mock('@/lib/i18n/provider', () => ({
  useI18n: () => ({
    t: (key: string, vars?: Record<string, string>) => (vars ? `${key}:${Object.values(vars).join('/')}` : key),
    locale: 'en',
  }),
}));

const PERSONA_ID = '11111111-1111-4111-8111-111111111111';
const RUN_ID = '33333333-3333-4333-8333-333333333331';
const QUEUE_ID = '33333333-3333-4333-8333-333333333332';
const DONE_ID = '33333333-3333-4333-8333-333333333333';
const STOP_ID = '33333333-3333-4333-8333-333333333334';
const OLD_ID = '33333333-3333-4333-8333-333333333335';
const PROPOSAL_ID = '44444444-4444-4444-8444-444444444444';

function arm(posts: number, median: number | null) {
  return { posts, median, lift: null, pValue: null, label: 'insufficient', direction: null };
}

function testOf(id: string, status: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    personaId: PERSONA_ID,
    provider: 'youtube',
    accountId: 'UC-ana',
    variable: 'title',
    metric: 'views_lift',
    hypothesis: `Idea ${id.slice(-1)}`,
    variantA: { name: 'Statement', description: 'A plain statement title' },
    variantB: { name: 'Question', description: 'A question title' },
    thumbnailTag: null,
    targetPerVariant: 10,
    status,
    stoppedBy: null,
    queuePosition: 1,
    createdAt: '2026-12-01T00:00:00Z',
    startedAt: status === 'queued' ? null : '2026-12-01T00:00:00Z',
    endedAt: status === 'finished' || status === 'stopped' ? '2026-12-10T00:00:00Z' : null,
    result: null,
    ...extra,
  };
}

const PARTIAL = { metric: 'views_lift', window: '7d', pairs: 2, label: 'insufficient', leader: 'b', pValue: 0.5, difference: 120, arms: { a: arm(3, 100), b: arm(2, 220) } };
const FINAL = { ...PARTIAL, pairs: 10, label: 'clear', pValue: 0.01, arms: { a: arm(10, 100), b: arm(10, 220) } };
const CURRENT = {
  success: true,
  running: [{ test: testOf(RUN_ID, 'running'), posts: { a: 6, b: 5 }, nextArm: 'b', partial: PARTIAL }],
  queued: [testOf(QUEUE_ID, 'queued')],
};
const PENDING = { id: PROPOSAL_ID, status: 'pending', layer: 'style', appliedVersion: null };
const ENDED = {
  success: true,
  tests: [
    { test: testOf(DONE_ID, 'finished', { result: FINAL }), memoryId: 'mem-1', proposal: PENDING },
    { test: testOf(STOP_ID, 'stopped', { stoppedBy: 'agent', startedAt: null }), memoryId: null, proposal: null },
  ],
  nextCursor: '7',
};
const OLDER = { success: true, tests: [{ test: testOf(OLD_ID, 'finished', { result: FINAL }), memoryId: null, proposal: null }], nextCursor: null };
const APPLIED_PROPOSAL = {
  id: PROPOSAL_ID,
  personaId: PERSONA_ID,
  experimentId: DONE_ID,
  layer: 'style',
  status: 'applied',
  reason: 'A/B test won',
  decidedBy: 'owner',
  appliedVersion: 4,
  createdAt: '2026-12-11T00:00:00Z',
  decidedAt: '2026-12-12T00:00:00Z',
  fields: [{ field: 'catchphrases', layer: 'style', before: null, after: ['bora'] }],
  test: { id: DONE_ID, hypothesis: 'Idea 3', label: 'clear', winner: 'Question', pairs: 10, postsA: 10, postsB: 10, difference: 120 },
};

interface Handlers {
  current?: () => Response;
  ended?: (url: string) => Response;
  post?: (url: string) => Response | Promise<Response>;
}

let posted: string[] = [];
let gets: string[] = [];

function stubFetch(handlers: Handlers = {}): void {
  posted = [];
  gets = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posted.push(url);
        return (await handlers.post?.(url)) ?? Response.json({ success: false }, { status: 500 });
      }
      gets.push(url);
      if (url.startsWith('/api/experiments/tests/current')) return handlers.current?.() ?? Response.json(CURRENT);
      if (url.startsWith('/api/experiments/tests/ended')) return handlers.ended?.(url) ?? Response.json(url.includes('cursor=7') ? OLDER : ENDED);
      return Response.json({ success: false }, { status: 500 });
    }),
  );
}

function renderSection(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  render(<PersonaTestsSection personaId={PERSONA_ID} />, { wrapper });
}

function deferred(): { promise: Promise<Response>; release: (response: Response) => void } {
  let release: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('PersonaTestsSection', () => {
  it('shows the running test with posts per arm, the next arm and an early partial result', async () => {
    stubFetch();
    renderSection();
    const card = await screen.findByTestId(`persona-test-running-${RUN_ID}`);
    expect(within(card).getByText('Idea 1')).toBeInTheDocument();
    expect(within(card).getByText('A plain statement title')).toBeInTheDocument();
    expect(within(card).getByText('A question title')).toBeInTheDocument();
    expect(within(card).getByTestId(`persona-test-posts-a-${RUN_ID}`)).toHaveTextContent('personaTests.armPosts:6/10');
    expect(within(card).getByTestId(`persona-test-posts-b-${RUN_ID}`)).toHaveTextContent('personaTests.armPosts:5/10');
    expect(within(card).getByTestId(`persona-test-next-${RUN_ID}`)).toHaveTextContent('personaTests.nextArm:B');
    const partial = within(card).getByTestId(`persona-test-partial-${RUN_ID}`);
    expect(partial).toHaveTextContent('personaTests.partialLeader:Question/2');
    expect(partial).toHaveTextContent('personaTests.difference:120/personaTests.unitViews');
    expect(partial).toHaveTextContent('personaTests.partialEarly');
    expect(gets).toContain(`/api/experiments/tests/current?personaId=${PERSONA_ID}`);
  });

  it('says when both arms are full and only the measurement is missing', async () => {
    stubFetch({ current: () => Response.json({ ...CURRENT, running: [{ ...CURRENT.running[0], posts: { a: 10, b: 10 }, nextArm: null, partial: { ...PARTIAL, pairs: 0, leader: null, difference: null } }] }) });
    renderSection();
    expect(await screen.findByTestId(`persona-test-next-${RUN_ID}`)).toHaveTextContent('personaTests.nextArmNone');
    expect(screen.getByTestId(`persona-test-partial-${RUN_ID}`)).toHaveTextContent('personaTests.partialNone');
  });

  it('shows the queue in order and each ended test with its result, memory and bible change', async () => {
    stubFetch();
    renderSection();
    expect(await screen.findByTestId(`persona-test-queued-${QUEUE_ID}`)).toHaveTextContent('personaTests.queuePosition:1');
    const done = await screen.findByTestId(`persona-test-ended-${DONE_ID}`);
    expect(within(done).getByText('personaTests.statusFinished')).toBeInTheDocument();
    expect(within(done).getByText('personaTests.labelClear')).toBeInTheDocument();
    expect(within(done).getByText('personaTests.winner:Question')).toBeInTheDocument();
    expect(within(done).getByText('personaTests.difference:120/personaTests.unitViews')).toBeInTheDocument();
    expect(within(done).getByTestId('persona-test-memory-mem-1')).toHaveAttribute('href', `/personas/${PERSONA_ID}/identidade#persona-memory-mem-1`);
    expect(within(done).getByText('personaTests.biblePending:personaTests.layerStyle')).toBeInTheDocument();
    const stopped = screen.getByTestId(`persona-test-ended-${STOP_ID}`);
    expect(within(stopped).getByText('personaTests.statusStoppedAgent')).toBeInTheDocument();
    expect(within(stopped).getByText('personaTests.stoppedNoResult')).toBeInTheDocument();
    expect(within(stopped).getByText('personaTests.memoryMissing')).toBeInTheDocument();
    expect(within(stopped).getByText('personaTests.bibleUnchanged')).toBeInTheDocument();
  });

  it('loads the next page of ended tests with the cursor and hides the button on the last page', async () => {
    stubFetch();
    renderSection();
    fireEvent.click(await screen.findByTestId('persona-tests-load-more'));
    expect(await screen.findByTestId(`persona-test-ended-${OLD_ID}`)).toBeInTheDocument();
    expect(gets).toContain(`/api/experiments/tests/ended?personaId=${PERSONA_ID}&cursor=7`);
    expect(screen.queryByTestId('persona-tests-load-more')).not.toBeInTheDocument();
  });

  it('shows the empty states', async () => {
    stubFetch({
      current: () => Response.json({ success: true, running: [], queued: [] }),
      ended: () => Response.json({ success: true, tests: [], nextCursor: null }),
    });
    renderSection();
    expect(await screen.findByTestId('persona-tests-running-empty')).toBeInTheDocument();
    expect(screen.getByTestId('persona-tests-queued-empty')).toBeInTheDocument();
    expect(await screen.findByTestId('persona-tests-ended-empty')).toBeInTheDocument();
  });

  it('reports a failed load and retries it', async () => {
    let fail = true;
    stubFetch({ current: () => (fail ? Response.json({ success: false }, { status: 500 }) : Response.json(CURRENT)) });
    renderSection();
    const running = await screen.findByTestId('persona-tests-running');
    expect(await within(running).findByText('personaTests.loadError')).toBeInTheDocument();
    fail = false;
    fireEvent.click(within(running).getByText('personaTests.retry'));
    expect(await screen.findByTestId(`persona-test-running-${RUN_ID}`)).toBeInTheDocument();
  });

  it('stops a running test after the confirm, removes it at once and keeps the stop disabled while it runs', async () => {
    const stop = deferred();
    stubFetch({ post: () => stop.promise });
    renderSection();
    fireEvent.click(await screen.findByTestId(`persona-test-stop-${RUN_ID}`));
    expect(screen.getByTestId('confirm-dialog')).toHaveTextContent('personaTests.stopConfirm');
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));
    await waitFor(() => expect(screen.queryByTestId(`persona-test-running-${RUN_ID}`)).not.toBeInTheDocument());
    expect(posted).toEqual([`/api/experiments/tests/${RUN_ID}/stop`]);
    stop.release(Response.json({ success: true, test: testOf(RUN_ID, 'stopped', { stoppedBy: 'owner' }) }));
    await waitFor(() => expect(gets.filter((url) => url.includes('/current')).length).toBeGreaterThan(1));
  });

  it('puts the test back and says so when the stop fails', async () => {
    const stop = deferred();
    stubFetch({ post: () => stop.promise });
    renderSection();
    fireEvent.click(await screen.findByTestId(`persona-test-stop-${RUN_ID}`));
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));
    await waitFor(() => expect(screen.queryByTestId(`persona-test-running-${RUN_ID}`)).not.toBeInTheDocument());
    stop.release(Response.json({ success: false }, { status: 409 }));
    expect(await screen.findByText('personaTests.stopError')).toBeInTheDocument();
    expect(await screen.findByTestId(`persona-test-running-${RUN_ID}`)).toBeInTheDocument();
  });

  it('cancels the stop without a request', async () => {
    stubFetch();
    renderSection();
    fireEvent.click(await screen.findByTestId(`persona-test-stop-${RUN_ID}`));
    fireEvent.click(screen.getByTestId('confirm-dialog-cancel'));
    expect(screen.queryByTestId('confirm-dialog')).not.toBeInTheDocument();
    expect(posted).toEqual([]);
  });

  it('applies the pending proposal at once after the confirm, then shows the new version', async () => {
    const decision = deferred();
    const applied = { ...ENDED, tests: [{ ...ENDED.tests[0], proposal: { ...PENDING, status: 'applied', appliedVersion: 4 } }, ENDED.tests[1]] };
    stubFetch({ post: () => decision.promise, ended: () => Response.json(posted.length > 0 ? applied : ENDED) });
    renderSection();
    fireEvent.click(await screen.findByTestId(`persona-test-apply-${PROPOSAL_ID}`));
    expect(screen.getByTestId('confirm-dialog')).toHaveTextContent('personaTests.applyConfirm');
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));
    expect(await screen.findByTestId(`persona-test-bible-applied-${PROPOSAL_ID}`)).toHaveTextContent('personaTests.bibleApplied');
    expect(posted).toEqual([`/api/persona/bible/proposals/${PROPOSAL_ID}/approve`]);
    decision.release(Response.json({ success: true, proposal: APPLIED_PROPOSAL }));
    expect(await screen.findByText('personaTests.bibleAppliedVersion:4')).toBeInTheDocument();
  });

  it('puts the proposal back as pending when discarding fails', async () => {
    stubFetch({ post: () => Response.json({ success: false }, { status: 500 }) });
    renderSection();
    fireEvent.click(await screen.findByTestId(`persona-test-discard-${PROPOSAL_ID}`));
    expect(screen.getByTestId('confirm-dialog')).toHaveTextContent('personaTests.discardConfirm');
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));
    expect(await screen.findByText('personaTests.decisionError')).toBeInTheDocument();
    expect(await screen.findByTestId(`persona-test-bible-pending-${PROPOSAL_ID}`)).toBeInTheDocument();
    expect(posted).toEqual([`/api/persona/bible/proposals/${PROPOSAL_ID}/reject`]);
  });

  it('keeps the stop disabled while another stop runs', async () => {
    const stop = deferred();
    stubFetch({
      current: () => Response.json({ ...CURRENT, running: [...CURRENT.running, { ...CURRENT.running[0], test: testOf(QUEUE_ID, 'running') }], queued: [] }),
      post: () => stop.promise,
    });
    renderSection();
    fireEvent.click(await screen.findByTestId(`persona-test-stop-${RUN_ID}`));
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));
    await waitFor(() => expect(screen.getByTestId(`persona-test-stop-${QUEUE_ID}`)).toBeDisabled());
    stop.release(Response.json({ success: true, test: testOf(RUN_ID, 'stopped', { stoppedBy: 'owner' }) }));
  });
});
