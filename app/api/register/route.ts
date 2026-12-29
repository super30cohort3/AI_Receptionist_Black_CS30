import { isIP } from "node:net";
import { createClient } from "@supabase/supabase-js";
import { createHmac } from "node:crypto";
import { sections } from "@/lib.fields";
import { guardJson, noStoreHeaders } from "@/lib/http-server";

const main = [
  "full_name",
  "business_name",
  "mobile",
  "email",
  "category",
  "city",
  "language",
];

const respond = (body: object, status = 200) =>
  Response.json(body, { status, headers: noStoreHeaders });

export async function POST(req: Request) {
  const bad = await guardJson(req, 32 * 1024);
  if (bad) return bad;

  const {
    SUPABASE_URL: url,
    SUPABASE_SERVICE_ROLE_KEY: key,
    RATE_LIMIT_SECRET,
    OTP_HMAC_SECRET,
  } = process.env;
  // Prefer a separate rate-limit key; fall back to the existing OTP secret.
  const rateSecret = RATE_LIMIT_SECRET || OTP_HMAC_SECRET;

  if (!url || !key || !rateSecret || rateSecret.length < 32) {
    return respond({ error: "Registration is not set up yet." }, 503);
  }

  const header =
    process.env.VERCEL === "1" || process.env.VERCEL_ENV
      ? "x-vercel-forwarded-for"
      : process.env.RENDER === "true"
        ? "x-forwarded-for"
        : "";
  const forwarded =
    process.env.NODE_ENV !== "production"
      ? "local-development"
      : header
        ? req.headers.get(header)?.split(",")[0]?.trim()
        : "";
  const ip =
    forwarded && (forwarded === "local-development" || isIP(forwarded))
      ? forwarded
      : "";

  if (!ip) {
    return respond({ error: "Could not verify request origin." }, 503);
  }

  const ipHash = createHmac("sha256", rateSecret).update(ip).digest("hex");

  const db = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: allowed, error: limitError } = await db.rpc(
    "consume_registration_rate_limit",
    { p_ip_hash: ipHash }
  );

  if (limitError) {
    console.error("Registration rate limit error", limitError.code);
    return respond({ error: "Registration is temporarily unavailable." }, 503);
  }

  if (allowed !== true) {
    return respond({ error: "Too many attempts. Please try again later." }, 429);
  }

  const body = await req.json().catch(() => null);
  const get = (k: string) =>
    String(body?.[k] ?? "").trim().slice(0, k === "notes" ? 1000 : 200);

  const fields = sections.flatMap(([, f]) => f);

  if (
    fields.some((f) => !f.optional && !get(f.name)) ||
    !get("services") ||
    !/^[6-9]\d{9}$/.test(get("mobile")) ||
    !/^\S+@\S+\.\S+$/.test(get("email")) ||
    !/^[1-9]\d{5}$/.test(get("pin"))
  ) {
    return respond({ error: "Please check your details." }, 400);
  }

  const row = Object.fromEntries(main.map((k) => [k, get(k)]));

  const details = Object.fromEntries(
    [...fields.map((f) => f.name), "services", "notes"]
      .filter((k) => !main.includes(k))
      .map((k) => [k, get(k)])
  );

  const { error } = await db
    .from("registrations")
    .insert({ ...row, details });

  if (error) {
    console.error("Registration insert error", error.code);
    return respond({ error: "Could not save. Please try again." }, 500);
  }

  return respond({ ok: true });
}