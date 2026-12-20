begin;

create function pg_temp.expect_state(p_sql text, p_state text, p_label text)
returns void
language plpgsql
as $$
declare
  v_state text;
begin
  begin
    execute p_sql;
    v_state := 'ok';
  exception
    when others then
      v_state := sqlstate;
  end;
  if v_state is distinct from p_state then
    raise exception '% expected sqlstate % but got %', p_label, p_state, v_state;
  end if;
end;
$$;

create function pg_temp.expect_value(p_sql text, p_value text, p_label text)
returns void
language plpgsql
as $$
declare
  v_value text;
begin
  execute p_sql into v_value;
  if v_value is distinct from p_value then
    raise exception '% expected % but got %', p_label, p_value, v_value;
  end if;
end;
$$;

create function pg_temp.assign()
returns text
language sql
as $$
  select coalesce(string_agg(arm || arm_index, ','), 'none')
  from public.assign_experiment_variant(
    'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'dddddddd-dddd-dddd-dddd-dddddddddd01', 'youtube', 'UC-ana', 48
  );
$$;

create function pg_temp.publish(p_arm text, p_index integer, p_post uuid, p_ago interval)
returns void
language sql
as $$
  insert into public.scheduled_posts (id, schedule_id, user_id, slot_at, status, published_at, title, media_kind, media_ref, experiment_assignment_id)
  select p_post, '55555555-5555-5555-5555-555555555551', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    now() - p_ago, 'published', now() - p_ago, 'title', 'upload', p_post::text, a.id
  from public.experiment_assignments a
  join public.experiments e on e.id = a.experiment_id
  where e.hypothesis = 'ctr test' and a.arm = p_arm and a.arm_index = p_index;
$$;

create function pg_temp.impressions(p_post uuid, p_account text, p_video text, p_day integer, p_impressions bigint)
returns void
language sql
as $$
  insert into public.post_thumbnail_ctr_days (user_id, post_id, account_id, video_id, report_date, impressions, ctr, report_created_at)
  values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', p_post, p_account, p_video, current_date - 11 + p_day, p_impressions,
    case when p_impressions = 0 then null else 0.05 end, now());
$$;

insert into public.user_profiles (id, access_until) values
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '2027-06-01T00:00:00Z'),
  ('cccccccc-cccc-cccc-cccc-cccccccccccc', '2027-06-01T00:00:00Z');

