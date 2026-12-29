// End-to-end tests for registration and appointment APIs against LOCAL Supabase and app.
// Needs SUPABASE_URL, ANON_KEY, SERVICE_ROLE_KEY and APP_URL.
import { createClient } from "@supabase/supabase-js";
import { confirmIdentity, hashCode, startIdentity } from "../../lib.nixi-api.ts";
const { SUPABASE_URL: url, ANON_KEY, SERVICE_ROLE_KEY, APP_URL } = process.env;
for (const u of [url, APP_URL])
  if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(u ?? "")) throw new Error("Local URLs only");
const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(url, SERVICE_ROLE_KEY, opts);
let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "ok" : "not ok"} - ${name} ${ok ? "" : extra}`); };
const must = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
// ---- Registration API and rate limit ----
const registration = {
  full_name: "Test Person",
  business_name: "Test Clinic",
  mobile: "9876543210",
  email: `registration-${Date.now()}@test.example`,
  category: "Clinic",
  city: "Delhi",
  language: "Hindi",
  branches: "1",
  staff: "1–5",
  address: "Test Address",
  state: "Delhi",
  pin: "110001",
  designation: "Owner",
  daily_calls: "Under 20",
  hours: "Monday to Saturday, 9 AM to 5 PM",
  start: "Immediately",
  services: "AI call answering",
};

const register = async (payload) => {
const res = await fetch(`${APP_URL}/api/register`, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "x-vercel-forwarded-for": "203.0.113.10"
  },
  body: JSON.stringify(payload),
});
  return { ...(await res.json()), status: res.status };
};

let r = await register(registration);
check("registration accepts valid details", r.status === 200, JSON.stringify(r));

for (let i = 0; i < 4; i++) {
  r = await register({});
  check(`registration rejects invalid details (${i + 1})`, r.status === 400, r.status);
}

r = await register({});
check("registration rate limit blocks sixth attempt", r.status === 429, r.status);

async function user(tag) {
  const email = `${tag}-${Date.now()}@t.test`, password = crypto.randomUUID();
  const id = must(await admin.auth.admin.createUser({ email, password, email_confirm: true })).user.id;
  const client = createClient(url, ANON_KEY, opts);
  const token = must(await client.auth.signInWithPassword({ email, password })).session.access_token;
  return { id, token, client };
}
const owner = await user("owner"), rec = await user("rec"), doc = await user("doc"), out = await user("out");
const clinic = must(await owner.client.rpc("create_clinic", { p_name: "API", p_city: "Delhi" }));
must(await owner.client.rpc("add_clinic_member", { p_clinic_id: clinic, p_user_id: rec.id, p_role: "receptionist" }));
must(await owner.client.rpc("add_clinic_member", { p_clinic_id: clinic, p_user_id: doc.id, p_role: "doctor" }));
const doctor = must(await owner.client.from("doctors")
  .insert({ clinic_id: clinic, user_id: doc.id, name: "D" }).select("id").single()).id;
const service = must(await owner.client.from("services")
  .insert({ clinic_id: clinic, name: "General Consultation", duration_minutes: 60 })
  .select("id").single()).id;
must(await owner.client.from("doctor_availability").insert(
  [0, 1, 2, 3, 4, 5, 6].map(weekday => ({ clinic_id: clinic, doctor_id: doctor, weekday, starts_at: "09:00", ends_at: "17:00" }))));

const day = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
const body = { clinicId: clinic, type: "new", patientName: "Asha", patientPhone: "9876543210",
  doctorId: doctor, serviceId: service, proposedStart: `${day}T10:00:00+05:30` };
const post = async (token, payload = body) => {
  const r = await fetch(`${APP_URL}/api/appointment-requests`, { method: "POST", body: JSON.stringify(payload),
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) } });
  return { ...(await r.json()), status: r.status };
};
r = await post(null); check("no token is 401", r.status === 401, r.status);
r = await post("forged.token.value"); check("forged token is 401", r.status === 401, r.status);
r = await post(out.token); check("outsider is 403", r.status === 403, r.status);
r = await post(doc.token); check("doctor is 403", r.status === 403, r.status);
r = await post(rec.token, { ...body, clinicId: "x" }); check("bad input is 400", r.status === 400, r.status);
r = await post(rec.token); check("receptionist creates (201)", r.status === 201, JSON.stringify(r));
const id = r.requestId;
r = await post(rec.token); check("held slot is refused (422)", r.status === 422, JSON.stringify(r));
const review = await rec.client.rpc("review_pending_change", { p_request_id: id, p_decision: "accepted" });
check("receptionist cannot approve", /Only the assigned/.test(review.error?.message), review.error?.message);
const direct = await rec.client.rpc("create_new_request", { p_clinic_id: clinic, p_patient_name: "B",
  p_patient_phone: "9876500000", p_doctor_id: doctor, p_proposed_start: `${day}T11:00:00+05:30` });
check("browser cannot call request function", direct.error?.code === "42501", direct.error?.code);
const ok = await doc.client.rpc("review_pending_change", { p_request_id: id, p_decision: "accepted" });
check("assigned doctor approves", !ok.error && !!ok.data, ok.error?.message);
r = await post(rec.token, { clinicId: clinic, type: "cancel", appointmentId: ok.data });
check("cancel without verification is 422", r.status === 422, JSON.stringify(r));
// ---- Nixi routes ----
const { NIXI_API_KEY, OTP_HMAC_SECRET } = process.env;
const nixi = async (path, payload, key = NIXI_API_KEY) => {
  const res = await fetch(`${APP_URL}/api/nixi/${path}`, { method: "POST", body: JSON.stringify(payload),
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` } });
  return { ...(await res.json()), status: res.status };
};
const booking = { clinicId: clinic, doctorId: doctor, patientName: "Meena", patientPhone: "+91 98765 00011", patientEmail: "meena@example.com",
  proposedStart: `${day}T14:00:00+05:30` };
