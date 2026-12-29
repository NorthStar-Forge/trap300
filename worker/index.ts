// Cloudflare Worker Unified API for trap300.northstarforge.dev
// Isolated completely from northstarforge.dev (separate subdomain, Worker, D1, R2, cookies).
// Implements:
// - Hardened Master Account auth (node:crypto scrypt + pepper + timingSafeEqual + brute-force lockout)
// - Server-authoritative 15-min/day active driving playtime ledger (never interrupts mid-run!)
// - Paddle Merchant-of-Record full-page hosted checkout redirect & HMAC webhook handler
// - Deterministic run recording & global leaderboard API

import { scryptSync, timingSafeEqual, createHash, createHmac, randomBytes } from 'node:crypto';

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean }>;
}
interface D1Database {
  prepare(query: string): D1PreparedStatement;
}
interface Fetcher {
  fetch(req: Request): Promise<Response>;
}

export interface Env {
  ASSETS: Fetcher;
  DB?: D1Database;
  ENVIRONMENT?: string; // 'development' ONLY in local gitignored .dev.vars
  PAYWALL_ENABLED?: string; // 'false' while in development; flip to 'true' at commercial launch!
  FREE_DAILY_SECONDS?: string;
  MASTER_PASSPHRASE_HASH?: string; // format: "saltHex:scryptKeyHex" (set via `wrangler secret put`)
  MASTER_DEV_PASSPHRASE?: string;  // ONLY in local gitignored .dev.vars for local testing!
  MASTER_PEPPER?: string;
  SESSION_SIGNING_KEY?: string;
  PADDLE_API_KEY?: string;
  PADDLE_WEBHOOK_SECRET?: string;
  PADDLE_PRICE_MONTHLY?: string;
  PADDLE_PRICE_ANNUAL?: string;
  PADDLE_PRICE_FOUNDER?: string;
}

const SESSION_COOKIE_PROD = '__Host-t300_session';
const GUEST_COOKIE_PROD = '__Host-t300_guest';
const SESSION_COOKIE_DEV = 't300_session';
const GUEST_COOKIE_DEV = 't300_guest';

