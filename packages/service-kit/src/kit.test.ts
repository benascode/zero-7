import 'reflect-metadata';
import { ForbiddenException, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { PERMISSION_KEY, StaffAuthGuard, staffCredentials } from './auth.js';
import { migrate, quoteIdent } from './db.js';
import { loadEnv } from './env.js';
import { apiHardening } from './http.js';
import { ZodPipe } from './validation.js';
import type { Db, Sql } from '@zero7/messaging';

const base = { DB_NAME: 'inventory', DB_USERNAME: 'inventory', DB_PASSWORD: 'x' };

describe('loadEnv', () => {
  it('applies defaults, extensions and treats empty values as unset', () => {
    const env = loadEnv(
      { EXTRA: z.string().default('a') },
      { ...base, NATS_URL: '', PORT: '4000' },
    );
    expect(env).toMatchObject({ PORT: 4000, DB_SSL: false, EXTRA: 'a', DB_SCHEMA: 'public' });
    expect(env.NATS_URL).toBeUndefined();
  });

  it('requires TLS and NATS in prod', () => {
    expect(() => loadEnv({}, { ...base, APP_ENV: 'prod' })).toThrow(
      /DB_SSL[\s\S]*NATS_URL[\s\S]*NATS_TLS_CA_FILE/,
    );
    expect(() =>
      loadEnv(
        {},
        {
          ...base,
          APP_ENV: 'prod',
          DB_SSL: 'true',
          NATS_URL: 'tls://n:4222',
          NATS_TLS_CA_FILE: '/tls/ca.crt',
        },
      ),
    ).not.toThrow();
  });
});

class FakeDb implements Db {
  applied = new Set<string>();
  statements: string[] = [];
  async transaction<T>(fn: (tx: Sql) => Promise<T>): Promise<T> {
    const tx: Sql = {
      query: async <R>(text: string, params?: unknown[]): Promise<R[]> => {
        this.statements.push(text);
        if (text.startsWith('SELECT "id"')) return [...this.applied].map((id) => ({ id })) as R[];
        if (text.startsWith('INSERT INTO')) this.applied.add(params![0] as string);
        return [];
      },
    };
    return fn(tx);
  }
}

describe('migrate', () => {
  it('applies pending migrations once, under an advisory lock', async () => {
    const db = new FakeDb();
    const ms = [
      { id: '0001-a', up: ['CREATE TABLE a ()'] },
      { id: '0002-b', up: ['CREATE TABLE b ()'] },
    ];
    expect(await migrate(db, ms, 'inv')).toEqual(['0001-a', '0002-b']);
    expect(db.statements[0]).toContain('pg_advisory_xact_lock');
    expect(await migrate(db, ms, 'inv')).toEqual([]);
  });

  it('rejects unordered or duplicate ids', async () => {
    await expect(
      migrate(
        new FakeDb(),
        [
          { id: 'b', up: [] },
          { id: 'a', up: [] },
        ],
        's',
      ),
    ).rejects.toThrow();
    await expect(
      migrate(
        new FakeDb(),
        [
          { id: 'a', up: [] },
          { id: 'a', up: [] },
        ],
        's',
      ),
    ).rejects.toThrow();
  });

  it('quotes identifiers', () => {
    expect(quoteIdent('a"b')).toBe('"a""b"');
  });
});

describe('StaffAuthGuard', () => {
  const me = (permissions: string[]) => ({
    ok: true,
    json: async () => ({
      data: {
        me: {
          id: '7',
          identifier: 'anna',
          channels: [{ code: '__default_channel__', permissions }],
        },
      },
    }),
  });
  const context = (headers: Record<string, string>, permission?: string) => {
    const req: { headers: Record<string, string>; staff?: unknown } = { headers };
    const handler = () => undefined;
    if (permission) Reflect.defineMetadata(PERMISSION_KEY, permission, handler);
    return {
      req,
      ctx: {
        getHandler: () => handler,
        getClass: () => class {},
        switchToHttp: () => ({ getRequest: () => req }),
      } as unknown as ExecutionContext,
    };
  };
  const guard = (fetchFn: ReturnType<typeof vi.fn>) =>
    new StaffAuthGuard(new Reflector(), {
      adminApiUrl: 'http://commerce/admin-api',
      channel: '__default_channel__',
      fetch: fetchFn as unknown as typeof fetch,
    });

  it('lets public routes through without asking commerce', async () => {
    const f = vi.fn();
    expect(await guard(f).canActivate(context({}).ctx)).toBe(true);
    expect(f).not.toHaveBeenCalled();
  });

  it('checks the permission with the forwarded session and caches it', async () => {
    const f = vi.fn().mockResolvedValue(me(['ReceiveStock']));
    const g = guard(f);
    const { ctx, req } = context({ cookie: 'session=abc' }, 'ReceiveStock');
    expect(await g.canActivate(ctx)).toBe(true);
    expect(req.staff).toMatchObject({ userId: '7' });
    expect(f.mock.calls[0]![1].headers).toMatchObject({ cookie: 'session=abc' });
    await g.canActivate(context({ cookie: 'session=abc' }, 'ReceiveStock').ctx);
    expect(f).toHaveBeenCalledOnce();
  });

  it('rejects missing sessions and permissions', async () => {
    await expect(guard(vi.fn()).canActivate(context({}, 'ReceiveStock').ctx)).rejects.toThrow(
      UnauthorizedException,
    );
    const anonymous = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ data: { me: null } }) });
    await expect(
      guard(anonymous).canActivate(context({ authorization: 'Bearer t' }, 'X').ctx),
    ).rejects.toThrow(UnauthorizedException);
    const f = vi.fn().mockResolvedValue(me(['ReadCatalog']));
    await expect(
      guard(f).canActivate(context({ authorization: 'Bearer t' }, 'ReceiveStock').ctx),
    ).rejects.toThrow(ForbiddenException);
    // Only Bearer tokens are forwarded.
    await expect(
      guard(vi.fn()).canActivate(context({ authorization: 'Basic x' }, 'X').ctx),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('asks commerce again after invalidate(), also for a check already running', async () => {
    let release: (v: unknown) => void = () => undefined;
    const f = vi
      .fn()
      .mockResolvedValueOnce(me(['ReceiveStock']))
      .mockImplementationOnce(() => new Promise((resolve) => (release = resolve)))
      .mockResolvedValue({ ok: true, json: async () => ({ data: { me: null } }) });
    const g = guard(f);
    const check = () => g.canActivate(context({ cookie: 'session=abc' }, 'ReceiveStock').ctx);
    await check();
    g.invalidate();
    // A check started before the sign-out must not refill the cache with the old session.
    const running = check();
    g.invalidate();
    release(me(['ReceiveStock']));
    await running;
    await expect(check()).rejects.toThrow(UnauthorizedException);
    expect(f).toHaveBeenCalledTimes(3);
  });

  it('accepts SuperAdmin for every permission', async () => {
    const f = vi.fn().mockResolvedValue(me(['SuperAdmin']));
    expect(
      await guard(f).canActivate(context({ cookie: 'session=1' }, 'ManagePurchasing').ctx),
    ).toBe(true);
  });
});

