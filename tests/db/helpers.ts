import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import pg from "pg";

export const SUPABASE_URL = process.env.TEST_SUPABASE_URL ?? "http://127.0.0.1:54321";
export const SUPABASE_KEY =
  process.env.TEST_SUPABASE_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
export const DB_URL = process.env.TEST_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

export interface Actor {
  sb: SupabaseClient;
  uid: string;
  rpc: <T = any>(fn: string, args?: Record<string, unknown>) => Promise<T>;
  rpcErr: (fn: string, args?: Record<string, unknown>) => Promise<string>;
}

export async function actor(): Promise<Actor> {
  const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await sb.auth.signInAnonymously();
  if (error) throw error;
  const rpc = async <T,>(fn: string, args: Record<string, unknown> = {}) => {
    const { data: d, error: e } = await sb.rpc(fn, args);
    if (e) throw new Error(`${fn}: ${e.message}`);
    return d as T;
  };
  const rpcErr = async (fn: string, args: Record<string, unknown> = {}) => {
    const { error: e } = await sb.rpc(fn, args);
    if (!e) throw new Error(`${fn}: expected error but succeeded`);
    return e.message;
  };
  return { sb, uid: data.user!.id, rpc, rpcErr };
}

let pool: pg.Pool | null = null;
export function db(): pg.Pool {
  pool ??= new pg.Pool({ connectionString: DB_URL, max: 4 });
  return pool;
}
export async function closeDb() {
  await pool?.end();
  pool = null;
}

export async function q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
  const r = await db().query(sql, params);
  return r.rows as T[];
}
