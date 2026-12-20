import 'server-only';

import { z } from 'zod';
import type { OAuth2Client } from 'google-auth-library';
import { httpStatusOf } from '@/lib/account-break';
import { isInsufficientScopeError } from '@/lib/youtube-analytics';
import { GOOGLE_QUOTA_REASONS, googleApiErrorReasons } from '@/lib/youtube-captions';
import { REACH_REPORT_TYPE_ID, parseReachReport, type ReachReportRow } from '@/lib/thumbnail-ctr/reach-report';

const REPORTING_API = 'https://youtubereporting.googleapis.com/v1';
const REPORTING_HOST = 'youtubereporting.googleapis.com';
const REPORTING_JOB_NAME = 'post-engineer thumbnail reach';
const REPORTING_CALL_TIMEOUT_MS = 15_000;
const REPORT_DOWNLOAD_TIMEOUT_MS = 60_000;
const REPORTING_MAX_PAGES = 5;
const JOB_ID = /^[A-Za-z0-9_-]{1,200}$/;

const jobSchema = z.object({
  id: z.string().regex(JOB_ID),
  reportTypeId: z.string().min(1),
  createTime: z.iso.datetime({ offset: true }),
  systemManaged: z.boolean().optional(),
});

const jobListSchema = z.object({
  jobs: z.array(jobSchema).optional(),
  nextPageToken: z.string().min(1).optional(),
});

const reportSchema = z.object({
  id: z.string().min(1),
  jobId: z.string().regex(JOB_ID),
  startTime: z.iso.datetime({ offset: true }),
  endTime: z.iso.datetime({ offset: true }),
  createTime: z.iso.datetime({ offset: true }),
  downloadUrl: z.url({ protocol: /^https$/, hostname: /^youtubereporting\.googleapis\.com$/ }),
});

const reportListSchema = z.object({
  reports: z.array(reportSchema).optional(),
  nextPageToken: z.string().min(1).optional(),
});

export interface ReachJob {
  id: string;
  createTime: string;
}

export interface ReachReport {
  id: string;
  startTime: string;
  createTime: string;
  downloadUrl: string;
}

export type ReportingFailure = { kind: 'scope_missing' } | { kind: 'quota_exceeded' } | { kind: 'forbidden' };

export type ReportingResult<T> = { kind: 'ok'; value: T } | ReportingFailure;