describe('ZodPipe', () => {
  it('validates and transforms', () => {
    const pipe = new ZodPipe(z.object({ n: z.coerce.number() }));
    expect(pipe.transform({ n: '3' })).toEqual({ n: 3 });
    expect(() => pipe.transform({ n: 'x' })).toThrow();
  });
});

describe('apiHardening', () => {
  const run = (method: string, contentType?: string) => {
    const headers = new Map<string, string>();
    const res = {
      setHeader: (k: string, v: string) => void headers.set(k, v),
      status: vi.fn(() => ({ json: vi.fn() })),
    };
    const next = vi.fn();
    apiHardening()({ method, headers: { 'content-type': contentType } }, res, next);
    return { headers, status: res.status, next };
  };

  it('lets JSON and reads through, never cached', () => {
    expect(run('POST', 'application/json; charset=utf-8').next).toHaveBeenCalled();
    const get = run('GET');
    expect(get.next).toHaveBeenCalled();
    expect(get.headers.get('Cache-Control')).toBe('no-store');
  });

  it('refuses changing requests that a cross-site form could send', () => {
    for (const type of [undefined, 'text/plain', 'application/x-www-form-urlencoded']) {
      const r = run('POST', type);
      expect(r.next).not.toHaveBeenCalled();
      expect(r.status).toHaveBeenCalledWith(415);
    }
  });
});

describe('staffCredentials', () => {
  it('forwards the bearer token and the Vendure session cookies only', () => {
    expect(
      staffCredentials({
        headers: {
          authorization: 'Bearer abc',
          cookie: 'zero7_pos_device=secret; session=s1; session.sig=s2; other=x',
        },
      }),
    ).toEqual({ authorization: 'Bearer abc', cookie: 'session=s1; session.sig=s2' });
    expect(staffCredentials({ headers: { cookie: 'zero7_pos_device=secret' } })).toBeUndefined();
  });
});
