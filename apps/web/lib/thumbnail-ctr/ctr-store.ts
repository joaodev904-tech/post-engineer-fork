import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { captionTarget } from '@/lib/post-captions/caption-target';
import { REACH_REPORT_TYPE_ID } from './reach-report';
import { REPORTING_OUTCOMES, type CtrDayRow, type PublishedVideo, type StoredReportingJob } from './ctr-ingest';
import type { CtrDay } from './ctr';

export const PUBLISHED_VIDEO_SCAN_CAP = 2000;
export const CTR_DAY_READ_CAP = 1000;
const POST_ID_CHUNK = 200;

const JobRowSchema = z.object({
  account_id: z.string().min(1),
  job_id: z.string().min(1).nullable(),
  job_created_at: z.string().min(1).nullable(),
  reports_created_after: z.string().min(1).nullable(),
  checked_at: z.string().min(1),
  last_outcome: z.enum(REPORTING_OUTCOMES),
});

const PublishedRowSchema = z.object({
  id: z.string().min(1),
  published_at: z.string().min(1),
  publish_outcomes: z.array(z.unknown()),
});

const CtrDayRowSchema = z.object({
  post_id: z.string().min(1),
  report_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  impressions: z.number().int().nonnegative(),
  ctr: z.number().min(0).max(1).nullable(),
});

const PublishedAtRowSchema = z.object({ id: z.string().min(1), published_at: z.string().min(1) });

function parseRows<T>(schema: z.ZodType<T>, result: { data: unknown; error: { message: string } | null }, what: string): T[] {
  if (result.error) throw new Error(`${what} failed: ${result.error.message}`);
  const parsed = z.array(schema).safeParse(result.data);
  if (!parsed.success) throw new Error(`${what} returned an unexpected shape: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

function chunks<T>(values: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < values.length; index += size) out.push(values.slice(index, index + size));
  return out;
}

export async function loadReportingJobs(supabase: SupabaseClient, userId: string): Promise<StoredReportingJob[]> {
  const result = await supabase
    .from('youtube_reporting_jobs')
    .select('account_id, job_id, job_created_at, reports_created_after, checked_at, last_outcome')
    .eq('user_id', userId);
  return parseRows(JobRowSchema, result, 'reporting job read').map((row) => ({
    accountId: row.account_id,
    jobId: row.job_id,
    jobCreatedAt: row.job_created_at,
    reportsCreatedAfter: row.reports_created_after,
    checkedAt: row.checked_at,
    lastOutcome: row.last_outcome,
  }));
}

export async function saveReportingJob(supabase: SupabaseClient, userId: string, job: StoredReportingJob): Promise<void> {
  const { error } = await supabase.from('youtube_reporting_jobs').upsert(
    {
      user_id: userId,
      account_id: job.accountId,
      report_type_id: REACH_REPORT_TYPE_ID,
      job_id: job.jobId,
      job_created_at: job.jobCreatedAt,
      reports_created_after: job.reportsCreatedAfter,
      checked_at: job.checkedAt,
      last_outcome: job.lastOutcome,
    },
    { onConflict: 'user_id,account_id' },
  );
  if (error) throw new Error(`reporting job save failed: ${error.message}`);
}

export function publishedVideosOf(rows: readonly z.infer<typeof PublishedRowSchema>[]): PublishedVideo[] {
  return rows.flatMap((row) => {
    const target = captionTarget(row.publish_outcomes);
    return target === null ? [] : [{ postId: row.id, videoId: target.externalId, publishedAt: row.published_at }];
  });
}

export async function listPublishedVideos(supabase: SupabaseClient, userId: string, since: Date): Promise<PublishedVideo[]> {
  const result = await supabase
    .from('scheduled_posts')
    .select('id, published_at, publish_outcomes')
    .eq('user_id', userId)
    .eq('status', 'published')
    .gte('published_at', since.toISOString())
    .order('published_at', { ascending: true })
    .limit(PUBLISHED_VIDEO_SCAN_CAP + 1);
  const rows = parseRows(PublishedRowSchema, result, 'published post read');
  if (rows.length > PUBLISHED_VIDEO_SCAN_CAP) {
    throw new Error(`more than ${PUBLISHED_VIDEO_SCAN_CAP} posts published since ${since.toISOString()}; reach reports were not mapped`);
  }
  return publishedVideosOf(rows);
}

export async function saveCtrDays(supabase: SupabaseClient, userId: string, rows: readonly CtrDayRow[]): Promise<void> {
  const { error } = await supabase.from('post_thumbnail_ctr_days').upsert(
    rows.map((row) => ({
      user_id: userId,
      post_id: row.postId,
      account_id: row.accountId,
      video_id: row.videoId,
      report_date: row.reportDate,
      impressions: row.impressions,
      ctr: row.ctr,
      report_created_at: row.reportCreatedAt,
    })),
    { onConflict: 'user_id,account_id,video_id,report_date' },
  );
  if (error) throw new Error(`thumbnail CTR save failed: ${error.message}`);
}

function toCtrDays(rows: readonly z.infer<typeof CtrDayRowSchema>[]): CtrDay[] {
  return rows.map((row) => ({ postId: row.post_id, reportDate: row.report_date, impressions: row.impressions, ctr: row.ctr }));
}

export async function loadCtrDays(supabase: SupabaseClient, userId: string, accountId: string | null, postIds: readonly string[]): Promise<CtrDay[]> {
  const days: CtrDay[] = [];
  for (const ids of chunks(postIds, POST_ID_CHUNK)) {
    let query = supabase
      .from('post_thumbnail_ctr_days')
      .select('post_id, report_date, impressions, ctr')
      .eq('user_id', userId)
      .in('post_id', ids);
    if (accountId !== null) query = query.eq('account_id', accountId);
    const result = await query.order('report_date', { ascending: true }).limit(CTR_DAY_READ_CAP + 1);
    const rows = parseRows(CtrDayRowSchema, result, 'thumbnail CTR read');
    if (rows.length > CTR_DAY_READ_CAP) throw new Error(`thumbnail CTR read returned more than ${CTR_DAY_READ_CAP} days`);
    days.push(...toCtrDays(rows));
  }
  return days;
}

export async function loadAccountCtrDays(supabase: SupabaseClient, userId: string, accountId: string, limit: number): Promise<CtrDay[]> {
  const result = await supabase
    .from('post_thumbnail_ctr_days')
    .select('post_id, report_date, impressions, ctr')
    .eq('user_id', userId)
    .eq('account_id', accountId)
    .order('report_date', { ascending: false })
    .order('post_id', { ascending: true })
    .limit(limit);
  return toCtrDays(parseRows(CtrDayRowSchema, result, 'account thumbnail CTR read'));
}

export async function loadPublishedAt(supabase: SupabaseClient, userId: string, postIds: readonly string[]): Promise<Map<string, string>> {
  const publishedAt = new Map<string, string>();
  for (const ids of chunks(postIds, POST_ID_CHUNK)) {
    const result = await supabase
      .from('scheduled_posts')
      .select('id, published_at')
      .eq('user_id', userId)
      .eq('status', 'published')
      .not('published_at', 'is', null)
      .in('id', ids);
    for (const row of parseRows(PublishedAtRowSchema, result, 'publish time read')) publishedAt.set(row.id, row.published_at);
  }
  return publishedAt;
}
