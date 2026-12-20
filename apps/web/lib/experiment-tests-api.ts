import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { z } from 'zod';
import { stopExperimentTest } from './contracts/experiment-tests';
import {
  CurrentTestsResponseSchema,
  EndedTestsResponseSchema,
  type CurrentTests,
  type EndedTestsPage,
  type TestProposalLink,
} from './contracts/experiment-tests-overview';
import { HttpStatusError } from './errors';
import { PERSONA_BIBLE_WRITE_KEY } from './persona-bible-api';
import {
  PERSONA_BIBLE_PROPOSALS_QUERY_KEY,
  postProposalDecision,
  refreshAppliedBible,
  type OwnerDecision,
} from './persona-bible-proposals-api';

const CURRENT_TESTS_QUERY_KEY = 'experiment-tests-current';
const ENDED_TESTS_QUERY_KEY = 'experiment-tests-ended';
const FIRST_PAGE: string | null = null;

async function readJson<T>(response: Response, schema: z.ZodType<T>, what: string): Promise<T> {
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new HttpStatusError(`${what} failed with status ${response.status}`, response.status);
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new Error(`${what} returned an unexpected payload.`);
  return parsed.data;
}

async function fetchCurrentTests(personaId: string): Promise<CurrentTests> {
  const response = await fetch(`/api/experiments/tests/current?${new URLSearchParams({ personaId }).toString()}`);
  return readJson(response, CurrentTestsResponseSchema, 'Running tests request');
}

async function fetchEndedTests(personaId: string, cursor: string | null): Promise<EndedTestsPage> {
  const params = new URLSearchParams({ personaId });
  if (cursor !== null) params.set('cursor', cursor);
  const response = await fetch(`/api/experiments/tests/ended?${params.toString()}`);
  return readJson(response, EndedTestsResponseSchema, 'Ended tests request');
}

async function postStop(testId: string): Promise<void> {
  const response = await fetch(`/api/experiments/tests/${encodeURIComponent(testId)}/stop`, { method: 'POST' });
  await readJson(response, stopExperimentTest.response, 'Test stop');
}

export function useCurrentTestsQuery(personaId: string) {
  return useQuery({
    queryKey: [CURRENT_TESTS_QUERY_KEY, personaId],
    queryFn: () => fetchCurrentTests(personaId),
    staleTime: 30_000,
  });
}

export function useEndedTestsQuery(personaId: string) {
  return useInfiniteQuery({
    queryKey: [ENDED_TESTS_QUERY_KEY, personaId],
    queryFn: ({ pageParam }) => fetchEndedTests(personaId, pageParam),
    initialPageParam: FIRST_PAGE,
    getNextPageParam: (page: EndedTestsPage) => page.nextCursor,
    staleTime: 30_000,
  });
}

export function useStopTestMutation(personaId: string) {
  const queryClient = useQueryClient();
  const key = [CURRENT_TESTS_QUERY_KEY, personaId];
  return useMutation<void, Error, string, { snapshot: CurrentTests | undefined }>({
    mutationKey: [CURRENT_TESTS_QUERY_KEY, personaId, 'stop'],
    mutationFn: postStop,
    onMutate: async (testId) => {
      await queryClient.cancelQueries({ queryKey: key });
      const snapshot = queryClient.getQueryData<CurrentTests>(key);
      if (snapshot !== undefined) {
        queryClient.setQueryData<CurrentTests>(key, {
          ...snapshot,
          running: snapshot.running.filter((running) => running.test.id !== testId),
          queued: snapshot.queued.filter((test) => test.id !== testId),
        });
      }
      return { snapshot };
    },
    onError: (_error, _testId, context) => {
      if (context?.snapshot !== undefined) queryClient.setQueryData(key, context.snapshot);
    },
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: key }),
        queryClient.invalidateQueries({ queryKey: [ENDED_TESTS_QUERY_KEY, personaId] }),
      ]);
    },
  });
}

type EndedPages = InfiniteData<EndedTestsPage, string | null>;

function withProposal(pages: EndedPages, proposalId: string, next: (link: TestProposalLink) => TestProposalLink): EndedPages {
  return {
    ...pages,
    pages: pages.pages.map((page) => ({
      ...page,
      tests: page.tests.map((ended) => (ended.proposal?.id === proposalId ? { ...ended, proposal: next(ended.proposal) } : ended)),
    })),
  };
}

export function useDecideTestProposalMutation(personaId: string) {
  const queryClient = useQueryClient();
  const key = [ENDED_TESTS_QUERY_KEY, personaId];
  return useMutation<Awaited<ReturnType<typeof postProposalDecision>>, Error, OwnerDecision, { snapshot: EndedPages | undefined }>({
    mutationKey: [PERSONA_BIBLE_WRITE_KEY, personaId, 'proposal'],
    mutationFn: postProposalDecision,
    onMutate: async (decision) => {
      await queryClient.cancelQueries({ queryKey: key });
      const snapshot = queryClient.getQueryData<EndedPages>(key);
      if (snapshot !== undefined) {
        queryClient.setQueryData<EndedPages>(
          key,
          withProposal(snapshot, decision.id, (link) => ({ ...link, status: decision.approve ? 'applied' : 'rejected' })),
        );
      }
      return { snapshot };
    },
    onError: (_error, _decision, context) => {
      if (context?.snapshot !== undefined) queryClient.setQueryData(key, context.snapshot);
    },
    onSuccess: (proposal, decision) => {
      const pages = queryClient.getQueryData<EndedPages>(key);
      if (pages !== undefined) {
        queryClient.setQueryData<EndedPages>(
          key,
          withProposal(pages, proposal.id, (link) => ({ ...link, status: proposal.status, appliedVersion: proposal.appliedVersion })),
        );
      }
      if (decision.approve) refreshAppliedBible(queryClient, personaId);
    },
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: key }),
        queryClient.invalidateQueries({ queryKey: [PERSONA_BIBLE_PROPOSALS_QUERY_KEY, personaId] }),
      ]);
    },
  });
}
