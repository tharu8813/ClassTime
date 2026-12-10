import type { AppDeps } from './deps.ts';

/** Verified caller identity. Only ever built from a verified JWT (BACKEND_ARCHITECTURE.md 3, principle 2). */
export interface AuthContext {
  /** JWT `sub` (auth.users.id). */
  actorId: string;
  /** JWT `session_id` (auth.sessions.id). */
  sessionId: string;
  /** The raw access token, used only to call Supabase with the caller's own RLS rights. Never log it. */
  accessToken: string;
  /** Token expiry (seconds since epoch). */
  expiresAt: number;
  /** Optional signed password AMR timestamp; never derived from metadata. */
  passwordAuthenticatedAt?: number;
}

export interface AppVariables {
  requestId: string;
  deps: AppDeps;
  auth: AuthContext;
}

export interface AppEnv {
  Bindings: Env;
  Variables: AppVariables;
}
