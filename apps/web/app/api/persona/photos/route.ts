import { NextResponse } from 'next/server';
import { createSupabaseServiceClient } from '@/lib/supabase/service';
import { requireSupabaseSession } from '@/lib/request-auth';
import { applyRateLimit, CALLER_RATE_LIMITS, RATE_LIMITS, profileForCaller } from '@/lib/rate-limit';
import { apiErrorResponse } from '@/lib/api-error';
import { ERROR_CODES, formatErrorMessage } from '@/lib/error-codes';
import { logger } from '@/lib/logger';
import { withApiErrorReporting, resolveReportingUserId } from '@/lib/api-error-reporting';
import { rollbackStoragePath } from '@/lib/persona-photo';
import { firstIssue } from '@/lib/contracts/persona-memory';
import {
  AddPersonaPhotoBodySchema,
  ListPersonaPhotosQuerySchema,
  PERSONA_PHOTO_LIMIT,
} from '@/lib/contracts/persona-photos';
import {
  checkPersonaScope,
  personaNotFound,
  personaRouteSession,
  personaValidationError,
} from '@/lib/persona-route-auth';
import { personaExists } from '@/lib/persona-memory-store';
import { readJsonObject } from '@/lib/persona-memory-body';
import { PHOTO_COLUMNS, countPersonaPhotos, loadPersonaPhotos, photoFromRow } from '@/lib/persona-photos-store';
import { takeUploadedPhoto } from '../take-photo';

const GET_ROUTE = 'GET /api/persona/photos';
const POST_ROUTE = 'POST /api/persona/photos';

function internalError(route: string, message: string): NextResponse {
  return apiErrorResponse(500, message, { route, code: ERROR_CODES.INTERNAL_ERROR });
}

function limitReached(): NextResponse {
  return apiErrorResponse(
    409,
    formatErrorMessage(ERROR_CODES.PERSONA_PHOTO_LIMIT_REACHED, { limit: PERSONA_PHOTO_LIMIT }),
    { route: POST_ROUTE, code: ERROR_CODES.PERSONA_PHOTO_LIMIT_REACHED, field: 'photoUploadId' },
  );
}

async function getHandler(request: Request): Promise<NextResponse> {
  const auth = await personaRouteSession(request, GET_ROUTE);
  if (auth instanceof NextResponse) return auth;
  const limited = await applyRateLimit(request, profileForCaller(auth, CALLER_RATE_LIMITS.personaPhotos), auth.userId);
  if (limited) return limited;

  const query = ListPersonaPhotosQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!query.success) return personaValidationError(GET_ROUTE, firstIssue(query.error, ''), 'query');
  const personaId = checkPersonaScope(auth.personaIds, query.data.personaId, GET_ROUTE);
  if (personaId instanceof NextResponse) return personaId;

  const loaded = await loadPersonaPhotos(createSupabaseServiceClient(), auth.userId, personaId);
  if (loaded === null) return internalError(GET_ROUTE, 'Failed to load the persona photos.');
  if (loaded === 'not_found') return personaNotFound(GET_ROUTE);
  return NextResponse.json({ success: true, ...loaded });
}

async function postHandler(request: Request): Promise<NextResponse> {
  const { auth, error: authError } = await requireSupabaseSession(request);
  if (authError || !auth) return authError;
  const limited = await applyRateLimit(request, RATE_LIMITS.personaWrite, auth.userId);
  if (limited) return limited;

  const raw = await readJsonObject(request, POST_ROUTE);
  if (raw instanceof NextResponse) return raw;
  const body = AddPersonaPhotoBodySchema.safeParse(raw);
  if (!body.success) return personaValidationError(POST_ROUTE, firstIssue(body.error, ''), 'body');
  const personaId = checkPersonaScope(auth.personaIds, body.data.personaId, POST_ROUTE);
  if (personaId instanceof NextResponse) return personaId;

  const supabase = createSupabaseServiceClient();
  const exists = await personaExists(supabase, auth.userId, personaId);
  if (exists === null) return internalError(POST_ROUTE, 'Failed to load persona.');
  if (!exists) return personaNotFound(POST_ROUTE);
  const count = await countPersonaPhotos(supabase, auth.userId, personaId);
  if (count === null) return internalError(POST_ROUTE, 'Failed to save the persona photo.');
  if (count >= PERSONA_PHOTO_LIMIT) return limitReached();

  const taken = await takeUploadedPhoto(POST_ROUTE, auth.userId, personaId, body.data.photoUploadId);
  if (!taken.ok) return taken.response;

  const { data, error } = await supabase
    .from('persona_photos')
    .insert({ persona_id: personaId, user_id: auth.userId, storage_path: taken.photoPath })
    .select(PHOTO_COLUMNS)
    .single();
  if (error) {
    await rollbackStoragePath(supabase, taken.photoPath);
    if (error.code === 'PT409') return limitReached();
    logger.error('[api/persona/photos] insert failed', { personaId, code: error.code });
    return internalError(POST_ROUTE, 'Failed to save the persona photo.');
  }
  try {
    return NextResponse.json({ success: true, photo: await photoFromRow(data) }, { status: 201 });
  } catch (signError) {
    logger.error('[api/persona/photos] signing failed', signError, { personaId });
    return internalError(POST_ROUTE, 'The photo was saved but its link could not be made. Reload the gallery.');
  }
}

export const GET = withApiErrorReporting(GET_ROUTE, getHandler, { getUserId: resolveReportingUserId });
export const POST = withApiErrorReporting(POST_ROUTE, postHandler, { getUserId: resolveReportingUserId });
