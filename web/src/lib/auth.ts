/**
 * نواة المصادقة النقية — WebCrypto صرفة (آمنة للـedge/proxy بلا node:crypto).
 * تدعم جلسة المالك التقليدية (sub="owner") وجلسات المستخدمين متعددة الأدوار RBAC (sub="user:<id>").
 * مقفول افتراضيًا (G5): كل مسار /api محمي بالجلسة إلا /api/auth/* و /api/roadmap.
 */

export const SESSION_COOKIE = "sb_session";
export const COMPANY_COOKIE = "sb_company";
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const PBKDF2_ITERATIONS = 210_000;

export const ERP_ROLES = [
  "ADMIN",
  "CFO",
  "ACCOUNTANT",
  "CASHIER",
  "WAREHOUSE",
  "SALES",
  "PURCHASING",
  "AUDITOR",
  "LIMITED",
] as const;

export type ErpRole = (typeof ERP_ROLES)[number];

export type SessionPayload = {
  sub: string; // "owner" أو "user:<id>"
  iat: number;
  exp: number;
  jti: string;
  role?: ErpRole;
  uid?: string;
  cid?: string;
  bid?: string | null;
  wid?: string | null;
  uname?: string;
};

const enc = new TextEncoder();

function b64urlDecode(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function bytesToB64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const n = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < n; i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}

export async function hashPassword(password: string, iterations = PBKDF2_ITERATIONS): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, iterations);
  return `pbkdf2$sha256$${iterations}$${bytesToB64(salt)}$${bytesToB64(hash)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  try {
    const parts = stored.split("$");
    if (parts.length !== 5 || parts[0] !== "pbkdf2" || parts[1] !== "sha256") return false;
    const iterations = Number(parts[2]);
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > 10_000_000) return false;
    const salt = b64ToBytes(parts[3]);
    const expected = b64ToBytes(parts[4]);
    const actual = await pbkdf2(password, salt, iterations);
    if (actual.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) diff |= actual[i] ^ expected[i];
    return diff === 0;
  } catch {
    return false;
  }
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations },
    key,
    256,
  );
  return new Uint8Array(bits);
}

export type SignOptions = {
  nowMs?: number;
  ttlMs?: number;
  sub?: string;
  role?: ErpRole;
  uid?: string;
  cid?: string;
  bid?: string | null;
  wid?: string | null;
  uname?: string;
};

export async function signSession(
  secret: string,
  opts: SignOptions = {},
): Promise<{ token: string; payload: SessionPayload }> {
  const nowMs = opts.nowMs ?? Date.now();
  const ttlMs = opts.ttlMs ?? SESSION_TTL_MS;
  const payload: SessionPayload = {
    sub: opts.sub ?? "owner",
    iat: nowMs,
    exp: nowMs + ttlMs,
    jti: crypto.randomUUID(),
    ...(opts.role ? { role: opts.role } : {}),
    ...(opts.uid ? { uid: opts.uid } : {}),
    ...(opts.cid ? { cid: opts.cid } : {}),
    ...(opts.bid !== undefined ? { bid: opts.bid } : {}),
    ...(opts.wid !== undefined ? { wid: opts.wid } : {}),
    ...(opts.uname ? { uname: opts.uname } : {}),
  };
  const body = b64urlEncode(enc.encode(JSON.stringify(payload)));
  const sig = b64urlEncode(await hmac(secret, body));
  return { token: `${body}.${sig}`, payload };
}

function isValidSubject(sub: unknown): sub is string {
  return typeof sub === "string" && (sub === "owner" || (sub.startsWith("user:") && sub.length > 5));
}

export async function verifySession(
  token: string,
  secret: string,
  nowMs = Date.now(),
): Promise<SessionPayload | null> {
  try {
    const segs = token.split(".");
    if (segs.length !== 2) return null;
    const [body, sig] = segs;
    if (!body || !sig) return null;
    const expected = await hmac(secret, body);
    const given = b64urlDecode(sig);
    if (given.length !== expected.length) return null;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) diff |= expected[i] ^ given[i];
    if (diff !== 0) return null;
    const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(body))) as SessionPayload;
    if (!isValidSubject(payload.sub)) return null;
    if (typeof payload.exp !== "number" || payload.exp <= nowMs) return null;
    if (typeof payload.iat !== "number" || typeof payload.jti !== "string") return null;
    if (payload.role && !ERP_ROLES.includes(payload.role)) return null;
    return payload;
  } catch {
    return null;
  }
}

async function hmac(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

export function isWriteMethod(method: string): boolean {
  return method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";
}

/** القراءة العامة الوحيدة المسموحة — بيانات خارطة الطريق (لا شيء مالي). */
export function isPublicRead(pathname: string): boolean {
  return pathname === "/api/roadmap";
}

/** نطاق المصادقة — الباب الوحيد لإصدار/فحص/إنهاء الجلسة. */
export function isAuthNamespace(pathname: string): boolean {
  return pathname === "/api/auth" || pathname.startsWith("/api/auth/");
}

/**
 * قراءات البيانات المالية والتشغيلية — مقفولة افتراضيًا لكل مسار تحت /api/
 * عدا /api/roadmap العامة ونطاق /api/auth/*.
 */
export function isFinancialRead(pathname: string): boolean {
  if (!pathname.startsWith("/api/")) return false;
  if (isPublicRead(pathname) || isAuthNamespace(pathname)) return false;
  return true;
}

export function assertSameOrigin(
  origin: string | null | undefined,
  allowedHosts: string | string[],
): boolean | null {
  if (!origin) return null;
  const hosts = Array.isArray(allowedHosts) ? allowedHosts : [allowedHosts];
  try {
    return hosts.includes(new URL(origin).host);
  } catch {
    return false;
  }
}

export type RateLimitOptions = { windowMs: number; max: number };
export type RateLimitResult = { ok: boolean; remaining: number; retryAfterSec: number };

export type RateLimiter = {
  hit(key: string, nowMs?: number): RateLimitResult;
  reset(): void;
};

export function createRateLimiter(opts: RateLimitOptions): RateLimiter {
  const hits = new Map<string, number[]>();
  return {
    hit(key, nowMs = Date.now()) {
      const windowStart = nowMs - opts.windowMs;
      const arr = (hits.get(key) ?? []).filter((t) => t > windowStart);
      if (arr.length >= opts.max) {
        const oldest = arr[0]!;
        hits.set(key, arr);
        return {
          ok: false,
          remaining: 0,
          retryAfterSec: Math.max(1, Math.ceil((oldest + opts.windowMs - nowMs) / 1000)),
        };
      }
      arr.push(nowMs);
      hits.set(key, arr);
      return { ok: true, remaining: opts.max - arr.length, retryAfterSec: 0 };
    },
    reset() {
      hits.clear();
    },
  };
}
