import type { ReachJob, ReachReport, ReportingFailure, ReportingResult } from '@/lib/youtube-reporting';
import type { ReachReportRow } from './reach-report';
import { ctrWindow, inCtrWindow } from './ctr';

export const REPORTING_OUTCOMES = ['ok', 'pending', 'scope_missing', 'quota_exceeded', 'forbidden', 'error'] as const;
export type ReportingOutcome = (typeof REPORTING_OUTCOMES)[number];

export const REPORTING_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const REPORTING_ACCOUNTS_PER_RUN = 5;
export const REPORTING_REPORTS_PER_ACCOUNT = 35;
const VIDEO_LOOKBACK_MS = 8 * 24 * 60 * 60 * 1000;

export interface StoredReportingJob {
  accountId: string;
  jobId: string | null;
  jobCreatedAt: string | null;
  reportsCreatedAfter: string | null;
  checkedAt: string;
  lastOutcome: ReportingOutcome;
}

export interface PublishedVideo {
  postId: string;
  videoId: string;
  publishedAt: string;
}

export interface CtrDayRow {
  postId: string;
  accountId: string;
  videoId: string;
  reportDate: string;
  impressions: number;
  ctr: number | null;
  reportCreatedAt: string;
}

interface CtrIngestLogger {
  warn(message: string, metadata?: Record<string, unknown>): unknown;
  error(message: string, error: unknown, metadata?: Record<string, unknown>): unknown;
}

export interface CtrIngestDeps {
  listAccounts: () => Promise<string[]>;
  loadJobs: () => Promise<StoredReportingJob[]>;
  saveJob: (job: StoredReportingJob) => Promise<void>;
  ensureJob: (accountId: string) => Promise<ReportingResult<ReachJob>>;
  listReports: (accountId: string, jobId: string, createdAfter: string | null) => Promise<ReportingResult<ReachReport[]>>;
  download: (accountId: string, report: ReachReport) => Promise<ReportingResult<ReachReportRow[]>>;
  listPublishedVideos: (since: Date) => Promise<PublishedVideo[]>;
  saveDays: (rows: CtrDayRow[]) => Promise<void>;
  now: () => Date;
  deadline: Date;
  logger: CtrIngestLogger;
}

export interface CtrIngestReport {
  accounts: number;
  reports: number;
  days: number;
  errors: number;
}

function isDue(job: StoredReportingJob | undefined, now: Date): boolean {
  if (job === undefined || job.lastOutcome === 'pending') return true;
  return now.getTime() - Date.parse(job.checkedAt) >= REPORTING_CHECK_INTERVAL_MS;
}

function checkedAtMs(job: StoredReportingJob | undefined): number {
  return job === undefined ? Number.NEGATIVE_INFINITY : Date.parse(job.checkedAt);
}

function dueAccounts(accounts: readonly string[], jobs: ReadonlyMap<string, StoredReportingJob>, now: Date): string[] {
  return accounts
    .filter((accountId) => isDue(jobs.get(accountId), now))
    .sort((left, right) => checkedAtMs(jobs.get(left)) - checkedAtMs(jobs.get(right)))
    .slice(0, REPORTING_ACCOUNTS_PER_RUN);
}

function groupByCreateTime(reports: readonly ReachReport[]): ReachReport[][] {
  const groups: ReachReport[][] = [];
  for (const report of reports) {
    const last = groups.at(-1);
    if (last !== undefined && last[0].createTime === report.createTime) last.push(report);
    else groups.push([report]);
  }
  return groups;
}

export function ctrDaysFor(
  accountId: string,
  report: ReachReport,
  rows: readonly ReachReportRow[],
  videos: ReadonlyMap<string, PublishedVideo>,
): CtrDayRow[] {
  return rows.flatMap((row) => {
    const video = videos.get(row.videoId);
    if (video === undefined || !inCtrWindow(ctrWindow(video.publishedAt), row.date)) return [];
    return [{
      postId: video.postId,
      accountId,
      videoId: row.videoId,
      reportDate: row.date,
      impressions: row.impressions,
      ctr: row.ctr,
      reportCreatedAt: report.createTime,
    }];
  });
}

interface AccountRun {
  job: StoredReportingJob;
  reports: number;
  days: number;
}

function failed(job: StoredReportingJob, failure: ReportingFailure, now: Date): AccountRun {
  return { job: { ...job, checkedAt: now.toISOString(), lastOutcome: failure.kind }, reports: 0, days: 0 };
}

