import { NextResponse } from 'next/server';
import { createSupabaseServiceClient } from '@/lib/supabase/service';
import { requireSupabaseSession } from '@/lib/request-auth';
import { applyRateLimit, CALLER_RATE_LIMITS, profileForCaller } from '@/lib/rate-limit';
import { withApiErrorReporting, resolveReportingUserId } from '@/lib/api-error-reporting';
import { checkPersonaScope } from '@/lib/persona-route-auth';
import { CurrentTestsQuerySchema } from '@/lib/contracts/experiment-tests-overview';
import { loadCurrentTests } from '@/lib/experiments/ab-tests-overview';
import { testFailed, testInvalid } from '@/lib/experiments/ab-route-errors';

const ROUTE = 'GET /api/experiments/tests/current';

async function getHandler(request: Request): Promise<NextResponse> {
  const { auth, error } = await requireSupabaseSession(request);
  if (error) return error;
  const limited = await applyRateLimit(request, profileForCaller(auth, CALLER_RATE_LIMITS.experimentTests), auth.userId);
  if (limited) return limited;
  const query = CurrentTestsQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!query.success) return testInvalid(ROUTE, query.error, '');
  const personaId = checkPersonaScope(auth.personaIds, query.data.personaId, ROUTE);
  if (personaId instanceof NextResponse) return personaId;
  try {
    const current = await loadCurrentTests(createSupabaseServiceClient(), auth.userId, personaId, query.data.accountId);
    return NextResponse.json({ success: true, running: current.running, queued: current.queued });
  } catch (failure) {
    return testFailed(ROUTE, 'Failed to load the running and queued tests.', failure);
  }
}

export const GET = withApiErrorReporting(ROUTE, getHandler, { getUserId: resolveReportingUserId });
