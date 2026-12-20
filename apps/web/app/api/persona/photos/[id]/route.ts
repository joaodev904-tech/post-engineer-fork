import { NextResponse } from 'next/server';
import { createSupabaseServiceClient } from '@/lib/supabase/service';
import { requireSupabaseSession } from '@/lib/request-auth';
import { logger } from '@/lib/logger';
import { runAfterResponse } from '@/lib/after-response';
import { removeMedia } from '@/lib/storage/media-store';
import { withApiErrorReporting, resolveReportingUserId } from '@/lib/api-error-reporting';
import { photoInternalError, photoNotFound, resolveOwnedPhoto, type PhotoRouteContext } from '../owned-photo';

const DELETE_ROUTE = 'DELETE /api/persona/photos/[id]';

async function deleteHandler(request: Request, context: PhotoRouteContext): Promise<NextResponse> {
  const { auth, error: authError } = await requireSupabaseSession(request);
  if (authError || !auth) return authError;
  const owned = await resolveOwnedPhoto(request, auth, context, DELETE_ROUTE);
  if (owned instanceof NextResponse) return owned;
  const { data, error } = await createSupabaseServiceClient()
    .from('persona_photos')
    .delete()
    .eq('id', owned.id)
    .eq('user_id', owned.userId)
    .select('storage_path')
    .maybeSingle();
  if (error) {
    logger.error('[api/persona/photos] delete failed', { id: owned.id, code: error.code });
    return photoInternalError(DELETE_ROUTE, 'Failed to delete the persona photo.');
  }
  if (data === null) return photoNotFound(DELETE_ROUTE);
  const path = data.storage_path;
  await runAfterResponse('persona photo cleanup', async () => {
    const removed = await removeMedia('personas', [path]);
    if (removed.error) logger.error('[api/persona/photos] storage cleanup failed', removed.error, { id: owned.id });
  });
  return NextResponse.json({ success: true, id: owned.id });
}

export const DELETE = withApiErrorReporting(DELETE_ROUTE, deleteHandler, { getUserId: resolveReportingUserId });
