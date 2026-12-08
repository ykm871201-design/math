-- 모든 public 함수의 search_path 를 고정합니다 (Supabase 보안 점검 0011 대응).
-- SECURITY DEFINER RPC 는 이미 고정돼 있고, 여기서는 내부 도우미 함수(_로 시작)를 마저 고정합니다.
do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
      and not exists (
        select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) c where c like 'search_path=%'
      )
  loop
    execute format('alter function %s set search_path = public, extensions', f.sig);
  end loop;
end
$$;
