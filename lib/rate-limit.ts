// Server-only distributed rate limiting. Uses a Supabase table through the
// service role key, so it works across serverless instances. Never import from
// a client component.
import { createHmac } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const jsonError = (status: number, error: string, extraHeaders: Record<string, string> = {}) =>
  Response.json({ error }, {
    status,
    headers: { "Cache-Control": "private, no-store, max-age=0, must-revalidate", ...extraHeaders },
  });

// Forwarded IP headers are trusted only behind known infrastructure.
export function requestIp(req: Request): string {
  if (process.env.VERCEL === "1" || process.env.VERCEL_ENV) {
    const ip = req.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
    return ip || "unknown";
  }
  if (process.env.NODE_ENV !== "production") return "local-development";
  if (process.env.TRUST_PROXY === "1") {
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    return ip || "unknown";
  }
  // No trusted proxy header: use one shared bucket instead of a spoofable value.
  return "unknown";
}

const limiterSecret = () =>
  process.env.RATE_LIMIT_SECRET || process.env.OTP_HMAC_SECRET || process.env.CRON_SECRET || "";

// HMAC hides the IP address, phone number, or token in the rate-limit store.
export function keyHash(secret: string, value: string) {
  return createHmac("sha256", secret).update(value).digest("hex");
}

export type LimitResult = { allowed: boolean; unavailable?: "not_configured" | "error" };

export async function checkRateLimit(
  action: string,
  identifier: string,
  limit: number,
  windowSeconds = 60,
): Promise<LimitResult> {
  const secret = limiterSecret();
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret || secret.length < 16 || !url || !key) {
    console.error("Rate limiter is not configured", action);
    return { allowed: true, unavailable: "not_configured" };
  }
  try {
    const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await db.rpc("consume_rate_limit", {
      p_key_hash: keyHash(secret, identifier),
      p_action: action,
      p_limit: limit,
      p_window_seconds: windowSeconds,
    });
    if (error || typeof data !== "boolean") {
      console.error("Rate limit store error", action, error?.code ?? "no result");
      return { allowed: true, unavailable: "error" };
    }
    return { allowed: data };
  } catch {
    console.error("Rate limit store unavailable", action);
    return { allowed: true, unavailable: "error" };
  }
}

// Returns a 429 (or 503 when a required limiter is broken in production), or null.
export async function enforceRateLimit(
  req: Request,
  action: string,
  limit: number,
  opts: { windowSeconds?: number; failClosed?: boolean; identifier?: string } = {},
): Promise<Response | null> {
  const windowSeconds = opts.windowSeconds ?? 60;
  const ip = `ip:${requestIp(req)}`;
  const identifier = opts.identifier ?? ip;
  // Staff and Nixi keys come from an unchecked header, so a new fake token
  // would get a new allowance. Limit the IP first.
  let result: LimitResult = { allowed: true };
  if (/^(staff|nixi):/.test(identifier)) {
    result = await checkRateLimit(`${action}:ip`, ip, limit * 2, windowSeconds);
  }
  if (result.allowed) result = await checkRateLimit(action, identifier, limit, windowSeconds);
  if (!result.allowed) {
    return jsonError(429, "Too many requests. Please try again shortly.", {
      "Retry-After": String(windowSeconds),
    });
  }
  if (result.unavailable && opts.failClosed && process.env.NODE_ENV === "production") {
    return jsonError(503, "This service is temporarily unavailable. Please try again shortly.");
  }
  return null;
}
