// Server-only logic for Nixi's booking routes. Never import from a client component.
// Nixi can only create PENDING requests; nothing here approves or confirms one.
import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export type OtpSender = (phone: string, code: string, action: "reschedule" | "cancel") => Promise<void>;
export type Deps = {
  db: SupabaseClient | null;
  apiKey?: string;
  otpSecret?: string;
  send: OtpSender | null;
  defer: (task: () => Promise<void>) => void;
};

// No SMS/WhatsApp provider is configured in this project. Return a real sender
// here once one is chosen. While this is null, no code is created or "sent".
const otpSender = (): OtpSender | null => null;

export function serverDeps(defer: Deps["defer"]): Deps {
  const { SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key, NIXI_API_KEY, OTP_HMAC_SECRET } = process.env;
  return {
    db: url && key ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) : null,
    apiKey: NIXI_API_KEY, otpSecret: OTP_HMAC_SECRET, send: otpSender(), defer,
  };
}

export const hashCode = (secret: string, challengeId: string, code: string) =>
  createHmac("sha256", secret).update(`${challengeId}:${code}`).digest("hex");

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
// The same rule the database enforces.
const EMAIL = /^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/;

export const reply = (status: number, body: object) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
export const invalid = () => reply(400, { error: "Please check the request details." });
export const unavailable = () => reply(503, { error: "Booking is not set up yet." });

export const str = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 200) : "");
// Indian numbers are stored as 10 digits, so one person cannot appear under two formats.
export const phoneNumber = (v: unknown) => {
  const p = str(v).replace(/[\s()-]/g, "");
  const local = p.match(/^(?:\+?91|0)([6-9]\d{9})$/)?.[1] ?? p;
  return /^\+?\d{10,15}$/.test(local) ? local : "";
};

// Returns the body, or the response to send instead.
async function open(req: Request, deps: Deps) {
  if (!deps.db || !deps.apiKey || deps.apiKey.length < 32) return unavailable();
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const wanted = Buffer.from(`Bearer ${deps.apiKey}`);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted))
    return reply(401, { error: "Not authorized." });
  const body = await req.json().catch(() => null);
  return body && typeof body === "object"
    ? { db: deps.db, body: body as Record<string, unknown> }
    : invalid();
}

export function failure(error: { code?: string; message: string }) {
  if (error.code === "23505" || error.code === "23P01")
    return reply(409, { error: "That time or appointment already has a request or booking." });
  if (error.code === "22007" || error.code === "22008" || error.code === "22P02") return invalid();
  // P0001 messages are written by our own database functions.
  if (error.code === "P0001") {
    const status = error.message.startsWith("Too many") ? 429
      : error.message.startsWith("Identity verification") ? 403 : 422;
    return reply(status, { error: error.message });
  }
  console.error("Nixi route database error", error.code);
  return reply(500, { error: "Could not complete the request." });
}

export async function newRequest(req: Request, deps: Deps) {
  const input = await open(req, deps);
  return input instanceof Response ? input : createRequest(input.db, input.body);
}

// Shared by the keyed route and the website chat; callers must authorise or rate-limit first.
export async function createRequest(db: SupabaseClient, body: Record<string, unknown>) {
  const clinicId = str(body.clinicId), doctorId = str(body.doctorId), serviceId = str(body.serviceId);
  const name = str(body.patientName), phone = phoneNumber(body.patientPhone), start = str(body.proposedStart);
  // Not cut to length: a shortened address could belong to someone else.
  const email = typeof body.patientEmail === "string" ? body.patientEmail.trim().toLowerCase() : "";
  if (!UUID.test(clinicId) || !UUID.test(doctorId) || (serviceId && !UUID.test(serviceId))
      || !name || !phone || !ISO.test(start) || email.length > 254 || !EMAIL.test(email)) return invalid();
  const { data, error } = await db.rpc("create_new_request_with_email", {
    p_clinic_id: clinicId, p_patient_name: name, p_patient_phone: phone,
    p_doctor_id: doctorId, p_proposed_start: start, p_service_id: serviceId || null,
    p_patient_email: email,
  });
  return error ? failure(error) : reply(201, { requestId: data, status: "pending" });
}

