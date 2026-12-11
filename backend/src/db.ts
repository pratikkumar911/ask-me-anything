import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export type Database = SupabaseClient;

export function createDatabase(url: string, serviceRoleKey: string): Database {
  return createClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export async function callRpc<T>(
  database: Database,
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  const { data, error } = await database.rpc(name, args);
  if (error) throw error;
  return data as T;
}