r = await nixi("requests", booking, "x".repeat(64)); check("Nixi: wrong key is 401", r.status === 401, r.status);
r = await nixi("requests", booking, owner.token); check("Nixi: a user login is not a Nixi key", r.status === 401, r.status);
r = await nixi("requests", booking); check("Nixi: creates a pending request", r.status === 201, JSON.stringify(r));
const pending = r.requestId;
const row = must(await owner.client.from("pending_changes").select("status, patient_phone").eq("id", pending).single());
check("Nixi: stored as pending with 10-digit phone", row.status === "pending" && row.patient_phone === "9876500011", JSON.stringify(row));
r = await nixi("requests", booking); check("Nixi: held slot refused", r.status === 422, JSON.stringify(r));

// A second clinic, opened by someone else, is bookable straight away and stays separate.
const other = await user("friend");
const clinic2 = must(await other.client.rpc("create_clinic", { p_name: "API", p_city: "Pune" }));
const doctor2 = must(await other.client.from("doctors")
  .insert({ clinic_id: clinic2, name: "D2" }).select("id").single()).id;
must(await other.client.from("doctor_availability").insert(
  [0, 1, 2, 3, 4, 5, 6].map(weekday => ({ clinic_id: clinic2, doctor_id: doctor2, weekday, starts_at: "09:00", ends_at: "17:00" }))));
r = await nixi("clinics", {}, owner.token); check("Nixi: clinic list needs the key", r.status === 401, r.status);
r = await nixi("clinics", {});
const listed = [clinic, clinic2].map(id => r.clinics?.find(c => c.id === id));
check("Nixi: lists every clinic with its doctors", listed[0]?.doctors.join() === "D" && listed[1]?.doctors.join() === "D2", JSON.stringify(listed));
check("Nixi: clinic list has only public details", Object.keys(listed[0] ?? {}).sort().join() === "city,doctors,id,name,timezone", JSON.stringify(listed[0]));
r = await nixi("requests", { ...booking, doctorId: doctor2 }); check("Nixi: another clinic's doctor is refused", r.status === 422, JSON.stringify(r));
r = await nixi("requests", { ...booking, clinicId: clinic2, doctorId: doctor2 }); check("Nixi: books at the second clinic", r.status === 201, JSON.stringify(r));
const seen = async c => must(await c.from("pending_changes").select("id")).map(x => x.id);
check("each owner sees only their own clinic's requests",
  (await seen(other.client)).join() === r.requestId && !(await seen(owner.client)).includes(r.requestId));

const details = { clinicId: clinic, patientName: "Asha", patientPhone: "9876543210", appointmentDate: day, action: "cancel" };
r = await nixi("identity/start", details); check("start is 503 with no provider", r.status === 503, JSON.stringify(r));

// Full code flow on the real database. Only the sender is a test capture.
let code, task;
const deps = { db: admin, apiKey: NIXI_API_KEY, otpSecret: OTP_HMAC_SECRET,
  send: async (_phone, c) => { code = c; }, defer: t => { task = t(); } };
