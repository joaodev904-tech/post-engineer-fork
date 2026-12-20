import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/supabase/database.gen';
import { logger } from '@/lib/logger';
import { signMediaReadUrl } from '@/lib/storage/media-store';
import { PERSONA_PHOTO_LIMIT, type PersonaPhoto, type PersonaPhotos } from '@/lib/contracts/persona-photos';

type Client = SupabaseClient<Database>;

const PHOTO_URL_TTL_SECONDS = 60 * 60;

export const PHOTO_COLUMNS = 'id, storage_path, created_at';

interface PhotoRow {
  id: string;
  storage_path: string;
  created_at: string;
}

export async function photoFromRow(row: PhotoRow): Promise<PersonaPhoto> {
  return {
    id: row.id,
    url: await signMediaReadUrl('personas', row.storage_path, PHOTO_URL_TTL_SECONDS),
    createdAt: row.created_at,
  };
}

export async function countPersonaPhotos(supabase: Client, userId: string, personaId: string): Promise<number | null> {
  const { count, error } = await supabase
    .from('persona_photos')
    .select('id', { count: 'exact', head: true })
    .eq('persona_id', personaId)
    .eq('user_id', userId);
  if (error || count === null) {
    logger.error('[persona-photos] count failed', { personaId, code: error?.code ?? 'no_count' });
    return null;
  }
  return count;
}

export async function listGalleryPaths(supabase: Client, userId: string, personaId: string): Promise<string[] | null> {
  const { data, error } = await supabase
    .from('persona_photos')
    .select('storage_path')
    .eq('persona_id', personaId)
    .eq('user_id', userId);
  if (error) {
    logger.error('[persona-photos] path lookup failed', { personaId, code: error.code });
    return null;
  }
  return data.map((row) => row.storage_path);
}

export async function loadPersonaPhotos(
  supabase: Client,
  userId: string,
  personaId: string,
): Promise<PersonaPhotos | 'not_found' | null> {
  const persona = await supabase
    .from('personas')
    .select('photo_path')
    .eq('id', personaId)
    .eq('user_id', userId)
    .maybeSingle();
  if (persona.error) {
    logger.error('[persona-photos] persona lookup failed', { personaId, code: persona.error.code });
    return null;
  }
  if (persona.data === null) return 'not_found';
  const rows = await supabase
    .from('persona_photos')
    .select(PHOTO_COLUMNS)
    .eq('persona_id', personaId)
    .eq('user_id', userId)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(PERSONA_PHOTO_LIMIT);
  if (rows.error) {
    logger.error('[persona-photos] list failed', { personaId, code: rows.error.code });
    return null;
  }
  const mainPath = persona.data.photo_path;
  try {
    const [mainUrl, photos] = await Promise.all([
      mainPath === null || mainPath === '' ? null : signMediaReadUrl('personas', mainPath, PHOTO_URL_TTL_SECONDS),
      Promise.all(rows.data.map(photoFromRow)),
    ]);
    return { mainUrl, photos, limit: PERSONA_PHOTO_LIMIT };
  } catch (error) {
    logger.error('[persona-photos] signing failed', error, { personaId });
    return null;
  }
}
