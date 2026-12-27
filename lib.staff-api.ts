// Server-only logic for signed-in clinic staff. Never import from a client component.
import { createClient } from "@supabase/supabase-js";
import { confirmCheck, invalid, reply, startCheck, str, UUID, type Deps } from "@/lib.nixi-api";

const bearer = (req: Request) => req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
const signIn = () => reply(401, { error: "Sign in required." });
const unavailable = () => reply(503, { error: "Booking is not set up yet." });

// Verifies the login with Supabase Auth, then the role in this clinic.
async function gate(req: Request, deps: Deps) {
  if (!deps.db) return unavailable();
  const token = bearer(req);
  if (!token) return signIn();
  const { data, error } = await deps.db.auth.getUser(token);
  if (error || !data.user) return signIn();
  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  const clinicId = str(body?.clinicId);
  if (!body || !UUID.test(clinicId)) return invalid();
  const member = await deps.db.from("memberships").select("role")
    .eq("clinic_id", clinicId).eq("user_id", data.user.id).maybeSingle();
  if (member.error) return reply(500, { error: "Could not check access." });
  if (!member.data || !["owner", "admin", "receptionist"].includes(member.data.role))
    return reply(403, { error: "You cannot do this for this clinic." });
  return { db: deps.db, body };
}

export async function staffStartIdentity(req: Request, deps: Deps) {
  const input = await gate(req, deps);
  return input instanceof Response ? input : startCheck(input.db, input.body, deps);
}

export async function staffConfirmIdentity(req: Request, deps: Deps) {
  const input = await gate(req, deps);
  return input instanceof Response ? input : confirmCheck(input.db, input.body, deps);
}

// Runs as the signed-in user, so RLS and the database functions decide access.
// Uses the public anon key, never the service-role key.
function asUser(token: string) {
  const { SUPABASE_URL: url, SUPABASE_ANON_KEY: key } = process.env;
  return url && key ? createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  }) : null;
}

const failed = (error: { code?: string; message: string }) => {
  if (error.code?.startsWith("PGRST3")) return signIn();
  if (error.code === "42501") return reply(403, { error: "You cannot do this for this clinic." });
  if (error.code === "23P01") return reply(409, { error: "That time is already booked." });
  if (error.code === "P0001")
    return reply(
      error.message === "Authentication required" ||
      error.message.startsWith("Only ")
        ? 403
        : 422,
      { error: error.message }
    );
  console.error("Staff route database error", error.code);
  return reply(500, { error: "Could not complete the request." });
};

export async function reviewRequest(req: Request) {
  const token = bearer(req);
  if (!token) return signIn();
  const db = asUser(token);
  if (!db) return unavailable();
  const body = await req.json().catch(() => null);
  const requestId = str(body?.requestId), decision = str(body?.decision);
  if (!UUID.test(requestId) || (decision !== "accepted" && decision !== "rejected")) return invalid();
  const { data, error } = await db.rpc("review_pending_change",
    { p_request_id: requestId, p_decision: decision });
  return error ? failed(error) : reply(200, { decision, appointmentId: data });
}

export async function listPending(req: Request) {
  const token = bearer(req);
  if (!token) return signIn();
  const db = asUser(token);
  if (!db) return unavailable();
  const clinicId = new URL(req.url).searchParams.get("clinicId") ?? "";
  if (!UUID.test(clinicId)) return invalid();
  const { data, error } = await db.from("pending_changes")
    .select("id,request_type,patient_name,patient_phone,doctor_id,appointment_id,proposed_start,identity_method,created_at,expires_at")
    .eq("clinic_id", clinicId).eq("status", "pending").gt("expires_at", new Date().toISOString())
    .order("created_at").limit(200);
  return error ? failed(error) : reply(200, { requests: data });
}
