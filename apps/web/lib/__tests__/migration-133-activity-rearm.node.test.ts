import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findRepoRoot } from '@/test/repo-root';

const root = findRepoRoot(import.meta.url);
const sql = readFileSync(join(root, 'supabase', 'migrations', '133_activity-hook-unconfirmed-dispatch.sql'), 'utf8');
const check = readFileSync(join(root, 'scripts', 'db', 'check-activity-hook.sql'), 'utf8');

function squashed(text: string): string {
  return text.replace(/\s+/g, ' ');
}

describe('133 activity hook re-arm SQL', () => {
  it('replaces the function of 126 instead of adding a new one', () => {
    expect(sql).toContain('create or replace function public.rearm_user_slot_dispatch(');
    expect(sql).not.toContain('create function public.');
    expect(sql).not.toContain('create table');
    expect(sql).not.toContain('alter table');
  });

  it('re-arms a slot whose alarm was never set, whatever its live status', () => {
    expect(squashed(sql)).toContain(
      squashed(`and (
        sp.dispatch_set_at is null
        or (sp.status = 'ready' and sp.dispatch_at <= p_now - p_grace)
        or (sp.status = 'publishing' and sp.publish_not_before is not null and sp.publish_not_before <= p_now - p_grace)
      )`),
    );
  });

  it('keeps the rules of 126 around the new one', () => {
    expect(sql).toContain("sp.status in ('ready', 'publishing')");
    expect(sql).toContain('sp.dispatch_at is not null');
    expect(sql).toContain('sp.user_id = p_user_id');
    expect(sql).toContain('sp.dispatch_at <= p_now - p_grace');
    expect(sql).toContain('sp.publish_not_before <= p_now - p_grace');
    expect(sql).toContain('order by sp.dispatch_at');
    expect(sql).toContain('limit greatest(p_limit, 0)');
    expect(sql).toContain('for update of sp skip locked');
  });

  it('bumps the version and clears the confirmation so the Worker accepts the set', () => {
    expect(sql).toContain('set dispatch_version = sp.dispatch_version + 1,');
    expect(sql).toContain('dispatch_set_at = null');
    expect(sql).toContain('returning sp.id');
  });

  it('keeps the function service-only and its statement timeout', () => {
    expect(sql).toContain("set statement_timeout = '30s'");
    expect(sql).toContain('revoke execute on function public.rearm_user_slot_dispatch(uuid, timestamptz, interval, integer) from public;');
    expect(sql).toContain("revoke execute on function public.rearm_user_slot_dispatch(uuid, timestamptz, interval, integer) from anon;");
    expect(sql).toContain("revoke execute on function public.rearm_user_slot_dispatch(uuid, timestamptz, interval, integer) from authenticated;");
    expect(sql).toContain("grant execute on function public.rearm_user_slot_dispatch(uuid, timestamptz, interval, integer) to service_role;");
  });

  it('proves the behaviour in scripts/db/check-activity-hook.sql', () => {
    expect(check).toContain('a publishing slot whose alarm was never set are re-armed');
    expect(check).toContain('re-arming a publishing slot keeps its status and its lease');
    expect(check).toContain('each re-armed slot gets a higher version and loses its confirmation');
  });
});
