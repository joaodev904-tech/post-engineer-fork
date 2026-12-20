create table if not exists public.youtube_reporting_jobs (
  user_id uuid not null,
  account_id text not null,
  report_type_id text not null,
  job_id text,
  job_created_at timestamptz,
  reports_created_after timestamptz,
  checked_at timestamptz not null,
  last_outcome text not null,
  constraint youtube_reporting_jobs_pkey primary key (user_id, account_id),
  constraint youtube_reporting_jobs_user_id_fkey
    foreign key (user_id) references public.user_profiles(id) on delete cascade,
  constraint youtube_reporting_jobs_account_id_check check (char_length(btrim(account_id)) between 1 and 200),
  constraint youtube_reporting_jobs_report_type_id_check check (report_type_id in ('channel_reach_basic_a1')),
  constraint youtube_reporting_jobs_job_id_check check (job_id is null or char_length(btrim(job_id)) between 1 and 200),
  constraint youtube_reporting_jobs_job_check check (
    (job_id is null) = (job_created_at is null)
    and (job_id is not null or reports_created_after is null)
  ),
  constraint youtube_reporting_jobs_last_outcome_check
    check (last_outcome in ('ok', 'pending', 'scope_missing', 'quota_exceeded', 'forbidden', 'error'))
);

alter table public.youtube_reporting_jobs enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'youtube_reporting_jobs'
      and policyname = 'youtube_reporting_jobs_select_own'
  ) then
    create policy youtube_reporting_jobs_select_own on public.youtube_reporting_jobs
      for select to authenticated using (auth.uid() = user_id);
  end if;
end $$;

revoke all on table public.youtube_reporting_jobs from public;
revoke all on table public.youtube_reporting_jobs from anon, authenticated;
grant select on table public.youtube_reporting_jobs to authenticated;
grant select, insert, update, delete on table public.youtube_reporting_jobs to service_role;

create table if not exists public.post_thumbnail_ctr_days (
  user_id uuid not null,
  post_id uuid not null,
  account_id text not null,
  video_id text not null,
  report_date date not null,
  impressions bigint not null,
  ctr double precision,
  report_created_at timestamptz not null,
  constraint post_thumbnail_ctr_days_pkey primary key (user_id, account_id, video_id, report_date),
  constraint post_thumbnail_ctr_days_user_id_fkey
    foreign key (user_id) references public.user_profiles(id) on delete cascade,
  constraint post_thumbnail_ctr_days_post_id_fkey
    foreign key (post_id) references public.scheduled_posts(id) on delete cascade,
  constraint post_thumbnail_ctr_days_account_id_check check (char_length(btrim(account_id)) between 1 and 200),
  constraint post_thumbnail_ctr_days_video_id_check check (video_id ~ '^[A-Za-z0-9_-]{11}$'),
  constraint post_thumbnail_ctr_days_impressions_check check (impressions >= 0),
  constraint post_thumbnail_ctr_days_ctr_check check (
    (ctr is null) = (impressions = 0)
    and (ctr is null or (ctr >= 0 and ctr <= 1))
  )
);

create index if not exists post_thumbnail_ctr_days_post_idx
  on public.post_thumbnail_ctr_days (post_id, account_id);

create index if not exists post_thumbnail_ctr_days_account_date_idx
  on public.post_thumbnail_ctr_days (user_id, account_id, report_date desc);

alter table public.post_thumbnail_ctr_days enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'post_thumbnail_ctr_days'
      and policyname = 'post_thumbnail_ctr_days_select_own'
  ) then
    create policy post_thumbnail_ctr_days_select_own on public.post_thumbnail_ctr_days
      for select to authenticated using (auth.uid() = user_id);
  end if;
end $$;

revoke all on table public.post_thumbnail_ctr_days from public;
revoke all on table public.post_thumbnail_ctr_days from anon, authenticated;
grant select on table public.post_thumbnail_ctr_days to authenticated;
grant select, insert, update, delete on table public.post_thumbnail_ctr_days to service_role;

update public.experiments
set metric = 'thumbnail_ctr'
where variable = 'thumbnail' and metric = 'views_lift' and status = 'queued';

alter table public.experiments drop constraint if exists experiments_metric_check;
alter table public.experiments add constraint experiments_metric_check
  check (metric in ('retention', 'views_lift', 'thumbnail_ctr'));

alter table public.experiments drop constraint if exists experiments_variable_metric_check;
alter table public.experiments add constraint experiments_variable_metric_check check (
  (variable = 'hook' and metric = 'retention')
  or (variable = 'title' and metric = 'views_lift')
  or (variable = 'thumbnail' and metric in ('thumbnail_ctr', 'views_lift'))
);

alter table public.experiments drop constraint if exists experiments_thumbnail_legacy_metric_check;
alter table public.experiments add constraint experiments_thumbnail_legacy_metric_check check (
  variable <> 'thumbnail' or metric <> 'views_lift' or status <> 'queued'
);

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
        or e.metric = 'thumbnail_ctr' and (
          select coalesce(sum(d.impressions), 0)
          from public.post_thumbnail_ctr_days d
          where d.post_id = sp.id and d.account_id = e.account_id
        ) >= 100
        or e.metric <> 'thumbnail_ctr' and exists (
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

revoke execute on function public.experiment_arm_counts(uuid) from public;
revoke execute on function public.experiment_arm_counts(uuid) from anon;
revoke execute on function public.experiment_arm_counts(uuid) from authenticated;