const call = async (handler, payload) => {
  const res = await handler(new Request("http://localhost", { method: "POST", body: JSON.stringify(payload),
    headers: { Authorization: `Bearer ${NIXI_API_KEY}` } }), deps);
  return { ...(await res.json()), status: res.status };
};
const started = await call(startIdentity, details);
await task;
check("check started and code handed to sender", started.status === 202 && /^\d{6}$/.test(code ?? ""));
const { challengeId } = started;
r = await nixi("requests/verified", { challengeId }); check("unverified cancel is 403", r.status === 403, JSON.stringify(r));
const wrong = code === "000000" ? "111111" : "000000";
r = await nixi("identity/confirm", { challengeId, code: wrong }); check("wrong code is 403", r.status === 403, r.status);
r = await nixi("identity/confirm", { challengeId, code }); check("right code verifies over HTTP", r.status === 200 && r.verified, JSON.stringify(r));
r = await nixi("requests/verified", { challengeId }); check("verified cancel is pending", r.status === 201, JSON.stringify(r));
const cancelId = r.requestId;
r = await nixi("requests/verified", { challengeId }); check("verification is single use", r.status === 403, r.status);
const still = must(await owner.client.from("appointments").select("status").eq("id", ok.data).single());
check("Nixi request alone cancels nothing", still.status === "confirmed", still.status);
must(await doc.client.rpc("review_pending_change", { p_request_id: cancelId, p_decision: "accepted" }));

// Attempt limit and hourly limit, on the second appointment.
must(await doc.client.rpc("review_pending_change", { p_request_id: pending, p_decision: "accepted" }));
const meena = { ...details, patientName: "Meena", patientPhone: "9876500011", action: "reschedule" };
code = undefined;
const second = await call(startIdentity, meena); await task;
const bad = code === "000000" ? "111111" : "000000";
for (let i = 0; i < 5; i++) await call(confirmIdentity, { challengeId: second.challengeId, code: bad });
r = await nixi("identity/confirm", { challengeId: second.challengeId, code });
check("locked after five wrong codes", r.status === 403, r.status);
for (let i = 0; i < 2; i++) { await call(startIdentity, meena); await task; }
code = undefined; task = undefined;
r = await call(startIdentity, meena);
check("fourth code in an hour is not sent, same reply", r.status === 202 && code === undefined);
const forged = crypto.randomUUID();
const direct2 = await rec.client.rpc("start_identity_check", { p_challenge_id: forged,
  p_code_hash: hashCode("x", forged, "000000"), p_clinic_id: clinic, p_patient_name: "Meena",
  p_patient_phone: "9876500011", p_date: day, p_action: "cancel" });
check("browser login cannot start checks directly", direct2.error?.code === "42501", direct2.error?.code);
// ---- Nixi directory and slots ----
r = await nixi("directory", { clinicId: clinic });
check("Nixi lists this clinic's doctors", r.status === 200 && r.doctors.length === 1 && r.doctors[0].id === doctor, JSON.stringify(r));
r = await nixi("slots", { clinicId: clinic, doctorId: doctor, date: day });
check("Nixi gets hour-long free slots", r.status === 200 && r.slots.length > 0 &&
  r.slots.every(x => new Date(x.slot_end) - new Date(x.slot_start) === 36e5), JSON.stringify(r));
r = await nixi("slots", { clinicId: crypto.randomUUID(), doctorId: doctor, date: day });
check("slots stay inside the clinic", r.status === 200 && r.slots.length === 0, JSON.stringify(r));

// ---- Staff identity, list and review routes ----
const staff = async (path, token, payload, method = "POST") => {
  const res = await fetch(`${APP_URL}/api/appointment-requests${path}`, { method,
    ...(payload && { body: JSON.stringify(payload) }),
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) } });
  return { ...(await res.json()), status: res.status };
};
r = await staff("/identity/start", null, details); check("staff start needs a login", r.status === 401, r.status);
r = await staff("/identity/start", doc.token, details); check("doctor cannot start a check", r.status === 403, r.status);
r = await staff("/identity/start", out.token, details); check("outsider cannot start a check", r.status === 403, r.status);
r = await staff("/identity/start", rec.token, details); check("staff start is 503 with no provider", r.status === 503, r.status);
r = await staff("/identity/confirm", rec.token, { clinicId: clinic, challengeId: crypto.randomUUID(), code: "123456" });
check("staff confirm rejects unknown code", r.status === 403 && r.verified === false, JSON.stringify(r));