function json(data: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

function sha256Hex(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

function parseCookies(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  const header = req.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

function isLocalDev(req: Request, env: Env): boolean {
  const host = new URL(req.url).hostname;
  return env.ENVIRONMENT === 'development' && (host === 'localhost' || host === '127.0.0.1');
}

function cookieNames(req: Request) {
  const https = new URL(req.url).protocol === 'https:';
  return {
    session: https ? SESSION_COOKIE_PROD : SESSION_COOKIE_DEV,
    guest: https ? GUEST_COOKIE_PROD : GUEST_COOKIE_DEV,
    secureAttr: https ? '; Secure' : '',
  };
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function nextUtcMidnightIso(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0)).toISOString();
}

function verifyMasterPassphrase(passphrase: string, env: Env, localDev: boolean): boolean {
  // 1. Production / Staging path: scrypt(passphrase + pepper, salt) vs Wrangler Secret hash
  if (env.MASTER_PASSPHRASE_HASH && env.MASTER_PASSPHRASE_HASH.includes(':')) {
    const [saltHex, expectedHex] = env.MASTER_PASSPHRASE_HASH.split(':');
    const pepper = env.MASTER_PEPPER ?? '';
    const derived = scryptSync(`${passphrase}${pepper}`, Buffer.from(saltHex, 'hex'), 32, { N: 16384, r: 8, p: 1 });
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return timingSafeEqual(derived, expected);
  }
  // 2. Local dev fallback ONLY when ENVIRONMENT=development on localhost (from gitignored .dev.vars)
  if (localDev && env.MASTER_DEV_PASSPHRASE) {
    const a = Buffer.from(sha256Hex(passphrase), 'hex');
    const b = Buffer.from(sha256Hex(env.MASTER_DEV_PASSPHRASE), 'hex');
    return timingSafeEqual(a, b);
  }
  return false;
}

async function resolveSession(req: Request, env: Env): Promise<{
  subjectId: string;
  userId: string | null;
  role: 'guest' | 'player' | 'pro' | 'master';
  email: string | null;
  unlimited: boolean;
  setCookieHeader?: string;
}> {
  const localDev = isLocalDev(req, env);
  const cNames = cookieNames(req);
  const cookies = parseCookies(req);
  const rawSession = cookies[cNames.session];

  if (rawSession && env.DB) {
    const hash = sha256Hex(rawSession);
    const row = await env.DB.prepare(
      `SELECT s.user_id, s.role, s.expires_at, u.email, u.sub_status
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.id = ? AND s.expires_at > ?`,
    )
      .bind(hash, Math.floor(Date.now() / 1000))
      .first<{ user_id: string; role: string; email: string | null; sub_status: string }>();

    if (row) {
      const isPro = row.sub_status === 'active' || row.sub_status === 'lifetime';
      const role = row.role === 'master' ? 'master' : isPro ? 'pro' : 'player';
      return {
        subjectId: `u:${row.user_id}`,
        userId: row.user_id,
        role,
        email: row.email,
        unlimited: role === 'master' || role === 'pro',
      };
    }
  }

  // Signed stateless master cookie fallback when D1 isn't bound yet
  if (rawSession && rawSession.startsWith('m.') && env.SESSION_SIGNING_KEY) {
    const [, expStr, sig] = rawSession.split('.');
    const exp = Number(expStr);
    const expected = createHmac('sha256', env.SESSION_SIGNING_KEY).update(`master:${expStr}`).digest('hex');
    if (exp > Date.now() / 1000 && sig && sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
      return {
        subjectId: 'u:master',
        userId: 'master',
        role: 'master',
        email: 'master@northstarforge.dev',
        unlimited: true,
      };
    }
  }

  if (localDev) {
    return {
      subjectId: 'u:local-dev',
      userId: 'local-dev',
      role: 'master',
      email: 'dev@northstarforge.dev',
      unlimited: true,
    };
  }

  // Anonymous guest session (zero-friction instant play!)
  let guestId = cookies[cNames.guest];
  let setCookieHeader: string | undefined;
  if (!guestId || guestId.length < 16) {
    guestId = randomBytes(16).toString('hex');
    setCookieHeader = `${cNames.guest}=${guestId}; HttpOnly${cNames.secureAttr}; SameSite=Lax; Path=/; Max-Age=2592000`;
  }
  return {
    subjectId: `g:${guestId}`,
    userId: null,
    role: 'guest',
    email: null,
    unlimited: false,
    setCookieHeader,
  };
}

async function getRemainingSeconds(env: Env, subjectId: string): Promise<{ dailyLimitSec: number; remainingSec: number }> {
  const dailyLimitSec = Number(env.FREE_DAILY_SECONDS ?? 900);
  if (!env.DB) return { dailyLimitSec, remainingSec: dailyLimitSec };
  const row = await env.DB.prepare(
    `SELECT seconds_used FROM daily_playtime WHERE subject_id = ? AND utc_day = ?`,
  )
    .bind(subjectId, todayUtc())
    .first<{ seconds_used: number }>();
  const used = row?.seconds_used ?? 0;
  return { dailyLimitSec, remainingSec: Math.max(0, dailyLimitSec - used) };
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) {
      return env.ASSETS.fetch(req);
    }

    const localDev = isLocalDev(req, env);
    const paywallEnabled = env.PAYWALL_ENABLED === 'true';
    const cNames = cookieNames(req);

    // --- GET /api/auth/me ---
    if (url.pathname === '/api/auth/me' && req.method === 'GET') {
      const sess = await resolveSession(req, env);
      const quota = await getRemainingSeconds(env, sess.subjectId);
      const hdrs: Record<string, string> = {};
      if (sess.setCookieHeader) hdrs['Set-Cookie'] = sess.setCookieHeader;
      const unlimited = !paywallEnabled || sess.unlimited;
      return json(
        {
          role: sess.role,
          paywallEnabled,
          unlimited,
          email: sess.email,
          dailyLimitSec: quota.dailyLimitSec,
          remainingSec: unlimited ? quota.dailyLimitSec : quota.remainingSec,
          resetAtUtc: nextUtcMidnightIso(),
        },
        200,
        hdrs,
      );
    }

    // --- POST /api/auth/master (Hardened scrypt + lockout) ---
    if (url.pathname === '/api/auth/master' && req.method === 'POST') {
      const ip = req.headers.get('cf-connecting-ip') || '127.0.0.1';
      const ipHash = sha256Hex(`${ip}:${todayUtc()}`);
      const nowSec = Math.floor(Date.now() / 1000);

      // Exponential lockout check on failed attempts in last 15 minutes
      if (env.DB) {
        const fails = await env.DB.prepare(
          `SELECT COUNT(*) as cnt FROM audit_log WHERE event = 'master_login_fail' AND ip_hash = ? AND created_at > ?`,
        )
          .bind(ipHash, nowSec - 900)
          .first<{ cnt: number }>();
        if ((fails?.cnt ?? 0) >= 5) {
          return json({ error: 'Too many attempts. Locked for 15 minutes.' }, 429);
        }
      }

      const body = (await req.json().catch(() => ({}))) as { passphrase?: string };
      const pass = typeof body.passphrase === 'string' ? body.passphrase : '';
      const valid = pass.length > 0 && verifyMasterPassphrase(pass, env, localDev);

      if (!valid) {
        if (env.DB) {
          await env.DB.prepare(`INSERT INTO audit_log (event, actor, ip_hash, created_at) VALUES ('master_login_fail', 'unknown', ?, ?)`)
            .bind(ipHash, nowSec)
            .run();
        }
        return json({ error: 'Invalid master passphrase.' }, 401);
      }

      // Issue revocable HttpOnly session cookie (24h TTL)
      const expiresAt = nowSec + 86400;
      let cookieVal: string;
      if (env.DB) {
        const rawTok = randomBytes(32).toString('hex');
        const tokHash = sha256Hex(rawTok);
        await env.DB.prepare(
          `INSERT OR IGNORE INTO users (id, email, display_name, role, sub_status, created_at)
           VALUES ('master', 'master@northstarforge.dev', 'Master', 'master', 'lifetime', ?)`,
        )
          .bind(nowSec)
          .run();
        await env.DB.prepare(
          `INSERT INTO sessions (id, user_id, role, expires_at, created_at) VALUES (?, 'master', 'master', ?, ?)`,
        )
          .bind(tokHash, expiresAt, nowSec)
          .run();
        await env.DB.prepare(`INSERT INTO audit_log (event, actor, ip_hash, created_at) VALUES ('master_login_ok', 'master', ?, ?)`)
          .bind(ipHash, nowSec)
          .run();
        cookieVal = rawTok;
      } else {
        const sigKey = env.SESSION_SIGNING_KEY || 'dev-local-ephemeral';
        const sig = createHmac('sha256', sigKey).update(`master:${expiresAt}`).digest('hex');
        cookieVal = `m.${expiresAt}.${sig}`;
      }

      return json(
        { ok: true, role: 'master', unlimited: true, email: 'master@northstarforge.dev' },
        200,
        {
          'Set-Cookie': `${cNames.session}=${cookieVal}; HttpOnly${cNames.secureAttr}; SameSite=Lax; Path=/; Max-Age=86400`,
        },
      );
    }

    // --- POST /api/auth/logout ---
    if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
      const cookies = parseCookies(req);
      const rawSession = cookies[cNames.session];
      if (rawSession && env.DB) {
        await env.DB.prepare(`DELETE FROM sessions WHERE id = ?`).bind(sha256Hex(rawSession)).run();
      }
      return json(
        { ok: true },
        200,
        { 'Set-Cookie': `${cNames.session}=; HttpOnly${cNames.secureAttr}; SameSite=Lax; Path=/; Max-Age=0` },
      );
    }

    // --- POST /api/run/start (Server-authoritative daily quota check) ---
    if (url.pathname === '/api/run/start' && req.method === 'POST') {
      const sess = await resolveSession(req, env);
      const quota = await getRemainingSeconds(env, sess.subjectId);
      const hdrs: Record<string, string> = {};
      if (sess.setCookieHeader) hdrs['Set-Cookie'] = sess.setCookieHeader;

      if (paywallEnabled && !sess.unlimited && quota.remainingSec <= 0) {
        return json({ error: 'Daily free limit reached', reason: 'DAILY_LIMIT', resetAtUtc: nextUtcMidnightIso() }, 402, hdrs);
      }

      const runId = randomBytes(12).toString('hex');
      const nowSec = Math.floor(Date.now() / 1000);
      if (env.DB && !sess.unlimited) {
        await env.DB.prepare(
          `INSERT INTO daily_playtime (subject_id, utc_day, seconds_used, active_run_id, last_heartbeat_at)
           VALUES (?, ?, 0, ?, ?)
           ON CONFLICT(subject_id, utc_day) DO UPDATE SET active_run_id = excluded.active_run_id, last_heartbeat_at = excluded.last_heartbeat_at`,
        )
          .bind(sess.subjectId, todayUtc(), runId, nowSec)
          .run();
      }
      return json({ runId, unlimited: sess.unlimited, remainingSec: quota.remainingSec }, 200, hdrs);
    }

    // --- POST /api/playtime/heartbeat (Server-computed delta; NEVER cuts off mid-run) ---
    if (url.pathname === '/api/playtime/heartbeat' && req.method === 'POST') {
      const sess = await resolveSession(req, env);
      const dailyLimitSec = Number(env.FREE_DAILY_SECONDS ?? 900);
      if (sess.unlimited || !env.DB) {
        return json({ remainingSec: dailyLimitSec, graceActive: false });
      }
      const nowSec = Math.floor(Date.now() / 1000);
      const day = todayUtc();
      const row = await env.DB.prepare(
        `SELECT seconds_used, last_heartbeat_at FROM daily_playtime WHERE subject_id = ? AND utc_day = ?`,
      )
        .bind(sess.subjectId, day)
        .first<{ seconds_used: number; last_heartbeat_at: number | null }>();
      const delta = row?.last_heartbeat_at ? Math.min(45, Math.max(0, nowSec - row.last_heartbeat_at)) : 30;
      const nextUsed = Math.min(dailyLimitSec, (row?.seconds_used ?? 0) + delta);
      await env.DB.prepare(
        `INSERT INTO daily_playtime (subject_id, utc_day, seconds_used, last_heartbeat_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(subject_id, utc_day) DO UPDATE SET seconds_used = excluded.seconds_used, last_heartbeat_at = excluded.last_heartbeat_at`,
      )
        .bind(sess.subjectId, day, nextUsed, nowSec)
        .run();
      const remainingSec = Math.max(0, dailyLimitSec - nextUsed);
      return json({ remainingSec, graceActive: remainingSec <= 0 });
    }

    // --- POST /api/run/complete ---
    if (url.pathname === '/api/run/complete' && req.method === 'POST') {
      const sess = await resolveSession(req, env);
      const payload = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const nowSec = Math.floor(Date.now() / 1000);
      const dailyLimitSec = Number(env.FREE_DAILY_SECONDS ?? 900);
      let remainingSec = dailyLimitSec;

      if (env.DB) {
        if (!sess.unlimited) {
          const day = todayUtc();
          const row = await env.DB.prepare(
            `SELECT seconds_used, last_heartbeat_at FROM daily_playtime WHERE subject_id = ? AND utc_day = ?`,
          )
            .bind(sess.subjectId, day)
            .first<{ seconds_used: number; last_heartbeat_at: number | null }>();
          const delta = row?.last_heartbeat_at ? Math.min(45, Math.max(5, nowSec - row.last_heartbeat_at)) : 10;
          const nextUsed = Math.min(dailyLimitSec, (row?.seconds_used ?? 0) + delta);
          await env.DB.prepare(
            `UPDATE daily_playtime SET seconds_used = ?, active_run_id = NULL, last_heartbeat_at = NULL WHERE subject_id = ? AND utc_day = ?`,
          )
            .bind(nextUsed, sess.subjectId, day)
            .run();
          remainingSec = Math.max(0, dailyLimitSec - nextUsed);
        }

        // Save deterministic run summary
        await env.DB.prepare(
          `INSERT INTO runs (id, user_id, vehicle_id, biome_id, tier_id, mode, seed, sim_version, verdict, radar_kmh, impact_energy_j, stop_margin_m, is_ranked, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, '3.0.0-braking', ?, ?, ?, ?, ?, ?)`,
        )
          .bind(
            randomBytes(10).toString('hex'),
            sess.userId,
            String(payload.vehicleId ?? 'unknown'),
            String(payload.biomeId ?? 'shield'),
            Number(payload.tierId ?? 300),
            String(payload.mode ?? 'breakthrough'),
            Number(payload.seed ?? 0),
            String(payload.verdict ?? 'DNF'),
            payload.radarKmh ?? null,
            payload.impactEnergyJ ?? null,
            payload.stopMarginM ?? null,
            sess.role === 'master' ? 0 : 1,
            nowSec,
          )
          .run();
      }
      return json({ ok: true, remainingSec });
    }

    // --- GET /api/leaderboard ---
    if (url.pathname === '/api/leaderboard' && req.method === 'GET') {
      if (!env.DB) return json({ entries: [] });
      const tier = Number(url.searchParams.get('tier') ?? 300);
      const mode = url.searchParams.get('mode') ?? 'breakthrough';
      const { results } = await env.DB.prepare(
        `SELECT vehicle_id, biome_id, verdict, radar_kmh, impact_energy_j, stop_margin_m, seed, created_at
         FROM runs WHERE tier_id = ? AND mode = ? AND is_ranked = 1
         ORDER BY radar_kmh DESC LIMIT 20`,
      )
        .bind(tier, mode)
        .all();
      return json({ entries: results });
    }

    // --- POST /api/billing/checkout (Paddle Merchant-of-Record Hosted Redirect) ---
    if (url.pathname === '/api/billing/checkout' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as { plan?: string };
      const priceId =
        body.plan === 'pro_annual'
          ? env.PADDLE_PRICE_ANNUAL
          : body.plan === 'founder_forever'
            ? env.PADDLE_PRICE_FOUNDER
            : env.PADDLE_PRICE_MONTHLY;

      if (!env.PADDLE_API_KEY || !priceId) {
        return json({ error: 'Paddle billing keys not yet configured in Cloudflare secrets.' }, 503);
      }

      const paddleRes = await fetch('https://api.paddle.com/transactions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.PADDLE_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          items: [{ price_id: priceId, quantity: 1 }],
          checkout: { url: `${url.origin}/?billing=success` },
        }),
      });
      const data = (await paddleRes.json()) as { data?: { checkout?: { url?: string } } };
      const checkoutUrl = data?.data?.checkout?.url;
      if (!checkoutUrl) return json({ error: 'Unable to create Paddle checkout session' }, 502);
      return json({ checkoutUrl });
    }

    // --- POST /api/billing/webhook/paddle (HMAC-SHA256 verified) ---
    if (url.pathname === '/api/billing/webhook/paddle' && req.method === 'POST') {
      if (!env.PADDLE_WEBHOOK_SECRET) return json({ error: 'Webhook secret missing' }, 503);
      const rawBody = await req.text();
      const sigHeader = req.headers.get('paddle-signature') || '';
      const parts = Object.fromEntries(sigHeader.split(';').map((p) => p.split('=')));
      if (!parts.ts || !parts.h1) return json({ error: 'Invalid signature header' }, 400);
      const expected = createHmac('sha256', env.PADDLE_WEBHOOK_SECRET).update(`${parts.ts}:${rawBody}`).digest('hex');
      if (expected.length !== parts.h1.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(parts.h1))) {
        return json({ error: 'Signature mismatch' }, 401);
      }
      const evt = JSON.parse(rawBody) as { event_type?: string; data?: { customer_id?: string; status?: string } };
      if (env.DB && evt.data?.customer_id) {
        const status = evt.event_type === 'transaction.completed' ? 'lifetime' : evt.data.status === 'active' ? 'active' : 'canceled';
        await env.DB.prepare(`UPDATE users SET sub_status = ? WHERE sub_provider_id = ?`)
          .bind(status, evt.data.customer_id)
          .run();
      }
      return json({ received: true });
    }

    return json({ error: 'Not found' }, 404);
  },
};
