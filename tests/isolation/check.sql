do $$
begin
  if not has_table_privilege('anon','public.other_app','select')
    or not has_sequence_privilege('authenticated','public.other_app_id_seq','usage')
    or not has_function_privilege('anon','public.dotclass_v1_store(text,jsonb,integer)','execute')
    or has_function_privilege('authenticated','public.dotclass_v1_store(text,jsonb,integer)','execute')
    or exists (select from pg_proc where oid='public.dotclass_v1_store(text,jsonb,integer)'::regprocedure and proconfig is not null)
  then raise exception 'Neighbour ACL or search path changed'; end if;
  if exists (select from pg_proc where pronamespace='public'::regnamespace and
    (left(proname,1)='_' or proname='cleanup_expired_rooms') and
    (has_function_privilege('anon',oid,'execute') or has_function_privilege('authenticated',oid,'execute')))
  then raise exception 'An internal function is exposed'; end if;
end $$;
set role authenticated;
select public.create_room('Test', 'individual', '{}'::jsonb, false) is not null;
reset role;
do $$
begin
  if (select count(*) from public.rooms) <> 1 then raise exception 'Room not created'; end if;
end $$;
