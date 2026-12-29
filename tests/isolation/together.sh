#!/usr/bin/env bash
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
sudo systemctl start postgresql
sudo -u postgres createdb coexist
db() { sudo -u postgres psql -Xq -v ON_ERROR_STOP=1 -d coexist; }
db <<'SQL'

create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create table auth.users (
  id uuid primary key, email text, is_anonymous boolean default false,
  raw_user_meta_data jsonb default '{}'::jsonb
);
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean,
  file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets(id), name text, owner uuid default auth.uid(),
  created_at timestamptz default now(), unique (bucket_id, name));
alter table storage.objects enable row level security;
grant usage on schema auth, storage, public to anon, authenticated;
grant execute on all functions in schema auth to anon, authenticated;
grant select, insert, delete on storage.objects to authenticated;
grant select on storage.buckets to authenticated;

create schema extensions;
create schema realtime;
create table realtime.messages(extension text);
create function realtime.topic() returns text language sql as $$select ''::text$$;
create function realtime.send(jsonb,text,text,boolean) returns void language plpgsql as $$begin return; end$$;
create publication supabase_realtime;

SQL
db < drawing/supabase/schema.sql
db < catalog/supabase.sql >/dev/null
db <<'SQL'
insert into auth.users(id, email,raw_user_meta_data) values ('00000000-0000-0000-0000-000000000001','test@example.org','{"signup_app":"grimpan"}');
set request.jwt.claims='{"sub":"00000000-0000-0000-0000-000000000001","is_anonymous":false}';
set role authenticated;
select public.create_room('Art class', 20) is not null;
SQL
node scripts/shared-install.mjs | db
db <<'SQL'
insert into auth.users(id, is_anonymous) values ('00000000-0000-0000-0000-000000000002',true);
insert into auth.users(id, email) values ('00000000-0000-0000-0000-000000000003','other@example.org');
set request.jwt.claims='{"sub":"00000000-0000-0000-0000-000000000002","is_anonymous":true}';
set role authenticated;
select math_game.create_room('Math class', 'individual', '{}'::jsonb, false) is not null;
reset role;
do $$
begin
  if (select count(*) from public.rooms where title='Art class') <> 1 or
     (select count(*) from math_game.rooms where room_name='Math class') <> 1 or
     (select count(*) from public.teachers) <> 1 or
     (select count(*) from dotclass_private.catalog) <> 1 or
     not has_function_privilege('anon','public.dotclass_v1_store(text,jsonb,integer)','execute') or
     has_function_privilege('authenticated','public.dotclass_v1_store(text,jsonb,integer)','execute') or
     not has_table_privilege('authenticated','public.rooms','select') or
     has_table_privilege('authenticated','math_game.rooms','select')
  then raise exception 'Application isolation failed'; end if;
end $$;
SQL
echo 'Three-app coexistence passed'
