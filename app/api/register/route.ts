import { isIP } from "node:net";
import { createClient } from "@supabase/supabase-js";
import { createHmac } from "node:crypto";
import { sections } from "@/lib.fields";

const main = [
  "full_name",
  "business_name",
  "mobile",
  "email",
  "category",
  "city",
  "language",
];

export async function POST(req: Request) {
  const {
    SUPABASE_URL: url,
    SUPABASE_SERVICE_ROLE_KEY: key,
    OTP_HMAC_SECRET: rateSecret,
  } = process.env;

  if (!url || !key || !rateSecret || rateSecret.length < 32) {
    return Response.json(
      { error: "Registration is not set up yet." },
      { status: 503 }
    );
  }

const forwardedIp =
  process.env.VERCEL === "1"
    ? req.headers
        .get("x-vercel-forwarded-for")
        ?.split(",")[0]
        ?.trim()
    : process.env.NODE_ENV !== "production"
      ? "local-development"
      : req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();

const ip = forwardedIp && isIP(forwardedIp) ? forwardedIp : "";

if (!ip) {
  return Response.json(
    { error: "Could not verify request origin." },
    { status: 503 }
  );
}

  const ipHash = createHmac("sha256", rateSecret)
    .update(ip)
    .digest("hex");

  const db = createClient(url, key);

  const { data: allowed, error: limitError } = await db.rpc(
    "consume_registration_rate_limit",
    { p_ip_hash: ipHash }
  );

  if (limitError) {
    return Response.json(
      { error: "Registration is temporarily unavailable." },
      { status: 503 }
    );
  }

  if (allowed !== true) {
    return Response.json(
      { error: "Too many attempts. Please try again later." },
      { status: 429 }
    );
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
    return Response.json(
      { error: "Please check your details." },
      { status: 400 }
    );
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
    return Response.json(
      { error: "Could not save. Please try again." },
      { status: 500 }
    );
  }

  return Response.json({ ok: true });
}
