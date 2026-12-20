import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from '@/test/repo-root';
import { PERSONA_PHOTO_LIMIT } from '@/lib/contracts/persona-photos';

const sql = readFileSync(join(findRepoRoot(import.meta.url), 'supabase', 'migrations', '155_persona-photos.sql'), 'utf8');

describe('155_persona-photos migration', () => {
  it('caps the gallery in the database at the same limit the API enforces', () => {
    const caps = [...sql.matchAll(/v_count >= (\d+)/g)].map((match) => Number(match[1]));
    expect(caps).toEqual([PERSONA_PHOTO_LIMIT]);
  });

  it('keeps writes to the service role and lets owners read their own rows', () => {
    expect(sql).toContain('grant select on table public.persona_photos to authenticated;');
    expect(sql).toContain('for select to authenticated using (auth.uid() = user_id)');
    expect(sql).toContain('revoke execute on function public.set_persona_main_photo(uuid, uuid) from authenticated;');
    expect(sql).not.toMatch(/grant (insert|update|delete|all)[^;]*persona_photos/);
  });

  it('cascades the gallery away with its persona and its user', () => {
    expect(sql).toMatch(/references public\.personas\(id\) on delete cascade/);
    expect(sql).toMatch(/references public\.user_profiles\(id\) on delete cascade/);
  });
});
