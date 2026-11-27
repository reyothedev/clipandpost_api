import { createClient } from '@supabase/supabase-js';
import { config } from './env.js';

let cachedAdminClient = null;

/**
 * Check if the required Supabase environment variables are configured.
 * @returns {boolean}
 */
export const isSupabaseConfigured = () => {
  return Boolean(config.supabase.url && config.supabase.serviceRoleKey);
};

/**
 * Returns the Supabase admin client using the service role key.
 * Used for backend/server-side operations that require privileged access.
 *
 * @throws {Error} If SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is missing.
 * @returns {import('@supabase/supabase-js').SupabaseClient}
 */
export const getSupabaseAdminClient = () => {
  if (cachedAdminClient) {
    return cachedAdminClient;
  }

  const { url, serviceRoleKey } = config.supabase;

  if (!url || !serviceRoleKey) {
    throw new Error(
      'Supabase admin client requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to be set in environment variables.'
    );
  }

  cachedAdminClient = createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    }
  });

  return cachedAdminClient;
};

/**
 * Creates a scoped Supabase client, optionally with a user's JWT for RLS enforcement.
 *
 * @param {string} [accessToken] - User JWT token from client request.
 * @returns {import('@supabase/supabase-js').SupabaseClient}
 */
export const createScopedSupabaseClient = (accessToken = null) => {
  const { url, anonKey, serviceRoleKey } = config.supabase;
  const key = anonKey || serviceRoleKey;

  if (!url || !key) {
    throw new Error('Supabase client requires SUPABASE_URL and either SUPABASE_ANON_KEY or SUPABASE_SERVICE_ROLE_KEY.');
  }

  const clientOptions = {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    }
  };

  if (accessToken) {
    clientOptions.global = {
      headers: {
        Authorization: `Bearer ${accessToken}`
      }
    };
  }

  return createClient(url, key, clientOptions);
};

/**
 * Convenient proxy for the default admin client.
 * Defers initialization until first property access.
 */
export const supabaseAdmin = new Proxy(
  {},
  {
    get(_target, prop) {
      const client = getSupabaseAdminClient();
      const value = client[prop];
      if (typeof value === 'function') {
        return value.bind(client);
      }
      return value;
    }
  }
);

export default {
  getSupabaseAdminClient,
  createScopedSupabaseClient,
  isSupabaseConfigured,
  supabaseAdmin
};
