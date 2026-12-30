import { createClient } from "@supabase/supabase-js";
import { guardJson, jsonError } from "@/lib/http-server";
import { enforceRateLimit } from "@/lib/rate-limit";
import {
  chatWithAdminNixi, isPeriodName, loadAdminClinic, readAdminMessages,
  type PeriodName,
} from "@/lib/nixi-admin";

export const runtime = "nodejs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bearer = (req: Request) => req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];

// Admin-only operations assistant. Runs every query as the signed-in user with
// the public anon key, so RLS and the database functions enforce owner/admin access.
export async function POST(req: Request) {
  const bad = await guardJson(req, 16 * 1024);
  if (bad) return bad;

  const token = bearer(req);
  const limited = await enforceRateLimit(req, "admin:nixi", 30, {
    windowSeconds: 60, failClosed: true,
    identifier: `staff:admin:${token ?? "anonymous"}`,
  });
  if (limited) return limited;
  if (!token) return jsonError(401, "Sign in required.");

  const { SUPABASE_URL: url, SUPABASE_ANON_KEY: anonKey, GROQ_API_KEY } = process.env;
  if (!url || !anonKey || !GROQ_API_KEY) {
    console.error("Nixi admin assistant is not configured:",
      [!url && "SUPABASE_URL", !anonKey && "SUPABASE_ANON_KEY", !GROQ_API_KEY && "GROQ_API_KEY"]
        .filter(Boolean).join(", "));
    return jsonError(503, "The admin assistant is not set up yet.");
  }

  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  const clinicId = typeof body?.clinicId === "string" ? body.clinicId.trim() : "";
  if (!clinicId || !UUID.test(clinicId)) return jsonError(400, "Please check the request details.");
  const messages = readAdminMessages(body?.messages);
  if (!messages) return jsonError(400, "Please send a shorter or newer message.");
  const context = (body?.context as { period?: unknown } | undefined)?.period;
  const defaultPeriod: PeriodName | undefined = isPeriodName(context) ? context : undefined;

  const db = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data: auth, error: authError } = await db.auth.getUser(token);
  if (authError || !auth.user) return jsonError(401, "Sign in required.");

  const access = await loadAdminClinic(db, clinicId);
  if ("error" in access) return jsonError(access.status, access.error);

  const model = process.env.GROQ_MODEL?.trim();
  const result = await chatWithAdminNixi(messages, {
    db, clinic: access.clinic, apiKey: GROQ_API_KEY,
    models: model ? [model] : undefined, defaultPeriod,
  });
  if ("reply" in result) {
    return Response.json(result, {
      headers: { "Cache-Control": "private, no-store, max-age=0, must-revalidate" },
    });
  }
  return result.problem === "busy"
    ? jsonError(429, "Nixi is handling a lot of questions right now. Please wait a minute and try again.")
    : jsonError(502, "Nixi could not answer that right now. Please try again.");
}