insert into public.personas (id, user_id, name) values
  ('dddddddd-dddd-dddd-dddd-dddddddddd01', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Ana');

insert into public.persona_default_accounts (persona_id, provider, provider_account_id) values
  ('dddddddd-dddd-dddd-dddd-dddddddddd01', 'youtube', 'UC-ana');

insert into public.schedules (id, user_id, persona_id, providers, youtube_account_ids, instagram_account_ids, linkedin_account_ids, bluesky_account_ids, times)
values ('55555555-5555-5555-5555-555555555551', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'dddddddd-dddd-dddd-dddd-dddddddddd01',
  array['youtube'], array['UC-ana'], '{}', '{}', '{}', '{}');

select pg_temp.expect_state(
  $$select * from public.queue_experiment('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'dddddddd-dddd-dddd-dddd-dddddddddd01', 'youtube', 'UC-ana',
    'thumbnail', 'views_lift', 'old metric', 'A', 'a', 'B', 'b', null, 6, 3)$$,
  '23514', 'a new thumbnail test is scored on thumbnail CTR, not views lift');

select pg_temp.expect_state(
  $$select * from public.queue_experiment('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'dddddddd-dddd-dddd-dddd-dddddddddd01', 'youtube', 'UC-ana',
    'title', 'thumbnail_ctr', 'wrong', 'A', 'a', 'B', 'b', null, 6, 3)$$,
  '23514', 'only a thumbnail test is scored on thumbnail CTR');

select pg_temp.expect_value(
  $$select string_agg(status, ',') from public.queue_experiment('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'dddddddd-dddd-dddd-dddd-dddddddddd01', 'youtube', 'UC-ana',
    'thumbnail', 'thumbnail_ctr', 'ctr test', 'A', 'a', 'B', 'b', 'text', 6, 3)$$,
  'running', 'a thumbnail CTR test queues and starts');

select pg_temp.expect_value(
  $$select string_agg(pg_temp.assign(), ',' order by n) from generate_series(1, 13) as n$$,
  'a1,b1,b2,a2,a3,b3,b4,a4,a5,b5,b6,a6,none', 'the CTR test fills both arms');

select pg_temp.publish('a', 1, '40000000-0000-0000-0000-000000000021', interval '11 days');

select pg_temp.expect_value($$select pg_temp.assign()$$, 'a7', 'a post with no thumbnail CTR 10 days after publishing frees its arm');

select pg_temp.publish('b', 1, '40000000-0000-0000-0000-000000000022', interval '11 days');
select pg_temp.impressions('40000000-0000-0000-0000-000000000022', 'UC-ana', 'vid000000b1', 0, 60);
select pg_temp.impressions('40000000-0000-0000-0000-000000000022', 'UC-ana', 'vid000000b1', 1, 39);
insert into public.post_metrics (post_id, user_id, provider, account_id, external_id, metrics_window, views, average_view_percentage)
values ('40000000-0000-0000-0000-000000000022', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'youtube', 'UC-ana', 'vid000000b1', '7d', 500, 40);

select pg_temp.expect_value($$select pg_temp.assign()$$, 'b7', 'fewer than 100 impressions and 7d views do not fill a CTR arm');

select pg_temp.publish('a', 2, '40000000-0000-0000-0000-000000000023', interval '11 days');
select pg_temp.impressions('40000000-0000-0000-0000-000000000023', 'UC-other', 'vid000000a2', 0, 500);

select pg_temp.expect_value($$select pg_temp.assign()$$, 'a8', 'impressions of another account do not fill the arm');

select pg_temp.publish('a', 3, '40000000-0000-0000-0000-000000000024', interval '11 days');
select pg_temp.impressions('40000000-0000-0000-0000-000000000024', 'UC-ana', 'vid000000a3', 0, 70);
select pg_temp.impressions('40000000-0000-0000-0000-000000000024', 'UC-ana', 'vid000000a3', 1, 0);
select pg_temp.impressions('40000000-0000-0000-0000-000000000024', 'UC-ana', 'vid000000a3', 2, 30);
select pg_temp.publish('b', 2, '40000000-0000-0000-0000-000000000025', interval '2 days');

select pg_temp.expect_value($$select pg_temp.assign()$$, 'none', 'a post with 100 impressions and a recent post keep their arms filled');

select pg_temp.expect_state(
  $$select pg_temp.impressions('40000000-0000-0000-0000-000000000024', 'UC-ana', 'vid000000a3', 1, 5)$$,
  '23505', 'one row per account, video and day');

select pg_temp.expect_state(
  $$insert into public.post_thumbnail_ctr_days (user_id, post_id, account_id, video_id, report_date, impressions, ctr, report_created_at)
    values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '40000000-0000-0000-0000-000000000024', 'UC-ana', 'short', current_date, 1, 0.1, now())$$,
  '23514', 'a video id has 11 characters');

select pg_temp.expect_state(
  $$insert into public.post_thumbnail_ctr_days (user_id, post_id, account_id, video_id, report_date, impressions, ctr, report_created_at)
    values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '40000000-0000-0000-0000-000000000024', 'UC-ana', 'vid000000a3', current_date, 10, 1.5, now())$$,
  '23514', 'a CTR is a fraction between 0 and 1');

select pg_temp.expect_state(
  $$insert into public.post_thumbnail_ctr_days (user_id, post_id, account_id, video_id, report_date, impressions, ctr, report_created_at)
    values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '40000000-0000-0000-0000-000000000024', 'UC-ana', 'vid000000a3', current_date, 10, null, now())$$,
  '23514', 'a day with impressions has a CTR');

select pg_temp.expect_state(
  $$insert into public.post_thumbnail_ctr_days (user_id, post_id, account_id, video_id, report_date, impressions, ctr, report_created_at)
    values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '40000000-0000-0000-0000-000000000024', 'UC-ana', 'vid000000a3', current_date, 0, 0, now())$$,
  '23514', 'a day without impressions has no CTR');

select pg_temp.expect_state(
  $$insert into public.post_thumbnail_ctr_days (user_id, post_id, account_id, video_id, report_date, impressions, ctr, report_created_at)
    values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '40000000-0000-0000-0000-000000000024', 'UC-ana', 'vid000000a3', current_date, -1, 0.1, now())$$,
  '23514', 'impressions are never negative');

insert into public.experiments (user_id, persona_id, provider, account_id, variable, metric, hypothesis,
  variant_a_name, variant_a_description, variant_b_name, variant_b_description, target_per_variant, status, started_at, ended_at, stopped_by)
values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'dddddddd-dddd-dddd-dddd-dddddddddd01', 'youtube', 'UC-ana', 'thumbnail', 'views_lift',
  'legacy', 'A', 'a', 'B', 'b', 6, 'stopped', now() - interval '3 days', now(), 'owner');

