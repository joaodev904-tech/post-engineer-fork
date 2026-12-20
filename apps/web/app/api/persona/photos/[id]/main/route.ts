import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createSupabaseServiceClient } from '@/lib/supabase/service';
import { requireSupabaseSession } from '@/lib/request-auth';
import { logger } from '@/lib/logger';
import { withApiErrorReporting, resolveReportingUserId } from '@/lib/api-error-reporting';
import { photoInternalError, photoNotFound, resolveOwnedPhoto, type PhotoRouteContext } from '../../owned-photo';

const POST_ROUTE = 'POST /api/persona/photos/[id]/main';

async function postHandler(request: Request, context: PhotoRouteContext): Promise<NextResponse> {
  const { auth, error: authError } = await requireSupabaseSession(request);
  if (authError || !auth) return authError;
  const owned = await resolveOwnedPhoto(request, auth, context, POST_ROUTE);
  if (owned instanceof NextResponse) return owned;
  const supabase: SupabaseClient = createSupabaseServiceClient();
  const { error } = await supabase.rpc('set_persona_main_photo', {
    p_user_id: owned.userId,
    p_photo_id: owned.id,
  });
  if (error?.code === 'PT404') return photoNotFound(POST_ROUTE);
  if (error) {
    logger.error('[api/persona/photos] set main failed', { id: owned.id, code: error.code });
    return photoInternalError(POST_ROUTE, 'Failed to set the main photo.');
  }
  return NextResponse.json({ success: true, id: owned.id });
}

export const POST = withApiErrorReporting(POST_ROUTE, postHandler, { getUserId: resolveReportingUserId });
