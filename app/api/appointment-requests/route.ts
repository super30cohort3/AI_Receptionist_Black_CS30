// Staff (owner, admin, receptionist) create pending appointment requests here.
// This route can never approve or reject one.
import { after } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { phoneNumber } from "@/lib.nixi-api";
import { listPending } from "@/lib.staff-api";
import { flushNotifications } from "@/lib/notifications/flush";
import { guardJson } from "@/lib/http-server";
import { enforceRateLimit } from "@/lib/rate-limit";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const reply = (status: number, body: object) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: Request) {
  const bad = await guardJson(req);
  if (bad) return bad;
  const limited = await enforceRateLimit(req, "staff:requests:create", 120, {
    identifier: `staff:${req.headers.get("authorization") ?? ""}`,
  });
  if (limited) return limited;

  const { SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key } = process.env;
  if (!url || !key) return reply(503, { error: "Booking is not set up yet." });

  const token = req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
  if (!token) return reply(401, { error: "Sign in required." });
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  // Checks the token with Supabase Auth; the user id never comes from the body.
  const { data: auth, error: authError } = await db.auth.getUser(token);
  if (authError || !auth.user) return reply(401, { error: "Sign in required." });

  const body = await req.json().catch(() => null);
  const text = (k: string) => (typeof body?.[k] === "string" ? body[k].trim().slice(0, 200) : "") || null;
  const clinicId = text("clinicId");
  const type = text("type");
  const ids = ["appointmentId", "doctorId", "serviceId", "challengeId"].map(text);
  const start = text("proposedStart");
  if (!clinicId || !UUID.test(clinicId) || !type || !["new", "reschedule", "cancel"].includes(type)
      || ids.some(id => id && !UUID.test(id)) || (start && !ISO.test(start)))
    return reply(400, { error: "Please check the request details." });

  const { data: member, error: memberError } = await db.from("memberships")
    .select("role").eq("clinic_id", clinicId).eq("user_id", auth.user.id).maybeSingle();
  if (memberError) return reply(500, { error: "Could not check access." });
  if (!member || !["owner", "admin", "receptionist"].includes(member.role))
    return reply(403, { error: "You cannot create requests for this clinic." });

  const [appointmentId, doctorId, serviceId, challengeId] = ids;
  const { data, error } = await db.rpc("create_staff_change_request", {
    p_actor_id: auth.user.id, p_clinic_id: clinicId, p_request_type: type,
    p_patient_name: text("patientName"), p_patient_phone: phoneNumber(body.patientPhone) || null,
    p_appointment_id: appointmentId, p_doctor_id: doctorId, p_service_id: serviceId,
    p_proposed_start: start, p_identity_method: text("identityMethod"), p_challenge_id: challengeId,
  });
  if (error) {
    if (error.code === "23505" || error.code === "23P01")
      return reply(409, { error: "That time or appointment already has a request or booking." });
    // P0001 messages are written by our own database functions.
    if (error.code === "P0001")
      return reply(error.message.startsWith("Not authorized") ? 403 : 422, { error: error.message });
    console.error("Staff request database error", error.code);
    return reply(500, { error: "Could not create the request." });
  }
  after(flushNotifications);
  return reply(201, { requestId: data, status: "pending" });
}

export const GET = async (req: Request) => {
  const limited = await enforceRateLimit(req, "staff:requests:list", 120, {
    identifier: `staff:${req.headers.get("authorization") ?? ""}`,
  });
  return limited ?? listPending(req);
};
