import { z } from 'zod';

import {
  EXPERIMENT_ACCOUNT_ID_MAX_CHARS,
  EXPERIMENT_ARMS,
} from './experiment-tests-limits.js';
import { ExperimentResultSchema, ExperimentTestSchema } from './experiment-tests.js';
import { PERSONA_BIBLE_LAYERS, PERSONA_BIBLE_PROPOSAL_STATUSES } from './persona-bible-limits.js';

const AccountFilterSchema = z.string().trim().min(1).max(EXPERIMENT_ACCOUNT_ID_MAX_CHARS).optional();

export const CurrentTestsQuerySchema = z.strictObject({
  personaId: z.string().uuid(),
  accountId: AccountFilterSchema,
});

export const EndedTestsQuerySchema = z.strictObject({
  personaId: z.string().uuid(),
  accountId: AccountFilterSchema,
  cursor: z.string().regex(/^[1-9]\d{0,14}$/, 'cursor must be the nextCursor of the previous page').optional(),
});

export type EndedTestsQuery = z.infer<typeof EndedTestsQuerySchema>;

const ArmCountsSchema = z.object({ a: z.number().int().nonnegative(), b: z.number().int().nonnegative() });

export const RunningTestSchema = z.object({
  test: ExperimentTestSchema,
  posts: ArmCountsSchema,
  nextArm: z.enum(EXPERIMENT_ARMS).nullable(),
  partial: ExperimentResultSchema,
});

export type RunningTest = z.infer<typeof RunningTestSchema>;

export const CurrentTestsResponseSchema = z.object({
  success: z.literal(true),
  running: z.array(RunningTestSchema),
  queued: z.array(ExperimentTestSchema),
});

export type CurrentTests = z.infer<typeof CurrentTestsResponseSchema>;

export const TestProposalLinkSchema = z.object({
  id: z.string(),
  status: z.enum(PERSONA_BIBLE_PROPOSAL_STATUSES),
  layer: z.enum(PERSONA_BIBLE_LAYERS),
  appliedVersion: z.number().int().positive().nullable(),
});

export type TestProposalLink = z.infer<typeof TestProposalLinkSchema>;

export const EndedTestSchema = z.object({
  test: ExperimentTestSchema,
  memoryId: z.string().nullable(),
  proposal: TestProposalLinkSchema.nullable(),
});

export type EndedTest = z.infer<typeof EndedTestSchema>;

export const EndedTestsResponseSchema = z.object({
  success: z.literal(true),
  tests: z.array(EndedTestSchema),
  nextCursor: z.string().nullable(),
});

export type EndedTestsPage = z.infer<typeof EndedTestsResponseSchema>;
