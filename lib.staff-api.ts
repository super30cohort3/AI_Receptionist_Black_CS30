// Server-only logic for signed-in clinic staff. Never import from a client component.
import { createHash, randomBytes } from "node:crypto";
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
  if (error.code === "23505") return reply(409, { error: "This user is already a member or the invitation already exists." });
  if (error.code === "42501") return reply(403, { error: "You cannot do this for this clinic." });
  if (error.code === "23P01") return reply(409, { error: "That time is already booked." });
  if (error.code === "P0001")
    return reply(
      error.message === "Authentication required" ||
      (error.message.startsWith("Only ") || error.message.startsWith("Not authorized"))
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

  const { data, error } = await db
    .from("pending_changes")
    .select(
      "id,request_type,patient_name,patient_phone,doctor_id,service_id,appointment_id,proposed_start,identity_method,created_at,expires_at"
    )
    .eq("clinic_id", clinicId)
    .eq("status", "pending")
    .gt("expires_at", new Date().toISOString())
    .order("created_at")
    .limit(200);

  if (error) return failed(error);

  const requests = data ?? [];

  const appointmentIds = [
    ...new Set(
      requests
        .map((request) => request.appointment_id)
        .filter((id): id is string => Boolean(id))
    ),
  ];

  let appointments: {
    id: string;
    doctor_id: string | null;
    service_id: string | null;
  }[] = [];

  if (appointmentIds.length > 0) {
    const { data: appointmentData, error: appointmentError } = await db
      .from("appointments")
      .select("id,doctor_id,service_id")
      .eq("clinic_id", clinicId)
      .in("id", appointmentIds);

    if (appointmentError) return failed(appointmentError);
    appointments = appointmentData ?? [];
  }

  const appointmentMap = new Map(
    appointments.map((appointment) => [appointment.id, appointment])
  );

  const doctorIds = [
    ...new Set(
      requests
        .map(
          (request) =>
            request.doctor_id ??
            appointmentMap.get(request.appointment_id ?? "")?.doctor_id
        )
        .filter((id): id is string => Boolean(id))
    ),
  ];

  const serviceIds = [
    ...new Set(
      requests
        .map(
          (request) =>
            request.service_id ??
            appointmentMap.get(request.appointment_id ?? "")?.service_id
        )
        .filter((id): id is string => Boolean(id))
    ),
  ];

  const [doctorsResult, servicesResult] = await Promise.all([
    doctorIds.length > 0
      ? db
          .from("doctors")
          .select("id,name")
          .eq("clinic_id", clinicId)
          .in("id", doctorIds)
      : Promise.resolve({ data: [], error: null }),

    serviceIds.length > 0
      ? db
          .from("services")
          .select("id,name")
          .eq("clinic_id", clinicId)
          .in("id", serviceIds)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (doctorsResult.error) return failed(doctorsResult.error);
  if (servicesResult.error) return failed(servicesResult.error);

  const doctorNames = new Map(
    (doctorsResult.data ?? []).map((doctor) => [doctor.id, doctor.name])
  );

  const serviceNames = new Map(
    (servicesResult.data ?? []).map((service) => [service.id, service.name])
  );

  const enrichedRequests = requests.map((request) => {
    const appointment = appointmentMap.get(request.appointment_id ?? "");

    const doctorId = request.doctor_id ?? appointment?.doctor_id;
    const serviceId = request.service_id ?? appointment?.service_id;

    return {
      ...request,
      doctor_name: doctorId ? doctorNames.get(doctorId) ?? null : null,
      service_name: serviceId ? serviceNames.get(serviceId) ?? null : null,
    };
  });

  return reply(200, { requests: enrichedRequests });
}


// ------------------------------------------------------------
// Clinic staff invitations and role management
// ------------------------------------------------------------

const invitationCode = () => randomBytes(32).toString("hex");
const invitationHash = (code: string) =>
  createHash("sha256").update(code, "utf8").digest("hex");

async function signedInClient(req: Request) {
  const token = bearer(req);
  if (!token) return { response: signIn() };

  const db = asUser(token);
  if (!db) return { response: unavailable() };

  const { data, error } = await db.auth.getUser(token);
  if (error || !data.user) return { response: signIn() };

  return { db, user: data.user };
}

export async function createClinicInvitation(req: Request) {
  const auth = await signedInClient(req);
  if (auth.response) return auth.response;

  const body = await req.json().catch(() => null);
  const clinicId = str(body?.clinicId);
  const email = str(body?.email).toLowerCase();
  const role = str(body?.role);

  if (!UUID.test(clinicId) ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      !["admin", "doctor", "receptionist"].includes(role)) {
    return invalid();
  }

  const code = invitationCode();
  const { data, error } = await auth.db.rpc("create_clinic_invitation", {
    p_clinic_id: clinicId,
    p_email: email,
    p_role: role,
    p_token_hash: invitationHash(code),
  });

  if (error) return failed(error);

  return reply(201, {
    invitationId: data,
    email,
    role,
    code,
    expiresInHours: 24,
  });
}

export async function listClinicInvitations(req: Request) {
  const auth = await signedInClient(req);
  if (auth.response) return auth.response;

  const clinicId = new URL(req.url).searchParams.get("clinicId") ?? "";
  if (!UUID.test(clinicId)) return invalid();

  const { data, error } = await auth.db.rpc("list_clinic_invitations", {
    p_clinic_id: clinicId,
  });

  return error ? failed(error) : reply(200, { invitations: data ?? [] });
}

export async function revokeClinicInvitation(req: Request) {
  const auth = await signedInClient(req);
  if (auth.response) return auth.response;

  const body = await req.json().catch(() => null);
  const invitationId = str(body?.invitationId);
  if (!UUID.test(invitationId)) return invalid();

  const { error } = await auth.db.rpc("revoke_clinic_invitation", {
    p_invitation_id: invitationId,
  });

  return error ? failed(error) : reply(200, { revoked: true });
}

export async function acceptClinicInvitation(req: Request) {
  const auth = await signedInClient(req);
  if (auth.response) return auth.response;

  const body = await req.json().catch(() => null);
  const code = str(body?.code);

  if (!/^[a-f0-9]{64}$/i.test(code)) return invalid();

  const { data, error } = await auth.db.rpc("accept_clinic_invitation", {
    p_token_hash: invitationHash(code),
  });

  return error ? failed(error) : reply(200, { membershipId: data, accepted: true });
}

export async function changeClinicMemberRole(req: Request) {
  const auth = await signedInClient(req);
  if (auth.response) return auth.response;

  const body = await req.json().catch(() => null);
  const clinicId = str(body?.clinicId);
  const userId = str(body?.userId);
  const role = str(body?.role);

  if (!UUID.test(clinicId) || !UUID.test(userId) ||
      !["admin", "doctor", "receptionist"].includes(role)) {
    return invalid();
  }

  const { data, error } = await auth.db.rpc("change_clinic_member_role", {
    p_clinic_id: clinicId,
    p_user_id: userId,
    p_role: role,
  });

  return error ? failed(error) : reply(200, { membershipId: data, role });
}