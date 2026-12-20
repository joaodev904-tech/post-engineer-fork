create or replace function public.experiment_arm_counts(p_experiment_id uuid)
returns table (a_count integer, b_count integer)
language sql
stable
set search_path = public
as $$
  select
    (count(*) filter (where a.arm = 'a'))::integer,
    (count(*) filter (where a.arm = 'b'))::integer
  from public.experiments e
  join public.experiment_assignments a on a.experiment_id = e.id
  left join public.scheduled_posts sp on sp.experiment_assignment_id = a.id
  where e.id = p_experiment_id
    and (
      sp.id is null and a.expires_at > now()
      or sp.id is not null and sp.status not in ('published', 'failed', 'expired', 'cancelled')
      or sp.status = 'published' and (
        sp.published_at > now() - (interval '7 days' + interval '3 days')
        or exists (
          select 1 from public.post_metrics pm
          where pm.post_id = sp.id
            and pm.provider = e.provider
            and pm.account_id = e.account_id
            and pm.metrics_window = '7d'
            and case e.metric
                  when 'retention' then pm.average_view_percentage is not null
                  else pm.views is not null
                end
        )
      )
    );
$$;

create or replace function public.experiment_pick_arm(p_a integer, p_b integer, p_target integer)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_a >= p_target and p_b >= p_target then null
    when p_a >= p_target then 'b'
    when p_b >= p_target then 'a'
    when p_a < p_b then 'a'
    when p_b < p_a then 'b'
    when p_a % 2 = 0 then 'a'
    else 'b'
  end;
$$;

create or replace function public.assign_experiment_variant(
  p_user_id uuid,
  p_persona_id uuid,
  p_provider text,
  p_account_id text,
  p_hold_hours integer
)
returns setof public.experiment_assignments
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_experiment public.experiments%rowtype;
  v_a integer;
  v_b integer;
  v_arm text;
  v_row public.experiment_assignments%rowtype;
begin
  if p_hold_hours is null or p_hold_hours < 1 then
    raise exception 'hold hours must be at least 1' using errcode = 'PT400';
  end if;
  if not exists (select 1 from public.personas p where p.id = p_persona_id and p.user_id = p_user_id) then
    raise exception 'persona not found' using errcode = 'PT404';
  end if;
  if not exists (
    select 1 from public.persona_default_accounts d
    where d.persona_id = p_persona_id and d.provider = p_provider and d.provider_account_id = p_account_id
  ) then
    raise exception 'the account is not a publishing account of the persona' using errcode = 'PT422';
  end if;
  select * into v_experiment from public.experiments e
  where e.user_id = p_user_id and e.persona_id = p_persona_id and e.provider = p_provider
    and e.account_id = p_account_id and e.status = 'running'
  for update;
  if not found then
    return;
  end if;
  select c.a_count, c.b_count into v_a, v_b from public.experiment_arm_counts(v_experiment.id) c;
  v_arm := public.experiment_pick_arm(v_a, v_b, v_experiment.target_per_variant);
  if v_arm is null then
    return;
  end if;
  insert into public.experiment_assignments (experiment_id, user_id, arm, arm_index, expires_at)
  values (
    v_experiment.id,
    p_user_id,
    v_arm,
    (select coalesce(max(a.arm_index), 0) + 1 from public.experiment_assignments a
      where a.experiment_id = v_experiment.id and a.arm = v_arm),
    now() + make_interval(hours => p_hold_hours)
  )
  returning * into v_row;
  return next v_row;
end;
$$;

create or replace function public.experiment_progress(p_user_id uuid, p_experiment_ids uuid[])
returns table (experiment_id uuid, a_count integer, b_count integer, next_arm text)
language sql
stable
security definer
set search_path = public
as $$
  select e.id, c.a_count, c.b_count, public.experiment_pick_arm(c.a_count, c.b_count, e.target_per_variant)
  from public.experiments e
  cross join lateral public.experiment_arm_counts(e.id) c
  where e.user_id = p_user_id
    and e.id = any(p_experiment_ids)
    and e.status = 'running';
$$;

alter function public.assign_experiment_variant(uuid, uuid, text, text, integer) set statement_timeout = '30s';
alter function public.experiment_progress(uuid, uuid[]) set statement_timeout = '30s';

revoke execute on function public.experiment_arm_counts(uuid) from public;
revoke execute on function public.experiment_arm_counts(uuid) from anon;
revoke execute on function public.experiment_arm_counts(uuid) from authenticated;
revoke execute on function public.experiment_pick_arm(integer, integer, integer) from public;
revoke execute on function public.experiment_pick_arm(integer, integer, integer) from anon;
revoke execute on function public.experiment_pick_arm(integer, integer, integer) from authenticated;
revoke execute on function public.assign_experiment_variant(uuid, uuid, text, text, integer) from public;
revoke execute on function public.assign_experiment_variant(uuid, uuid, text, text, integer) from anon;
revoke execute on function public.assign_experiment_variant(uuid, uuid, text, text, integer) from authenticated;
grant execute on function public.assign_experiment_variant(uuid, uuid, text, text, integer) to service_role;
revoke execute on function public.experiment_progress(uuid, uuid[]) from public;
revoke execute on function public.experiment_progress(uuid, uuid[]) from anon;
revoke execute on function public.experiment_progress(uuid, uuid[]) from authenticated;
grant execute on function public.experiment_progress(uuid, uuid[]) to service_role;