async function readReports(deps: CtrIngestDeps, start: StoredReportingJob, jobId: string): Promise<AccountRun> {
  const listed = await deps.listReports(start.accountId, jobId, start.reportsCreatedAfter);
  if (listed.kind !== 'ok') return failed(start, listed, deps.now());
  if (listed.value.length === 0) return { job: { ...start, checkedAt: deps.now().toISOString(), lastOutcome: 'ok' }, reports: 0, days: 0 };
  const oldest = Math.min(...listed.value.map((report) => Date.parse(report.startTime)));
  const videos = new Map((await deps.listPublishedVideos(new Date(oldest - VIDEO_LOOKBACK_MS))).map((video) => [video.videoId, video]));
  let job = start;
  let reports = 0;
  let days = 0;
  for (const group of groupByCreateTime(listed.value)) {
    if (reports >= REPORTING_REPORTS_PER_ACCOUNT || deps.now() >= deps.deadline) {
      return { job: { ...job, lastOutcome: 'pending' }, reports, days };
    }
    for (const report of group) {
      const downloaded = await deps.download(start.accountId, report);
      if (downloaded.kind !== 'ok') return { ...failed(job, downloaded, deps.now()), reports, days };
      const rows = ctrDaysFor(start.accountId, report, downloaded.value, videos);
      if (rows.length > 0) await deps.saveDays(rows);
      reports += 1;
      days += rows.length;
    }
    job = { ...job, reportsCreatedAfter: group[0].createTime };
    await deps.saveJob({ ...job, lastOutcome: 'pending' });
  }
  return { job: { ...job, checkedAt: deps.now().toISOString(), lastOutcome: 'ok' }, reports, days };
}

async function runAccount(deps: CtrIngestDeps, accountId: string, stored: StoredReportingJob | undefined): Promise<AccountRun> {
  const now = deps.now();
  const base: StoredReportingJob = stored ?? {
    accountId,
    jobId: null,
    jobCreatedAt: null,
    reportsCreatedAfter: null,
    checkedAt: now.toISOString(),
    lastOutcome: 'pending',
  };
  if (base.jobId !== null) return readReports(deps, base, base.jobId);
  const ensured = await deps.ensureJob(accountId);
  if (ensured.kind !== 'ok') return failed(base, ensured, now);
  const withJob: StoredReportingJob = { ...base, jobId: ensured.value.id, jobCreatedAt: ensured.value.createTime };
  await deps.saveJob({ ...withJob, lastOutcome: 'pending' });
  return readReports(deps, withJob, ensured.value.id);
}

export async function ingestThumbnailCtr(deps: CtrIngestDeps): Promise<CtrIngestReport> {
  const [accounts, jobs] = await Promise.all([deps.listAccounts(), deps.loadJobs()]);
  const byAccount = new Map(jobs.map((job) => [job.accountId, job]));
  const due = dueAccounts(accounts, byAccount, deps.now());
  const report: CtrIngestReport = { accounts: due.length, reports: 0, days: 0, errors: 0 };
  for (const accountId of due) {
    if (deps.now() >= deps.deadline) break;
    let lastSaved = byAccount.get(accountId);
    const tracked: CtrIngestDeps = {
      ...deps,
      saveJob: async (job) => {
        await deps.saveJob(job);
        lastSaved = job;
      },
    };
    try {
      const run = await runAccount(tracked, accountId, lastSaved);
      await tracked.saveJob(run.job);
      report.reports += run.reports;
      report.days += run.days;
      if (run.job.lastOutcome !== 'ok' && run.job.lastOutcome !== 'pending') {
        deps.logger.warn('[thumbnail-ctr] reach reports not read for an account; the next daily check retries', { accountId, outcome: run.job.lastOutcome });
      }
    } catch (error) {
      report.errors += 1;
      deps.logger.error('[thumbnail-ctr] reach report ingestion failed for an account', error, { accountId });
      await recordError(deps, accountId, lastSaved);
    }
  }
  return report;
}

async function recordError(deps: CtrIngestDeps, accountId: string, stored: StoredReportingJob | undefined): Promise<void> {
  const checkedAt = deps.now().toISOString();
  const job: StoredReportingJob = stored === undefined
    ? { accountId, jobId: null, jobCreatedAt: null, reportsCreatedAfter: null, checkedAt, lastOutcome: 'error' }
    : { ...stored, checkedAt, lastOutcome: 'error' };
  try {
    await deps.saveJob(job);
  } catch (error) {
    deps.logger.error('[thumbnail-ctr] reporting job state not saved after a failure', error, { accountId });
  }
}