function parseResponse<T>(schema: z.ZodType<T>, data: unknown, what: string): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new Error(`${what} returned an unexpected shape: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

export function classifyReportingError(error: unknown): ReportingFailure {
  const status = httpStatusOf(error);
  if (status === 403 && isInsufficientScopeError(error)) return { kind: 'scope_missing' };
  const reasons = googleApiErrorReasons(error);
  if ((status === 403 || status === 429) && reasons.some((reason) => GOOGLE_QUOTA_REASONS.has(reason))) return { kind: 'quota_exceeded' };
  if (status === 429) return { kind: 'quota_exceeded' };
  if (status === 403) return { kind: 'forbidden' };
  throw error;
}

async function call(client: OAuth2Client, url: string, method: 'GET' | 'POST', data?: Record<string, string>): Promise<unknown> {
  const response = await client.request({ url, method, data, timeout: REPORTING_CALL_TIMEOUT_MS, retry: false });
  return response.data;
}

async function listJobs(client: OAuth2Client): Promise<z.infer<typeof jobSchema>[]> {
  const jobs: z.infer<typeof jobSchema>[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < REPORTING_MAX_PAGES; page += 1) {
    const query = new URLSearchParams(pageToken === undefined ? {} : { pageToken });
    const body = parseResponse(jobListSchema, await call(client, `${REPORTING_API}/jobs?${query.toString()}`, 'GET'), 'jobs.list');
    jobs.push(...(body.jobs ?? []));
    if (body.nextPageToken === undefined) return jobs;
    pageToken = body.nextPageToken;
  }
  throw new Error(`jobs.list returned more than ${REPORTING_MAX_PAGES} pages`);
}

function reachJobOf(jobs: readonly z.infer<typeof jobSchema>[]): ReachJob | null {
  const job = jobs.find((entry) => entry.reportTypeId === REACH_REPORT_TYPE_ID && entry.systemManaged !== true);
  return job === undefined ? null : { id: job.id, createTime: job.createTime };
}

export async function ensureReachJob(client: OAuth2Client): Promise<ReportingResult<ReachJob>> {
  try {
    const existing = reachJobOf(await listJobs(client));
    if (existing !== null) return { kind: 'ok', value: existing };
    try {
      const created = parseResponse(
        jobSchema,
        await call(client, `${REPORTING_API}/jobs`, 'POST', { reportTypeId: REACH_REPORT_TYPE_ID, name: REPORTING_JOB_NAME }),
        'jobs.create',
      );
      if (created.reportTypeId !== REACH_REPORT_TYPE_ID) {
        throw new Error(`jobs.create returned a ${created.reportTypeId} job, not ${REACH_REPORT_TYPE_ID}`);
      }
      return { kind: 'ok', value: { id: created.id, createTime: created.createTime } };
    } catch (error) {
      if (httpStatusOf(error) !== 409) throw error;
      const raced = reachJobOf(await listJobs(client));
      if (raced === null) throw new Error('jobs.create answered 409 but jobs.list has no reach job');
      return { kind: 'ok', value: raced };
    }
  } catch (error) {
    return classifyReportingError(error);
  }
}

export async function listReachReports(
  client: OAuth2Client,
  jobId: string,
  createdAfter: string | null,
): Promise<ReportingResult<ReachReport[]>> {
  if (!JOB_ID.test(jobId)) throw new Error(`Invalid reporting job id: ${JSON.stringify(jobId)}`);
  try {
    const reports: ReachReport[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < REPORTING_MAX_PAGES; page += 1) {
      const query = new URLSearchParams();
      if (createdAfter !== null) query.set('createdAfter', createdAfter);
      if (pageToken !== undefined) query.set('pageToken', pageToken);
      const body = parseResponse(
        reportListSchema,
        await call(client, `${REPORTING_API}/jobs/${jobId}/reports?${query.toString()}`, 'GET'),
        'jobs.reports.list',
      );
      for (const report of body.reports ?? []) {
        if (report.jobId !== jobId) throw new Error(`jobs.reports.list returned report ${report.id} of job ${report.jobId}, not ${jobId}`);
        reports.push({ id: report.id, startTime: report.startTime, createTime: report.createTime, downloadUrl: report.downloadUrl });
      }
      if (body.nextPageToken === undefined) {
        return { kind: 'ok', value: reports.sort((left, right) => Date.parse(left.createTime) - Date.parse(right.createTime)) };
      }
      pageToken = body.nextPageToken;
    }
    throw new Error(`jobs.reports.list returned more than ${REPORTING_MAX_PAGES} pages`);
  } catch (error) {
    return classifyReportingError(error);
  }
}

export async function downloadReachReport(
  client: OAuth2Client,
  report: ReachReport,
  channelId: string,
): Promise<ReportingResult<ReachReportRow[]>> {
  const url = new URL(report.downloadUrl);
  if (url.protocol !== 'https:' || url.hostname !== REPORTING_HOST) {
    throw new Error(`Refusing to send the token to ${url.hostname}`);
  }
  let text: string;
  try {
    const response = await client.request({ url: url.toString(), method: 'GET', responseType: 'text', timeout: REPORT_DOWNLOAD_TIMEOUT_MS, retry: false });
    text = parseResponse(z.string(), response.data, 'report download');
  } catch (error) {
    return classifyReportingError(error);
  }
  return { kind: 'ok', value: parseReachReport(text, channelId) };
}
