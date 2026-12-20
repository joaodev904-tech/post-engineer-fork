import { NextResponse } from 'next/server';
import { createSupabaseServiceClient } from '@/lib/supabase/service';
import { requireSupabaseSession } from '@/lib/request-auth';
import { applyRateLimit, CALLER_RATE_LIMITS } from '@/lib/rate-limit';
import { apiErrorResponse } from '@/lib/api-error';
import { ERROR_CODES } from '@/lib/error-codes';
import { withApiErrorReporting, resolveReportingUserId } from '@/lib/api-error-reporting';
import { ownerOnlyMessage } from '@/lib/owner-only-message';
import { CurrentTestsQuerySchema } from '@/lib/contracts/experiment-tests-overview';
import { loadCurrentTests } from '@/lib/experiments/ab-tests-overview';
import { testFailed, testInvalid } from '@/lib/experiments/ab-route-errors';

const ROUTE = 'GET /api/experiments/tests/current';

async function getHandler(request: Request): Promise<NextResponse> {
  const { auth, error } = await requireSupabaseSession(request);
  if (error) return error;
  const limited = await applyRateLimit(request, CALLER_RATE_LIMITS.experimentTests.browser, auth.userId);
  if (limited) return limited;
  if (auth.isApiKey === true || auth.isOAuth === true) {
    return apiErrorResponse(403, ownerOnlyMessage('see the test progress'), { route: ROUTE, code: ERROR_CODES.BROWSER_SESSION_REQUIRED });
  }
  const query = CurrentTestsQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!query.success) return testInvalid(ROUTE, query.error, '');
  try {
    const current = await loadCurrentTests(createSupabaseServiceClient(), auth.userId, query.data.personaId, query.data.accountId);
    return NextResponse.json({ success: true, ...current });
  } catch (failure) {
    return testFailed(ROUTE, 'Failed to load the running and queued tests.', failure);
  }
}

export const GET = withApiErrorReporting(ROUTE, getHandler, { getUserId: resolveReportingUserId });
