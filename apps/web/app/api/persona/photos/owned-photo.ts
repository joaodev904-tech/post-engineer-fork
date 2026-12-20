import 'server-only';

import { NextResponse } from 'next/server';
import { createSupabaseServiceClient } from '@/lib/supabase/service';
import { applyRateLimit, RATE_LIMITS } from '@/lib/rate-limit';
import { apiErrorResponse } from '@/lib/api-error';
import { ERROR_CODES, errorMessage } from '@/lib/error-codes';
import { logger } from '@/lib/logger';
import { isUuid } from '@/lib/schedule-slot-id';
import { checkPersonaScope, personaRouteSession, personaValidationError } from '@/lib/persona-route-auth';

export type PhotoRouteContext = { params: Promise<{ id: string }> };

export interface OwnedPhoto {
  userId: string;
  id: string;
  personaId: string;
}

export function photoNotFound(route: string): NextResponse {
  return apiErrorResponse(404, errorMessage(ERROR_CODES.PERSONA_PHOTO_NOT_FOUND), {
    route,
    code: ERROR_CODES.PERSONA_PHOTO_NOT_FOUND,
    field: 'id',
  });
}

export function photoInternalError(route: string, message: string): NextResponse {
  return apiErrorResponse(500, message, { route, code: ERROR_CODES.INTERNAL_ERROR });
}

export async function resolveOwnedPhoto(
  request: Request,
  context: PhotoRouteContext,
  route: string,
): Promise<OwnedPhoto | NextResponse> {
  const auth = await personaRouteSession(request, route);
  if (auth instanceof NextResponse) return auth;
  const limited = await applyRateLimit(request, RATE_LIMITS.personaWrite, auth.userId);
  if (limited) return limited;
  const { id } = await context.params;
  if (!isUuid(id)) return personaValidationError(route, 'id must be a UUID.', 'id');
  const { data, error } = await createSupabaseServiceClient()
    .from('persona_photos')
    .select('id, persona_id')
    .eq('id', id)
    .eq('user_id', auth.userId)
    .maybeSingle();
  if (error) {
    logger.error('[api/persona/photos] lookup failed', { id, code: error.code });
    return photoInternalError(route, 'Failed to load the persona photo.');
  }
  if (data === null) return photoNotFound(route);
  const personaId = checkPersonaScope(auth.personaIds, data.persona_id, route);
  if (personaId instanceof NextResponse) return personaId;
  return { userId: auth.userId, id, personaId };
}
