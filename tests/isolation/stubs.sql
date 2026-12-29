-- Only for disposable PostgreSQL databases. No external connections or user records.
create schema extensions;
create schema auth;
create table auth.users(id uuid primary key);
insert into auth.users values ('00000000-0000-0000-0000-000000000001');
create function auth.uid() returns uuid language sql stable as $$select id from auth.users limit 1$$;
create schema realtime;
create table realtime.messages(extension text);
create function realtime.topic() returns text language sql as $$select ''::text$$;
create function realtime.send(jsonb,text,text,boolean) returns void language plpgsql as $$begin return; end$$;
create publication supabase_realtime;
create table public.other_app(id bigserial);
grant select on public.other_app to anon;
grant usage on sequence public.other_app_id_seq to authenticated;
create function public.dotclass_v1_store(text,jsonb,integer) returns jsonb language sql as $$ select '{}'::jsonb $$;
revoke all on function public.dotclass_v1_store(text,jsonb,integer) from public, authenticated;
grant execute on function public.dotclass_v1_store(text,jsonb,integer) to anon;
