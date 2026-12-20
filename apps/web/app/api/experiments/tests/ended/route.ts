import { NextResponse } from 'next/server';
import { createSupabaseServiceClient } from '@/lib/supabase/service';
import { requireSupabaseSession } from '@/lib/request-auth';
import { applyRateLimit, CALLER_RATE_LIMITS, profileForCaller } from '@/lib/rate-limit';
import { withApiErrorReporting, resolveReportingUserId } from '@/lib/api-error-reporting';
import { checkPersonaScope } from '@/lib/persona-route-auth';
import { EndedTestsQuerySchema } from '@/lib/contracts/experiment-tests-overview';
import { loadEndedTests } from '@/lib/experiments/ab-tests-overview';
import { testFailed, testInvalid } from '@/lib/experiments/ab-route-errors';

const ROUTE = 'GET /api/experiments/tests/ended';

async function getHandler(request: Request): Promise<NextResponse> {
  const { auth, error } = await requireSupabaseSession(request);
  if (error) return error;
  const limited = await applyRateLimit(request, profileForCaller(auth, CALLER_RATE_LIMITS.experimentTests), auth.userId);
  if (limited) return limited;
  const query = EndedTestsQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!query.success) return testInvalid(ROUTE, query.error, '');
  const personaId = checkPersonaScope(auth.personaIds, query.data.personaId, ROUTE);
  if (personaId instanceof NextResponse) return personaId;
  try {
    const page = await loadEndedTests(createSupabaseServiceClient(), auth.userId, { ...query.data, personaId });
    return NextResponse.json({ success: true, tests: page.tests, nextCursor: page.nextCursor });
  } catch (failure) {
    return testFailed(ROUTE, 'Failed to load the ended tests.', failure);
  }
}

export const GET = withApiErrorReporting(ROUTE, getHandler, { getUserId: resolveReportingUserId });
