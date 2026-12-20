import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import type { OAuth2Client } from 'google-auth-library';
import { logger } from '@/lib/logger';
import type { Database } from '@/lib/supabase/database.gen';
import { isPlaceholderProviderAccountId, listSocialAccounts } from '@/lib/social-accounts';
import { getAuthenticatedClient } from '@/lib/upload/handlers';
import { downloadReachReport, ensureReachJob, listReachReports } from '@/lib/youtube-reporting';
import { ingestThumbnailCtr, type CtrIngestReport } from './ctr-ingest';
import { listPublishedVideos, loadReportingJobs, saveCtrDays, saveReportingJob } from './ctr-store';

export function collectUserThumbnailCtr(supabase: SupabaseClient<Database>, userId: string, deadline: Date): Promise<CtrIngestReport> {
  const clients = new Map<string, Promise<OAuth2Client>>();
  const clientFor = (accountId: string): Promise<OAuth2Client> => {
    const cached = clients.get(accountId);
    if (cached !== undefined) return cached;
    const created = getAuthenticatedClient(userId, accountId);
    clients.set(accountId, created);
    return created;
  };
  return ingestThumbnailCtr({
    listAccounts: async () =>
      (await listSocialAccounts(supabase, userId, 'youtube'))
        .map((account) => account.providerAccountId)
        .filter((accountId) => !isPlaceholderProviderAccountId(accountId)),
    loadJobs: () => loadReportingJobs(supabase, userId),
    saveJob: (job) => saveReportingJob(supabase, userId, job),
    ensureJob: async (accountId) => ensureReachJob(await clientFor(accountId)),
    listReports: async (accountId, jobId, createdAfter) => listReachReports(await clientFor(accountId), jobId, createdAfter),
    download: async (accountId, report) => downloadReachReport(await clientFor(accountId), report, accountId),
    listPublishedVideos: (since) => listPublishedVideos(supabase, userId, since),
    saveDays: (rows) => saveCtrDays(supabase, userId, rows),
    now: () => new Date(),
    deadline,
    logger,
  });
}
