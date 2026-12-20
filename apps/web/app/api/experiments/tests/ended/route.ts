import { NextResponse } from 'next/server';
import { createSupabaseServiceClient } from '@/lib/supabase/service';
import { requireSupabaseSession } from '@/lib/request-auth';
import { applyRateLimit, CALLER_RATE_LIMITS } from '@/lib/rate-limit';
import { apiErrorResponse } from '@/lib/api-error';
import { ERROR_CODES } from '@/lib/error-codes';
import { withApiErrorReporting, resolveReportingUserId } from '@/lib/api-error-reporting';
import { ownerOnlyMessage } from '@/lib/owner-only-message';
import { EndedTestsQuerySchema } from '@/lib/contracts/experiment-tests-overview';
import { loadEndedTests } from '@/lib/experiments/ab-tests-overview';
import { testFailed, testInvalid } from '@/lib/experiments/ab-route-errors';

const ROUTE = 'GET /api/experiments/tests/ended';

async function getHandler(request: Request): Promise<NextResponse> {
  const { auth, error } = await requireSupabaseSession(request);
  if (error) return error;
  const limited = await applyRateLimit(request, CALLER_RATE_LIMITS.experimentTests.browser, auth.userId);
  if (limited) return limited;
  if (auth.isApiKey === true || auth.isOAuth === true) {
    return apiErrorResponse(403, ownerOnlyMessage('see the ended tests'), { route: ROUTE, code: ERROR_CODES.BROWSER_SESSION_REQUIRED });
  }
  const query = EndedTestsQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!query.success) return testInvalid(ROUTE, query.error, '');
  try {
    const page = await loadEndedTests(createSupabaseServiceClient(), auth.userId, query.data);
    return NextResponse.json({ success: true, ...page });
  } catch (failure) {
    return testFailed(ROUTE, 'Failed to load the ended tests.', failure);
  }
}

export const GET = withApiErrorReporting(ROUTE, getHandler, { getUserId: resolveReportingUserId });
