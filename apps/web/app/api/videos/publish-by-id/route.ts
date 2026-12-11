import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';

import { apiErrorResponse } from '@/lib/api-error';
import { withApiErrorReporting, resolveReportingUserId } from '@/lib/api-error-reporting';
import { ValidationError } from '@/lib/errors';
import { logger } from '@/lib/logger';
import { applyRateLimit, RATE_LIMITS } from '@/lib/rate-limit';
import { requireSupabaseSession } from '@/lib/request-auth';
import { assertAccessActive } from '@/lib/access';
import { createSupabaseServiceClient } from '@/lib/supabase/service';
import { buildUploadErrorResponse } from '@/lib/upload/handlers';
import { gateFailureExtra, resolveDirectPublishGate, resolveLegacyPublishGate, validateDirectPersonaBinding } from '@/lib/pipeline-legacy-publish';
import { syncSlotDispatch } from '@/lib/dispatch/dispatch';
import { parsePublishBody, type PublishUploadedInput } from '@/lib/videos/publish-uploaded';
import {
  VideoUploadError,
  createSupabaseVideoUploadStore,
} from '@/lib/videos/signed-upload';
import { assertUploadNotScheduled } from '@/lib/videos/upload-slot-reference';
import { createVideoUploadStorage } from '@/lib/videos/upload-storage';
import { DirectScheduleExistsError, findDirectReplay, queueDirectPublish, type DirectSlot } from './direct-slot';
import { deterministicUuid, PUBLISH_BY_ID_NAMESPACE } from '@/lib/idempotency';
import type { SocialProvider } from '@/lib/providers/registry';
import type { SupabaseClient } from '@supabase/supabase-js';

const ROUTE = 'POST /api/videos/publish-by-id';

function queuedResponse(provider: SocialProvider, slot: DirectSlot, logId: string, replayed: boolean): NextResponse {
  return NextResponse.json({ success: true, status: 'queued', provider, slot, ...(replayed ? { replayed: true } : {}), logId });
}

function inProgressResponse(): NextResponse {
  return apiErrorResponse(409, 'A publish with this idempotencyKey is still being queued. Retry with the same key in a moment.', {
    route: ROUTE,
    code: 'PUBLISH_IN_PROGRESS',
    field: 'idempotencyKey',
  });
}

function keyedSchedule(userId: string, input: PublishUploadedInput): string | null {
  return input.idempotencyKey === undefined ? null : deterministicUuid(PUBLISH_BY_ID_NAMESPACE, `${userId}:${input.idempotencyKey}`);
}

async function replayResponse(
  supabase: SupabaseClient,
  userId: string,
  scheduleId: string,
  provider: SocialProvider,
  logId: string,
): Promise<NextResponse | null> {
  const slot = await findDirectReplay(supabase, userId, scheduleId);
  return slot === null ? null : queuedResponse(provider, slot, logId, true);
}

async function queueOrReplay(
  supabase: SupabaseClient,
  userId: string,
  input: PublishUploadedInput,
  keyedScheduleId: string | null,
  logId: string,
): Promise<NextResponse> {
  try {
    const slot = await queueDirectPublish(
      {
        supabase,
        store: createSupabaseVideoUploadStore(),
        storage: createVideoUploadStorage(),
        syncDispatch: syncSlotDispatch,
        clock: () => new Date(),
        newId: () => keyedScheduleId ?? randomUUID(),
      },
      userId,
      input,
      logId,
    );
    return queuedResponse(input.provider, slot, logId, false);
  } catch (error) {
    if (!(error instanceof DirectScheduleExistsError) || keyedScheduleId === null) throw error;
    const replay = await replayResponse(supabase, userId, keyedScheduleId, input.provider, logId);
    if (replay !== null) return replay;
    throw error;
  }
}

type PublishAuth = Parameters<typeof resolveLegacyPublishGate>[0];

async function refusePublishGates(supabase: SupabaseClient, auth: PublishAuth, input: PublishUploadedInput): Promise<NextResponse | null> {
  const personaGate = resolveLegacyPublishGate(auth, input.personaId);
  if (!personaGate.ok) {
    return apiErrorResponse(personaGate.failure.status, personaGate.failure.error, {
      route: ROUTE,
      code: personaGate.failure.code,
      extra: gateFailureExtra(personaGate.failure),
    });
  }
  const gate = await resolveDirectPublishGate(supabase, auth, input.provider, input.accountIds);
  if (!gate.ok) {
    return apiErrorResponse(gate.failure.status, gate.failure.error, {
      route: ROUTE,
      code: gate.failure.code,
      extra: gateFailureExtra(gate.failure),
    });
  }
  if (gate.approvalMode === 'approval') {
    return apiErrorResponse(403, 'Approval-mode API keys cannot publish directly.', { route: ROUTE });
  }
  const binding = await validateDirectPersonaBinding(supabase, auth.userId, input.personaId, input.provider, input.accountIds);
  if (binding !== null) {
    return apiErrorResponse(binding.failure.status, binding.failure.error, {
      route: ROUTE,
      code: binding.failure.code,
      field: binding.failure.field,
    });
  }
  return null;
}

async function postHandler(request: Request): Promise<NextResponse> {
  const logId = logger.generateLogId();
  const startTime = Date.now();

  const { auth, error: authError } = await requireSupabaseSession(request);
  if (authError || !auth) return authError;

  const limited = await applyRateLimit(request, RATE_LIMITS.publishById, auth.userId);
  if (limited) return limited;
  const blocked = await assertAccessActive(auth.userId, { route: ROUTE });
  if (blocked) return blocked;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiErrorResponse(400, 'A JSON body with uploadId, provider and accountIds is required.', {
      route: ROUTE,
      code: 'VIDEO_UPLOAD_INVALID_BODY',
      field: 'uploadId',
    });
  }

  try {
    const input = parsePublishBody(body);
    const supabase = createSupabaseServiceClient();
    const keyedScheduleId = keyedSchedule(auth.userId, input);
    const replay = keyedScheduleId === null ? null : await replayResponse(supabase, auth.userId, keyedScheduleId, input.provider, logId);
    if (replay !== null) return replay;
    const refused = await refusePublishGates(supabase, auth, input);
    if (refused !== null) return refused;
    await assertUploadNotScheduled(supabase, auth.userId, input.uploadId);
    return await queueOrReplay(supabase, auth.userId, input, keyedScheduleId, logId);
  } catch (error) {
    if (error instanceof DirectScheduleExistsError) return inProgressResponse();
    if (error instanceof VideoUploadError) {
      return apiErrorResponse(error.status, error.message, { route: ROUTE, code: error.code });
    }
    if (error instanceof ValidationError) {
      return apiErrorResponse(400, error.message, { route: ROUTE, field: error.field });
    }
    return buildUploadErrorResponse(error, logId, startTime);
  }
}

export const POST = withApiErrorReporting(ROUTE, postHandler, { getUserId: resolveReportingUserId });
