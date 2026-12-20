import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { EXPERIMENT_ARMS, EXPERIMENT_ENDED_PAGE_SIZE, EXPERIMENT_LIST_LIMIT, type ExperimentTest } from '@/lib/contracts/experiment-tests';
import {
  type CurrentTests,
  type EndedTest,
  type EndedTestsPage,
  type RunningTest,
  type TestProposalLink,
} from '@/lib/contracts/experiment-tests-overview';
import { PERSONA_BIBLE_LAYERS, PERSONA_BIBLE_PROPOSAL_STATUSES } from '@/lib/contracts/persona-bible';
import { evaluatePartialTest } from './ab-evaluate';
import { testMemorySource } from './ab-memory';
import { measureTest } from './ab-run';
import { listTestsWhere } from './ab-tests-store';

const ProgressRowSchema = z.object({
  experiment_id: z.string().min(1),
  a_count: z.number().int().nonnegative(),
  b_count: z.number().int().nonnegative(),
  next_arm: z.enum(EXPERIMENT_ARMS).nullable(),
});

type ProgressRow = z.infer<typeof ProgressRowSchema>;

const MemoryRowSchema = z.object({ id: z.string().min(1), source: z.string().min(1) });

const ProposalRowSchema = z.object({
  id: z.string().min(1),
  experiment_id: z.string().min(1),
  status: z.enum(PERSONA_BIBLE_PROPOSAL_STATUSES),
  layer: z.enum(PERSONA_BIBLE_LAYERS),
  applied_version: z.number().int().positive().nullable(),
});

function parseRows<T>(schema: z.ZodType<T>, result: { data: unknown; error: { message: string } | null }, what: string): T[] {
  if (result.error) throw new Error(`${what} failed: ${result.error.message}`);
  const rows = z.array(schema).safeParse(result.data);
  if (!rows.success) throw new Error(`${what} returned an unexpected shape: ${z.prettifyError(rows.error)}`);
  return rows.data;
}

async function progressByTest(supabase: SupabaseClient, userId: string, tests: readonly ExperimentTest[]): Promise<Map<string, ProgressRow>> {
  if (tests.length === 0) return new Map();
  const result = await supabase.rpc('experiment_progress', { p_user_id: userId, p_experiment_ids: tests.map((test) => test.id) });
  const rows = parseRows(ProgressRowSchema, result, 'experiment progress read');
  return new Map(rows.map((row) => [row.experiment_id, row]));
}

async function runningView(supabase: SupabaseClient, userId: string, test: ExperimentTest, progress: ProgressRow | undefined): Promise<RunningTest> {
  if (progress === undefined) throw new Error(`no progress row for the running test ${test.id}`);
  const measured = await measureTest(supabase, userId, test);
  return {
    test,
    posts: { a: progress.a_count, b: progress.b_count },
    nextArm: progress.next_arm,
    partial: evaluatePartialTest(test, measured.posts, measured.baseline),
  };
}

export async function loadCurrentTests(
  supabase: SupabaseClient,
  userId: string,
  personaId: string,
  accountId: string | undefined,
): Promise<Omit<CurrentTests, 'success'>> {
  const tests = await listTestsWhere(supabase, userId, {
    personaId,
    statuses: ['running', 'awaiting_owner', 'queued'],
    accountId,
    order: 'oldest',
    beforePosition: undefined,
    limit: EXPERIMENT_LIST_LIMIT,
  });
  const running = tests.filter((test) => test.status === 'running');
  const progress = await progressByTest(supabase, userId, running);
  return {
    running: await Promise.all(running.map((test) => runningView(supabase, userId, test, progress.get(test.id)))),
    queued: tests.filter((test) => test.status !== 'running'),
  };
}

async function memoryIdsByTest(supabase: SupabaseClient, userId: string, personaId: string, tests: readonly ExperimentTest[]): Promise<Map<string, string>> {
  const sources = new Map(tests.map((test) => [testMemorySource(test.id), test.id]));
  const result = await supabase
    .from('persona_memories')
    .select('id, source')
    .eq('user_id', userId)
    .eq('persona_id', personaId)
    .in('source', [...sources.keys()]);
  const byTest = new Map<string, string>();
  for (const row of parseRows(MemoryRowSchema, result, 'test memory read')) {
    const testId = sources.get(row.source);
    if (testId !== undefined && !byTest.has(testId)) byTest.set(testId, row.id);
  }
  return byTest;
}

async function proposalsByTest(supabase: SupabaseClient, userId: string, tests: readonly ExperimentTest[]): Promise<Map<string, TestProposalLink>> {
  const result = await supabase
    .from('persona_bible_proposals')
    .select('id, experiment_id, status, layer, applied_version')
    .eq('user_id', userId)
    .in('experiment_id', tests.map((test) => test.id));
  const rows = parseRows(ProposalRowSchema, result, 'test proposal read');
  return new Map(
    rows.map((row) => [
      row.experiment_id,
      { id: row.id, status: row.status, layer: row.layer, appliedVersion: row.applied_version },
    ]),
  );
}

export async function loadEndedTests(
  supabase: SupabaseClient,
  userId: string,
  query: { personaId: string; accountId: string | undefined; cursor: string | undefined },
): Promise<Omit<EndedTestsPage, 'success'>> {
  const fetched = await listTestsWhere(supabase, userId, {
    personaId: query.personaId,
    statuses: ['finished', 'stopped'],
    accountId: query.accountId,
    order: 'newest',
    beforePosition: query.cursor === undefined ? undefined : Number(query.cursor),
    limit: EXPERIMENT_ENDED_PAGE_SIZE + 1,
  });
  const page = fetched.slice(0, EXPERIMENT_ENDED_PAGE_SIZE);
  const last = page.at(-1);
  const nextCursor = fetched.length > EXPERIMENT_ENDED_PAGE_SIZE && last !== undefined ? String(last.queuePosition) : null;
  if (page.length === 0) return { tests: [], nextCursor };
  const [memories, proposals] = await Promise.all([
    memoryIdsByTest(supabase, userId, query.personaId, page),
    proposalsByTest(supabase, userId, page),
  ]);
  const tests: EndedTest[] = page.map((test) => ({
    test,
    memoryId: memories.get(test.id) ?? null,
    proposal: proposals.get(test.id) ?? null,
  }));
  return { tests, nextCursor };
}
