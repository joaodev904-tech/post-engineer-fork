create table if not exists public.persona_photos (
  id uuid primary key default gen_random_uuid(),
  persona_id uuid not null,
  user_id uuid not null,
  storage_path text not null,
  created_at timestamptz not null default now(),
  constraint persona_photos_persona_id_fkey
    foreign key (persona_id) references public.personas(id) on delete cascade,
  constraint persona_photos_user_id_fkey
    foreign key (user_id) references public.user_profiles(id) on delete cascade,
  constraint persona_photos_storage_path_check check (
    char_length(storage_path) between 1 and 300
    and storage_path !~ '(^/|//|(^|/)\.\.?(/|$))'
  ),
  constraint persona_photos_storage_path_key unique (storage_path)
);

create index if not exists persona_photos_persona_idx
  on public.persona_photos (persona_id, created_at, id);

create index if not exists persona_photos_user_idx
  on public.persona_photos (user_id);

alter table public.persona_photos enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'persona_photos' and policyname = 'persona_photos_select_own'
  ) then
    create policy persona_photos_select_own on public.persona_photos
      for select to authenticated using (auth.uid() = user_id);
  end if;
end $$;

revoke all on table public.persona_photos from public;
revoke all on table public.persona_photos from anon;
revoke all on table public.persona_photos from authenticated;
grant select on table public.persona_photos to authenticated;

create or replace function public.persona_photos_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_owner uuid;
  v_main text;
  v_count integer;
begin
  select user_id, photo_path into v_owner, v_main
  from public.personas
  where id = new.persona_id
  for update;
  if v_owner is distinct from new.user_id then
    raise exception 'persona_photo_owner_mismatch' using errcode = 'PT403';
  end if;
  if new.storage_path = v_main then
    raise exception 'persona_photo_is_main' using errcode = 'PT409';
  end if;
  select count(*) into v_count from public.persona_photos where persona_id = new.persona_id;
  if v_count >= 20 then
    raise exception 'persona_photo_limit_reached' using errcode = 'PT409';
  end if;
  return new;
end;
$$;

drop trigger if exists persona_photos_guard on public.persona_photos;
create trigger persona_photos_guard
  before insert on public.persona_photos
  for each row execute function public.persona_photos_guard();

create or replace function public.set_persona_main_photo(p_user_id uuid, p_photo_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_persona_id uuid;
  v_photo_path text;
  v_old text;
begin
  select persona_id into v_persona_id
  from public.persona_photos
  where id = p_photo_id and user_id = p_user_id;
  if not found then
    raise exception 'persona_photo_not_found' using errcode = 'PT404';
  end if;

  select photo_path into v_old
  from public.personas
  where id = v_persona_id and user_id = p_user_id
  for update;
  if not found then
    raise exception 'persona_not_found' using errcode = 'PT404';
  end if;

  select storage_path into v_photo_path
  from public.persona_photos
  where id = p_photo_id and user_id = p_user_id
  for update;
  if not found then
    raise exception 'persona_photo_not_found' using errcode = 'PT404';
  end if;

  update public.personas
  set photo_path = v_photo_path, avatar_url = null
  where id = v_persona_id;

  if v_old is null or v_old = '' then
    delete from public.persona_photos where id = p_photo_id;
  else
    update public.persona_photos set storage_path = v_old where id = p_photo_id;
  end if;
end;
$$;

alter function public.set_persona_main_photo(uuid, uuid) set statement_timeout = '30s';

revoke execute on function public.persona_photos_guard() from public;
revoke execute on function public.persona_photos_guard() from anon;
revoke execute on function public.persona_photos_guard() from authenticated;
revoke execute on function public.set_persona_main_photo(uuid, uuid) from public;
revoke execute on function public.set_persona_main_photo(uuid, uuid) from anon;
revoke execute on function public.set_persona_main_photo(uuid, uuid) from authenticated;
grant execute on function public.set_persona_main_photo(uuid, uuid) to service_role;
