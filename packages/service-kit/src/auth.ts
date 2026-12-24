import { createHash } from 'node:crypto';
import {
  ForbiddenException,
  Inject,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

/** Vendure permission required by a route, e.g. "ReceiveStock". */
export const PERMISSION_KEY = 'zero7:permission';
export const RequirePermission = (permission: string) => SetMetadata(PERMISSION_KEY, permission);

/** Settings of the guard, provided by the service module. */
export const STAFF_AUTH_OPTIONS = Symbol('STAFF_AUTH_OPTIONS');
export interface StaffAuthOptions {
  adminApiUrl: string;
  channel: string;
  /** Cache lifetime of a checked session (default 5 s: logout and role changes apply quickly). */
  cacheMs?: number;
  fetch?: typeof fetch;
}

export interface Staff {
  userId: string;
  identifier: string;
  permissions: ReadonlySet<string>;
}

interface Request {
  headers: Record<string, string | string[] | undefined>;
  staff?: Staff;
}

const meQuery = 'query { me { id identifier channels { code permissions } } }';

/**
 * Checks staff sessions against the commerce admin API (ADR-0008): the request's
 * session cookie or bearer token is forwarded to `me`, and the permissions of the
 * configured channel decide. Results are cached briefly per credential hash.
 */
@Injectable()
export class StaffAuthGuard implements CanActivate {
  private readonly cache = new Map<string, { staff: Staff | null; expires: number }>();
  /** Bumped by invalidate(): a check that started before it is not cached. */
  private generation = 0;

  constructor(
    private readonly reflector: Reflector,
    @Inject(STAFF_AUTH_OPTIONS) private readonly options: StaffAuthOptions,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const permission = this.reflector.getAllAndOverride<string | undefined>(PERMISSION_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!permission) {
      return true;
    }
    const req = context.switchToHttp().getRequest<Request>();
    const staff = await this.resolve(req);
    if (!staff) {
      throw new UnauthorizedException();
    }
    if (!staff.permissions.has(permission) && !staff.permissions.has('SuperAdmin')) {
      throw new ForbiddenException(`missing permission ${permission}`);
    }
    req.staff = staff;
    return true;
  }

  async resolve(req: Request): Promise<Staff | null> {
    const credentials = staffCredentials(req);
    if (!credentials) {
      return null;
    }
    const key = createHash('sha256').update(JSON.stringify(credentials)).digest('hex');
    const now = Date.now();
    const hit = this.cache.get(key);
    if (hit && hit.expires > now) {
      return hit.staff;
    }
    const generation = this.generation;
    const staff = await this.fetchStaff(credentials);
    if (generation !== this.generation) return staff;
    if (this.cache.size > 10_000) this.cache.clear();
    this.cache.set(key, { staff, expires: now + (this.options.cacheMs ?? 5_000) });
    return staff;
  }

  /** Drops every cached session (staff sign-out or permission change, `commerce.staff.changed`). */
  invalidate(): void {
    this.generation++;
    this.cache.clear();
  }

  private async fetchStaff(credentials: Record<string, string>): Promise<Staff | null> {
    const res = await (this.options.fetch ?? fetch)(this.options.adminApiUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...credentials },
      body: JSON.stringify({ query: meQuery }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      throw new Error(`commerce admin API: HTTP ${res.status}`);
    }
    const body = (await res.json()) as {
      data?: {
        me: {
          id: string;
          identifier: string;
          channels: { code: string; permissions: string[] }[];
        } | null;
      };
    };
    const me = body.data?.me;
    if (!me) {
      return null;
    }
    const channel = me.channels.find((c) => c.code === this.options.channel);
    return {
      userId: me.id,
      identifier: me.identifier,
      permissions: new Set(channel?.permissions ?? []),
    };
  }
}

/** Vendure's session cookies (cookie-session: value and signature). */
const SESSION_COOKIES = new Set(['session', 'session.sig']);

/**
 * The staff credentials of a request (bearer token and/or Vendure session cookies), to
 * forward to the commerce admin API; undefined without any. Other cookies (the till's
 * device token, for instance) stay in the service.
 */
export function staffCredentials(req: {
  headers: Record<string, string | string[] | undefined>;
}): Record<string, string> | undefined {
  const credentials: Record<string, string> = {};
  const auth = header(req, 'authorization');
  const cookie = header(req, 'cookie');
  if (auth?.startsWith('Bearer ')) credentials.authorization = auth;
  const session = cookie
    ?.split(';')
    .map((c) => c.trim())
    .filter((c) => SESSION_COOKIES.has(c.slice(0, c.indexOf('=')).trim()))
    .join('; ');
  if (session) credentials.cookie = session;
  return Object.keys(credentials).length > 0 ? credentials : undefined;
}

function header(
  req: Pick<Request, 'headers'>,
  name: 'authorization' | 'cookie',
): string | undefined {
  // eslint-disable-next-line security/detect-object-injection -- name is one of two literals
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}
