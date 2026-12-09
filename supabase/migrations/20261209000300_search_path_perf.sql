-- 20261209000200에서 다시 만든 내부 함수에 search_path를 다시 고정한다 (보안 권고: function_search_path_mutable)
alter function public._signal(text, jsonb) set search_path = public, extensions;
alter function public._bump_activity(uuid) set search_path = public, extensions;
alter function public._bump_room(uuid) set search_path = public, extensions;
alter function public._bump_players(uuid, uuid[]) set search_path = public, extensions;
alter function public._try_maintain(uuid, boolean) set search_path = public, extensions;
alter function public._playing(uuid) set search_path = public, extensions;
