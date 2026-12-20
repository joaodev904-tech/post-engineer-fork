create or replace function public.decide_persona_bible_proposal(
  p_user_id uuid,
  p_proposal_id uuid,
  p_decided_by text,
  p_bible jsonb,
  p_base_bible_updated_at timestamptz,
  p_reason text,
  p_evidence_post_ids uuid[]
)
returns setof public.persona_bible_proposals
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_proposal public.persona_bible_proposals%rowtype;
  v_saved_at timestamptz;
  v_version integer;
begin
  if p_decided_by is null or p_decided_by not in ('owner', 'auto') then
    raise exception 'decided_by must be owner or auto' using errcode = 'PT400';
  end if;
  select * into v_proposal from public.persona_bible_proposals pr
  where pr.id = p_proposal_id and pr.user_id = p_user_id
  for update;
  if not found then
    raise exception 'proposal not found' using errcode = 'PT404';
  end if;
  if v_proposal.status <> 'pending' then
    raise exception 'the proposal was already decided' using errcode = 'PT409';
  end if;
  if p_bible is null then
    if p_decided_by <> 'owner' then
      raise exception 'only the owner rejects a proposal' using errcode = 'PT400';
    end if;
    update public.persona_bible_proposals
       set status = 'rejected', decided_by = 'owner', decided_at = now()
     where id = p_proposal_id;
    return query select * from public.persona_bible_proposals pr where pr.id = p_proposal_id;
    return;
  end if;
  if p_decided_by = 'auto' and (
    v_proposal.layer <> 'style'
    or exists (select 1 from jsonb_each(v_proposal.changes) as change where jsonb_typeof(change.value) <> 'array')
  ) then
    raise exception 'only the owner applies a core change, a text change or a removal' using errcode = 'PT403';
  end if;
  select p.bible_updated_at into v_saved_at
  from public.personas p
  where p.id = v_proposal.persona_id and p.user_id = p_user_id
  for update;
  if not found then
    raise exception 'persona not found' using errcode = 'PT404';
  end if;
  if v_saved_at is distinct from p_base_bible_updated_at then
    raise exception 'the bible changed since the proposal was read' using errcode = 'PT412';
  end if;
  select saved.version into v_version
  from public.save_persona_bible(v_proposal.persona_id, p_user_id, p_bible, 'agent', p_reason, p_evidence_post_ids, null) as saved;
  if v_version is null then
    raise exception 'the bible save kept no version' using errcode = 'PT500';
  end if;
  update public.persona_bible_proposals
     set status = 'applied', decided_by = p_decided_by, decided_at = now(), applied_version = v_version
   where id = p_proposal_id;
  return query select * from public.persona_bible_proposals pr where pr.id = p_proposal_id;
end;
$$;

alter function public.decide_persona_bible_proposal(uuid, uuid, text, jsonb, timestamptz, text, uuid[]) set statement_timeout = '30s';

revoke execute on function public.decide_persona_bible_proposal(uuid, uuid, text, jsonb, timestamptz, text, uuid[]) from public;
revoke execute on function public.decide_persona_bible_proposal(uuid, uuid, text, jsonb, timestamptz, text, uuid[]) from anon;
revoke execute on function public.decide_persona_bible_proposal(uuid, uuid, text, jsonb, timestamptz, text, uuid[]) from authenticated;
grant execute on function public.decide_persona_bible_proposal(uuid, uuid, text, jsonb, timestamptz, text, uuid[]) to service_role;
