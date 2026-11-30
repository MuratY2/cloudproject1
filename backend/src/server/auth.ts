import { timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

export interface AuthUser {
  /** Stable identifier: the Entra object ID (oid) in cloud mode. */
  readonly id: string;
  readonly name: string;
  readonly username: string;
}

export type AuthResult =
  | { readonly ok: true; readonly user: AuthUser }
  | { readonly ok: false; readonly status: 401 | 403; readonly error: string };

export interface Authenticator {
  authenticate(authorization: string | undefined): Promise<AuthResult>;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REQUIRED_SCOPE = 'access_as_user';

function bearer(authorization: string | undefined): string | null {
  const match = /^Bearer ([A-Za-z0-9._~+/=-]+)$/.exec(authorization ?? '');
  return match?.[1] ?? null;
}

export interface EntraConfig {
  readonly tenantId: string;
  readonly clientId: string;
  /** Overrides the tenant's published signing keys (tests only). */
  readonly keys?: JWTVerifyGetKey;
}

/** Validates Microsoft Entra ID v2 access tokens issued for this API's `access_as_user` scope. */
export class EntraAuthenticator implements Authenticator {
  private readonly keys: JWTVerifyGetKey;
  constructor(private readonly config: EntraConfig) {
    if (!GUID.test(config.tenantId) || !GUID.test(config.clientId)) {
      throw new Error('ENTRA_TENANT_ID and ENTRA_CLIENT_ID must be GUIDs.');
    }
    this.keys = config.keys ?? createRemoteJWKSet(
      new URL(`https://login.microsoftonline.com/${config.tenantId}/discovery/v2.0/keys`));
  }

  async authenticate(authorization: string | undefined): Promise<AuthResult> {
    const token = bearer(authorization);
    if (!token) return { ok: false, status: 401, error: 'Sign in required.' };
    try {
      const { payload } = await jwtVerify(token, this.keys, {
        issuer: `https://login.microsoftonline.com/${this.config.tenantId}/v2.0`,
        audience: [this.config.clientId, `api://${this.config.clientId}`],
        algorithms: ['RS256'],
        clockTolerance: 60,
      });
      const scopes = typeof payload['scp'] === 'string' ? payload['scp'].split(' ') : [];
      if (payload['tid'] !== this.config.tenantId || !scopes.includes(REQUIRED_SCOPE)) {
        return { ok: false, status: 403, error: 'This account is not allowed to use the API.' };
      }
      const oid = payload['oid'];
      if (typeof oid !== 'string' || !GUID.test(oid)) return { ok: false, status: 403, error: 'Token has no user identity.' };
      const name = typeof payload['name'] === 'string' ? payload['name'] : '';
      const username = typeof payload['preferred_username'] === 'string' ? payload['preferred_username'] : '';
      return { ok: true, user: { id: oid.toLowerCase(), name, username } };
    } catch {
      return { ok: false, status: 401, error: 'Invalid or expired sign-in. Sign in again.' };
    }
  }
}

/** Single shared bearer token for loopback development and tests. Never used in cloud mode. */
export class LocalTokenAuthenticator implements Authenticator {
  private readonly expected: Buffer;
  constructor(token: string, private readonly user: AuthUser = { id: 'local-user', name: 'Local user', username: 'local' }) {
    if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Local token must be 64 hex characters.');
    this.expected = Buffer.from(token);
  }
  async authenticate(authorization: string | undefined): Promise<AuthResult> {
    const token = bearer(authorization);
    if (!token || token.length !== this.expected.length || !timingSafeEqual(Buffer.from(token), this.expected)) {
      return { ok: false, status: 401, error: 'Sign in required.' };
    }
    return { ok: true, user: this.user };
  }
}