// Shared by the Nixi and staff routes; callers must authorise first.
export async function startCheck(db: SupabaseClient, body: Record<string, unknown>, deps: Deps) {
  const { send, otpSecret } = deps;
  if (!send || !otpSecret || otpSecret.length < 32)
    return reply(503, { error: "Verification code delivery is not configured." });
  const clinicId = str(body.clinicId), name = str(body.patientName), phone = phoneNumber(body.patientPhone);
  const date = str(body.appointmentDate), action = str(body.action);
  if (!UUID.test(clinicId) || !name || !phone || !DATE.test(date)
      || (action !== "reschedule" && action !== "cancel")) return invalid();

  const challengeId = randomUUID();
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const { data: onFile, error } = await db.rpc("start_identity_check", {
    p_challenge_id: challengeId, p_code_hash: hashCode(otpSecret, challengeId, code),
    p_clinic_id: clinicId, p_patient_name: name, p_patient_phone: phone, p_date: date, p_action: action,
  });
  if (error) return failure(error);
  // Sent after the reply, so neither the reply nor its timing shows whether a booking matched.
  if (onFile) deps.defer(async () => {
    try { await send(onFile as string, code, action); }
    catch { console.error("Verification code delivery failed", challengeId); }
  });
  return reply(202, { challengeId,
    message: "If these details match an upcoming appointment, a code will be sent to the number on file." });
}

export async function confirmCheck(db: SupabaseClient, body: Record<string, unknown>, deps: Deps) {
  if (!deps.otpSecret || deps.otpSecret.length < 32) return unavailable();
  const challengeId = str(body.challengeId).toLowerCase(), code = str(body.code);
  if (!UUID.test(challengeId) || !/^\d{6}$/.test(code)) return invalid();
  const { data, error } = await db.rpc("confirm_identity_check", {
    p_challenge_id: challengeId, p_code_hash: hashCode(deps.otpSecret, challengeId, code),
  });
  if (error) return failure(error);
  return data === true ? reply(200, { verified: true, challengeId })
    : reply(403, { verified: false, error: "The code is wrong or has expired." });
}

export async function startIdentity(req: Request, deps: Deps) {
  const input = await open(req, deps);
  return input instanceof Response ? input : startCheck(input.db, input.body, deps);
}

export async function confirmIdentity(req: Request, deps: Deps) {
  const input = await open(req, deps);
  return input instanceof Response ? input : confirmCheck(input.db, input.body, deps);
}

// Every clinic on NIVARA, with its doctors' names to tell apart clinics that share a name.
// No phone numbers or owner details.
export async function clinics(req: Request, deps: Deps) {
  const input = await open(req, deps);
  if (input instanceof Response) return input;
  const { data, error } = await input.db.from("clinics").select("id,name,city,timezone,doctors(name)")
    .eq("doctors.active", true).order("name").order("created_at");
  return error ? failure(error)
    : reply(200, { clinics: data.map((c) => ({ ...c, doctors: c.doctors.map((d) => d.name) })) });
}

// What Nixi needs before it can offer a time: ids and names only.
export async function directory(req: Request, deps: Deps) {
  const input = await open(req, deps);
  if (input instanceof Response) return input;
  const clinicId = str(input.body.clinicId);
  if (!UUID.test(clinicId)) return invalid();
  const [doctors, services] = await Promise.all([
    input.db.from("doctors").select("id,name,specialization").eq("clinic_id", clinicId).eq("active", true),
    input.db.from("services").select("id,name").eq("clinic_id", clinicId).eq("active", true),
  ]);
  const error = doctors.error ?? services.error;
  return error ? failure(error) : reply(200, { doctors: doctors.data, services: services.data });
}

export async function slots(req: Request, deps: Deps) {
  const input = await open(req, deps);
  if (input instanceof Response) return input;
  const clinicId = str(input.body.clinicId), doctorId = str(input.body.doctorId), date = str(input.body.date);
  if (!UUID.test(clinicId) || !UUID.test(doctorId) || !DATE.test(date)) return invalid();
  const { data, error } = await input.db.rpc("get_available_slots",
    { p_clinic_id: clinicId, p_doctor_id: doctorId, p_date: date });
  return error ? failure(error) : reply(200, { slots: data });
}

export async function verifiedRequest(req: Request, deps: Deps) {
  const input = await open(req, deps);
  if (input instanceof Response) return input;
  const { db, body } = input;
  const challengeId = str(body.challengeId), doctorId = str(body.doctorId), start = str(body.proposedStart);
  if (!UUID.test(challengeId) || (doctorId && !UUID.test(doctorId)) || (start && !ISO.test(start)))
    return invalid();
  // The database takes the appointment, action and patient from the verified challenge.
  const { data, error } = await db.rpc("create_verified_change_request", {
    p_challenge_id: challengeId, p_proposed_start: start || null, p_doctor_id: doctorId || null,
  });
  return error ? failure(error) : reply(201, { requestId: data, status: "pending" });
}