r = await staff("", rec.token, { ...body, patientName: "Ravi", patientPhone: "+91 98765-00022", proposedStart: `${day}T15:00:00+05:30` });
check("staff create accepts a formatted number", r.status === 201, JSON.stringify(r));
const staffReq = r.requestId;
r = await staff(`?clinicId=${clinic}`, rec.token, null, "GET");
const listedRequest = r.requests?.find(x => x.id === staffReq);
check(
  "receptionist lists pending requests with doctor and service names",
  r.status === 200 &&
    listedRequest?.doctor_name === "D" &&
    listedRequest?.service_name === "General Consultation",
  JSON.stringify(r)
);
r = await staff(`?clinicId=${clinic}`, out.token, null, "GET");
check("outsider sees none", r.status === 200 && r.requests.length === 0, JSON.stringify(r));
r = await staff(`?clinicId=${clinic}`, null, null, "GET"); check("list needs a login", r.status === 401, r.status);
r = await staff("/review", rec.token, { requestId: staffReq, decision: "accepted" });
check("review route refuses receptionist", r.status === 403, JSON.stringify(r));
r = await staff("/review", NIXI_API_KEY, { requestId: staffReq, decision: "accepted" });
check("Nixi key cannot review", r.status === 401, JSON.stringify(r));
r = await staff("/review", SERVICE_ROLE_KEY, { requestId: staffReq, decision: "accepted" });
check("server key cannot review", r.status === 403, JSON.stringify(r));
r = await staff("/review", doc.token, { requestId: staffReq, decision: "accepted" });
check("doctor approves through the route", r.status === 200 && !!r.appointmentId, JSON.stringify(r));
// ---- Clinic invitations and member role changes ----
const clinicApi = async (path, token, payload, method = "POST") => {
  const res = await fetch(`${APP_URL}/api/${path}`, {
    method,
    ...(payload && { body: JSON.stringify(payload) }),
    headers: {
      "Content-Type": "application/json",
      ...(token && { Authorization: `Bearer ${token}` }),
    },
  });
  return { ...(await res.json()), status: res.status };
};

const invitee = await user("invitee");

r = await clinicApi("clinic-invitations", owner.token, {
  clinicId: clinic,
  email: invitee.id ? (await admin.auth.admin.getUserById(invitee.id)).data.user.email : "",
  role: "doctor",
});
check(
  "owner creates a clinic invitation",
  r.status === 201 && /^[a-f0-9]{64}$/i.test(r.code ?? ""),
  JSON.stringify(r)
);
const invitationCode = r.code;
const invitationId = r.invitationId;

r = await clinicApi("clinic-invitations", rec.token, {
  clinicId: clinic,
  email: "unauthorized@test.example",
  role: "doctor",
});
check("receptionist cannot create invitations", r.status === 403, JSON.stringify(r));

r = await clinicApi(
  `clinic-invitations?clinicId=${clinic}`,
  owner.token,
  null,
  "GET"
);
check(
  "owner lists clinic invitations",
  r.status === 200 && r.invitations?.some(x => x.id === invitationId),
  JSON.stringify(r)
);

r = await clinicApi("clinic-invitations/accept", invitee.token, {
  code: invitationCode,
});
check("invited account accepts its invitation", r.status === 200 && r.accepted, JSON.stringify(r));

r = await clinicApi("clinic-invitations/accept", invitee.token, {
  code: invitationCode,
});
check("invitation cannot be accepted twice", r.status === 422, JSON.stringify(r));

const inviteeMembership = must(await invitee.client
  .from("memberships")
  .select("role")
  .eq("clinic_id", clinic)
  .single());
check("accepted invitation creates the correct membership", inviteeMembership.role === "doctor");

r = await clinicApi("clinic-members/role", owner.token, {
  clinicId: clinic,
  userId: invitee.id,
  role: "receptionist",
}, "PATCH");
check("owner changes a clinic member role", r.status === 200, JSON.stringify(r));

const changedMembership = must(await owner.client
  .from("memberships")
  .select("role")
  .eq("clinic_id", clinic)
  .eq("user_id", invitee.id)
  .single());
check("role change is saved", changedMembership.role === "receptionist");

r = await clinicApi("clinic-members/role", rec.token, {
  clinicId: clinic,
  userId: doc.id,
  role: "receptionist",
}, "PATCH");
check("receptionist cannot change member roles", r.status === 403, JSON.stringify(r));

const invitee2 = await user("invitee2");
const invitee2Email = (await admin.auth.admin.getUserById(invitee2.id)).data.user.email;

r = await clinicApi("clinic-invitations", owner.token, {
  clinicId: clinic,
  email: invitee2Email,
  role: "doctor",
});
const revokeCode = r.code;
const revokeId = r.invitationId;

r = await clinicApi("clinic-invitations", owner.token, {
  invitationId: revokeId,
}, "DELETE");
check("owner revokes a pending invitation", r.status === 200 && r.revoked, JSON.stringify(r));

r = await clinicApi("clinic-invitations/accept", invitee2.token, {
  code: revokeCode,
});
check("revoked invitation cannot be accepted", r.status === 422, JSON.stringify(r));
process.exit(failed ? 1 : 0);