select pg_temp.expect_value(
  $$select metric from public.experiments where hypothesis = 'legacy'$$,
  'views_lift', 'an ended thumbnail test keeps the views lift it was scored on');

select pg_temp.expect_state(
  $$update public.experiments set status = 'queued', started_at = null, ended_at = null, stopped_by = null where hypothesis = 'legacy'$$,
  '23514', 'a queued thumbnail test never waits on views lift');

insert into public.youtube_reporting_jobs (user_id, account_id, report_type_id, job_id, job_created_at, checked_at, last_outcome)
values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'UC-ana', 'channel_reach_basic_a1', 'job-1', now(), now(), 'ok');

select pg_temp.expect_state(
  $$insert into public.youtube_reporting_jobs (user_id, account_id, report_type_id, job_id, job_created_at, checked_at, last_outcome)
    values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'UC-ana', 'channel_reach_basic_a1', 'job-2', now(), now(), 'ok')$$,
  '23505', 'one reporting job per user and account');

select pg_temp.expect_state(
  $$insert into public.youtube_reporting_jobs (user_id, account_id, report_type_id, job_id, job_created_at, checked_at, last_outcome)
    values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'UC-ana-2', 'channel_basic_a2', 'job-3', now(), now(), 'ok')$$,
  '23514', 'only the reach report is kept');

select pg_temp.expect_state(
  $$insert into public.youtube_reporting_jobs (user_id, account_id, report_type_id, job_id, job_created_at, checked_at, last_outcome)
    values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'UC-ana-2', 'channel_reach_basic_a1', ' ', now(), now(), 'ok')$$,
  '23514', 'a job has an id');

select pg_temp.expect_state(
  $$insert into public.youtube_reporting_jobs (user_id, account_id, report_type_id, job_id, job_created_at, checked_at, last_outcome)
    values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'UC-ana-2', 'channel_reach_basic_a1', null, now(), now(), 'ok')$$,
  '23514', 'a job id and its create time come together');

select pg_temp.expect_state(
  $$insert into public.youtube_reporting_jobs (user_id, account_id, report_type_id, job_id, job_created_at, checked_at, last_outcome)
    values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'UC-ana-2', 'channel_reach_basic_a1', 'job-4', now(), now(), 'broken')$$,
  '23514', 'the last outcome is a known one');

select pg_temp.expect_state(
  $$insert into public.youtube_reporting_jobs (user_id, account_id, report_type_id, job_id, job_created_at, checked_at, last_outcome)
    values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'UC-ana-3', 'channel_reach_basic_a1', null, null, now(), 'scope_missing')$$,
  'ok', 'an account whose job could not be created still records the check');

select pg_temp.expect_value(
  $$select (has_table_privilege('authenticated', 'public.post_thumbnail_ctr_days', 'select')
        and not has_table_privilege('authenticated', 'public.post_thumbnail_ctr_days', 'insert')
        and not has_table_privilege('authenticated', 'public.post_thumbnail_ctr_days', 'update')
        and not has_table_privilege('anon', 'public.post_thumbnail_ctr_days', 'select')
        and has_table_privilege('service_role', 'public.post_thumbnail_ctr_days', 'insert')
        and has_table_privilege('authenticated', 'public.youtube_reporting_jobs', 'select')
        and not has_table_privilege('authenticated', 'public.youtube_reporting_jobs', 'insert')
        and not has_table_privilege('authenticated', 'public.youtube_reporting_jobs', 'update')
        and not has_table_privilege('anon', 'public.youtube_reporting_jobs', 'select')
        and has_table_privilege('service_role', 'public.youtube_reporting_jobs', 'update')
        and not has_function_privilege('authenticated', 'public.experiment_arm_counts(uuid)', 'execute'))::text$$,
  'true', 'owners only read CTR days and reporting jobs and every write is for the service role only');

set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-cccc-cccc-cccc-cccccccccccc';

select pg_temp.expect_value(
  $$select (select count(*) from public.post_thumbnail_ctr_days)::text || '/' || (select count(*) from public.youtube_reporting_jobs)::text$$,
  '0/0', 'an owner never sees the CTR days or jobs of another user');

set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

select pg_temp.expect_value(
  $$select (select count(*) from public.post_thumbnail_ctr_days)::text || '/' || (select count(*) from public.youtube_reporting_jobs)::text$$,
  '6/2', 'an owner reads their own CTR days and jobs');

reset role;

delete from public.scheduled_posts where id = '40000000-0000-0000-0000-000000000024';

select pg_temp.expect_value(
  $$select count(*)::text from public.post_thumbnail_ctr_days where post_id = '40000000-0000-0000-0000-000000000024'$$,
  '0', 'deleting a post deletes its CTR days');

rollback;
