// Fresh shared-project installs only. Leave deployed public databases untouched.
import { readdirSync, readFileSync } from 'node:fs';
const dir = new URL('../supabase/migrations/', import.meta.url);
const files = readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
const sql = files.map(f => readFileSync(new URL(f, dir), 'utf8')).join('\n\n')
  .replace(/\bpublic\./g, 'math_game.')
  .replace(/\bsearch_path\s*=\s*public\b/gi, 'search_path = math_game')
  .replace(/'public'::regnamespace/g, "'math_game'::regnamespace")
  .replace(/schemaname = 'public'/g, "schemaname = 'math_game'")
  .replace(/\bpotion_listen\b/g, 'math_game_listen')
  .replace(/'sig', p_topic, true/g, "'sig', 'math_game:' || p_topic, true")
  .replace(/math_game\.can_listen\(realtime\.topic\(\)\)/g,
    () => "realtime.topic() ~ '^math_game:(room|act|player):[0-9A-Fa-f-]{36}$' and math_game.can_listen(substr(realtime.topic(), 11))");
if (!sql.includes("'math_game:' || p_topic") || !sql.includes('substr(realtime.topic(), 11)') ||
    /\b(?:schema\s+public|public\.|alter\s+default\s+privileges)\b/i.test(sql)) {
  throw new Error('Review migration isolation before generating SQL');
}
process.stdout.write([
  'begin;',
  'create schema math_game;',
  'revoke all on schema math_game from public, anon, authenticated;',
  'grant usage on schema math_game to authenticated, service_role;',
  'set local search_path = math_game, extensions, pg_catalog;',
  sql,
  "notify pgrst, 'reload schema';",
  'commit;', ''
].join('\n'));
