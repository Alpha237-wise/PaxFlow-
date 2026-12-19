-- Account deletion (2026-12-19): a user can delete their own account, and a
-- Super Admin can delete another user's.
--
-- Scope of a deletion: the auth account, the profile, every crossing (and,
-- through the existing cascade, its passengers) and the "smart memory"
-- (known_people / known_crew). The audit trail is KEPT: entries the account
-- wrote stay, with their author detached (actor_id -> NULL), never cascaded.

-- 1) audit_log.actor_id used to be a plain foreign key, which would either
--    block the deletion or (if someone "fixed" it with CASCADE) erase the audit
--    trail. SET NULL detaches the author and keeps the row. Same for
--    manifest_template.uploaded_by (a Super Admin who uploaded a form could
--    otherwise never be deleted).
alter table public.audit_log drop constraint audit_log_actor_id_fkey;
alter table public.audit_log
  add constraint audit_log_actor_id_fkey
  foreign key (actor_id) references public.profiles (id) on delete set null;

alter table public.manifest_template drop constraint manifest_template_uploaded_by_fkey;
alter table public.manifest_template
  add constraint manifest_template_uploaded_by_fkey
  foreign key (uploaded_by) references public.profiles (id) on delete set null;

-- 2) During an account deletion the per-row "data.delete" audit triggers stay
--    silent: one `account.delete` entry (written FIRST, with the counts) says
--    what happened. Otherwise a 700-person memory would add 700 author-less
--    rows to the audit log. Everything else about these triggers is unchanged.
create or replace function public.audit_crossing_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('paxflow.cascading_delete', 'true', true);
  if coalesce(current_setting('paxflow.account_deletion', true), 'false') = 'true' then
    return old;
  end if;
  insert into public.audit_log (actor_id, action, target_table, target_id, metadata)
  values (
    auth.uid(),
    'data.delete',
    'crossings',
    old.id,
    jsonb_build_object('crossing_date', old.crossing_date, 'vessel_id', old.vessel_id)
  );
  return old;
end;
$$;

create or replace function public.audit_known_people_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(current_setting('paxflow.account_deletion', true), 'false') = 'true' then
    return old;
  end if;
  insert into public.audit_log (actor_id, action, target_table, target_id, metadata)
  values (auth.uid(), 'data.delete', 'known_people', old.id, null);
  return old;
end;
$$;

create or replace function public.audit_known_crew_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(current_setting('paxflow.account_deletion', true), 'false') = 'true' then
    return old;
  end if;
  insert into public.audit_log (actor_id, action, target_table, target_id, metadata)
  values (auth.uid(), 'data.delete', 'known_crew', old.id, jsonb_build_object('role', old.role));
  return old;
end;
$$;

-- 3) The deletion itself: ONE function, ONE transaction. All of it or none of
--    it. Only the server (service role) can call it; the Next.js server actions
--    check who is asking and that the confirmation was typed.
--
--    p_actor is who performs it (the account itself for a self-deletion, a Super
--    Admin otherwise). The `account.delete` audit entry is written before
--    anything is removed and holds NO personal data: ids, the role and counts
--    only — the whole point of deleting an account is that its owner's name and
--    e-mail do not linger. For a self-deletion the entry's author is the
--    deleted account, so it is detached like the rest of that account's entries.
create or replace function public.delete_account(p_target uuid, p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text;
  v_other_super_admins int;
  v_crossings int;
  v_passengers int;
  v_people int;
  v_crew int;
begin
  -- Serialise deletions: without this, two Super Admins deleting each other at
  -- the same instant could each see "another Super Admin exists" and both go.
  perform 1 from public.profiles where role = 'super_admin' for update;

  select role into v_role from public.profiles where id = p_target;
  if v_role is null then
    raise exception 'account_not_found' using errcode = 'P0002';
  end if;

  if v_role = 'super_admin' then
    select count(*) into v_other_super_admins
      from public.profiles where role = 'super_admin' and id <> p_target;
    if v_other_super_admins = 0 then
      raise exception 'last_super_admin' using errcode = 'P0001';
    end if;
  end if;

  select count(*) into v_crossings from public.crossings where created_by = p_target;
  select count(*) into v_passengers
    from public.passengers p join public.crossings c on c.id = p.crossing_id
    where c.created_by = p_target;
  select count(*) into v_people from public.known_people where owner_id = p_target;
  select count(*) into v_crew from public.known_crew where owner_id = p_target;

  insert into public.audit_log (actor_id, action, target_table, target_id, metadata)
  values (
    p_actor,
    'account.delete',
    'profiles',
    p_target,
    jsonb_build_object(
      'self', p_actor = p_target,
      'target_role', v_role,
      'crossings', v_crossings,
      'passengers', v_passengers,
      'known_people', v_people,
      'known_crew', v_crew
    )
  );

  perform set_config('paxflow.account_deletion', 'true', true);
  delete from public.crossings where created_by = p_target; -- passengers cascade
  delete from public.known_people where owner_id = p_target;
  delete from public.known_crew where owner_id = p_target;
  delete from auth.users where id = p_target; -- cascades to the profile, sessions, identities
  perform set_config('paxflow.account_deletion', 'false', true);

  return jsonb_build_object(
    'crossings', v_crossings,
    'passengers', v_passengers,
    'known_people', v_people,
    'known_crew', v_crew
  );
end;
$$;

revoke all on function public.delete_account(uuid, uuid) from public, anon, authenticated;
grant execute on function public.delete_account(uuid, uuid) to service_role;
