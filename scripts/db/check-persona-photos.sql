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

insert into public.user_profiles (id, access_until) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', null),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', null);

insert into public.personas (id, user_id, name, photo_path) values
  ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeee01', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Ana', 'u/p/photos/main.png'),
  ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeee02', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Bia', null);

select pg_temp.expect_state(
  $$insert into public.persona_photos (id, persona_id, user_id, storage_path)
    values ('dddddddd-dddd-dddd-dddd-dddddddddd01', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeee01', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'u/p/photos/one.png')$$,
  'ok', 'a gallery photo is stored');

select pg_temp.expect_state(
  $$insert into public.persona_photos (persona_id, user_id, storage_path)
    values ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeee01', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'u/p/photos/other.png')$$,
  'PT403', 'a photo owned by another user is rejected');

select pg_temp.expect_state(
  $$insert into public.persona_photos (persona_id, user_id, storage_path)
    values ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeee01', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'u/p/photos/main.png')$$,
  'PT409', 'the main photo path cannot join the gallery');

select pg_temp.expect_state(
  $$insert into public.persona_photos (persona_id, user_id, storage_path)
    values ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeee01', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'u/p/photos/one.png')$$,
  '23505', 'a storage path is used once');

select pg_temp.expect_state(
  $$insert into public.persona_photos (persona_id, user_id, storage_path)
    values ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeee01', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'u/../x.png')$$,
  '23514', 'a path that climbs out is rejected');

insert into public.persona_photos (persona_id, user_id, storage_path)
select 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeee01', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'u/p/photos/fill-' || n || '.png'
from generate_series(2, 20) as n;

select pg_temp.expect_value(
  $$select count(*)::text from public.persona_photos where persona_id = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeee01'$$,
  '20', 'the gallery fills up to its limit');

select pg_temp.expect_state(
  $$insert into public.persona_photos (persona_id, user_id, storage_path)
    values ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeee01', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'u/p/photos/twenty-one.png')$$,
  'PT409', 'a photo past the limit is rejected');

select public.set_persona_main_photo('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'dddddddd-dddd-dddd-dddd-dddddddddd01');

select pg_temp.expect_value(
  $$select photo_path from public.personas where id = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeee01'$$,
  'u/p/photos/one.png', 'the chosen photo becomes the main photo');

select pg_temp.expect_value(
  $$select storage_path from public.persona_photos where id = 'dddddddd-dddd-dddd-dddd-dddddddddd01'$$,
  'u/p/photos/main.png', 'the old main photo takes the gallery slot');

select pg_temp.expect_state(
  $$select public.set_persona_main_photo('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'dddddddd-dddd-dddd-dddd-dddddddddd01')$$,
  'PT404', 'another user cannot set the main photo');

insert into public.persona_photos (id, persona_id, user_id, storage_path)
values ('dddddddd-dddd-dddd-dddd-dddddddddd02', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeee02', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'u/q/photos/first.png');

select public.set_persona_main_photo('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'dddddddd-dddd-dddd-dddd-dddddddddd02');

select pg_temp.expect_value(
  $$select photo_path || ':' || (select count(*) from public.persona_photos where persona_id = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeee02')
    from public.personas where id = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeee02'$$,
  'u/q/photos/first.png:0', 'without a main photo the gallery photo moves to main');

select pg_temp.expect_value(
  $$select (has_table_privilege('authenticated', 'public.persona_photos', 'select')
        and not has_table_privilege('authenticated', 'public.persona_photos', 'insert')
        and not has_table_privilege('authenticated', 'public.persona_photos', 'update')
        and not has_table_privilege('authenticated', 'public.persona_photos', 'delete')
        and not has_table_privilege('anon', 'public.persona_photos', 'select')
        and not has_function_privilege('authenticated', 'public.set_persona_main_photo(uuid, uuid)', 'execute')
        and not has_function_privilege('anon', 'public.set_persona_main_photo(uuid, uuid)', 'execute')
        and has_function_privilege('service_role', 'public.set_persona_main_photo(uuid, uuid)', 'execute'))::text$$,
  'true', 'only the service role writes the gallery');

set local role authenticated;
set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

select pg_temp.expect_value(
  $$select count(*)::text from public.persona_photos$$,
  '0', 'another user sees none of the gallery');

set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

select pg_temp.expect_value(
  $$select count(*)::text from public.persona_photos$$,
  '20', 'the owner sees the gallery');

reset role;

delete from public.personas where id = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeee01';

select pg_temp.expect_value(
  $$select count(*)::text from public.persona_photos where persona_id = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeee01'$$,
  '0', 'deleting the persona deletes its gallery rows');

rollback;
