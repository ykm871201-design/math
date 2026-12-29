#!/usr/bin/env bash
# Only runs inside a fresh GitHub-hosted runner.
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
sudo systemctl start postgresql
psql_test() { sudo -u postgres psql -Xq -v ON_ERROR_STOP=1 "$@"; }
psql_test -c 'create role anon; create role authenticated; create role service_role bypassrls;'
for db in legacy shared; do
  sudo -u postgres createdb "test_$db"
  psql_test "test_$db" < tests/isolation/stubs.sql
done
for f in supabase/migrations/*.sql; do
  echo "$f"
  psql_test test_legacy -1 < "$f"
done
psql_test test_legacy < tests/isolation/check.sql
psql_test test_shared <<'SQL'
create table public.rooms(title text);
insert into public.rooms values ('original');
create function public.delete_room(uuid) returns void language plpgsql as $$begin return; end$$;
SQL
if psql_test test_shared -1 < supabase/migrations/20261208000100_schema.sql; then exit 1; fi
node scripts/shared-install.mjs | psql_test test_shared
sed 's/public\.rooms/math_game.rooms/g;s/public\.create_room/math_game.create_room/g;s/public\x27::regnamespace/math_game\x27::regnamespace/g' tests/isolation/check.sql | psql_test test_shared
psql_test test_shared <<'SQL'
do $$
begin
  if (select title from public.rooms) is distinct from 'original' or
     to_regclass('public.players') is not null then raise exception 'Public table changed'; end if;
end $$;
SQL
