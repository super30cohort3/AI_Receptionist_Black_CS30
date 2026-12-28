// Turns queued rows into booking emails. Server-only.
// The sender is passed in, so this can be tested without Gmail.
import type { SupabaseClient } from "@supabase/supabase-js";

export type Send = (mail: { to: string; subject: string; text: string }) => Promise<unknown>;
type Job = {
  id: number; request_id: string; attempts: number;
  event: "requested" | "accepted" | "rejected"; audience: "patient" | "clinic";
};
export type Details = {
  type: "new" | "reschedule" | "cancel";
  patientName: string; patientPhone: string; clinicName: string; clinicPhone: string | null;
  doctor: string | null; service: string | null;
  // The time being asked for (for a cancellation, the booked time).
  when: string | null;
  // The booked time before a reschedule.
  current: string | null;
};

const oneLine = (v: string) => v.replace(/\s+/g, " ").trim();

export function formatTime(iso: string | null, timeZone: string) {
  return iso ? new Date(iso).toLocaleString("en-IN", {
    timeZone, dateStyle: "full", timeStyle: "short",
  }) + ` (${timeZone})` : null;
}

export function compose(event: Job["event"], audience: Job["audience"], d: Details) {
  const what = { new: "appointment", reschedule: "reschedule", cancel: "cancellation" }[d.type];
  const lines = [
    d.when && `${d.type === "cancel" ? "Appointment" : "Date and time"}: ${d.when}`,
    d.type === "reschedule" && d.current && event !== "accepted" && `Currently booked: ${d.current}`,
    `Doctor: ${d.doctor ?? "Not listed"}`,
    `Service: ${d.service ?? "Not chosen"}`,
  ].filter(Boolean).join("\n");

  if (audience === "clinic") return {
    subject: `New ${what} request is waiting for approval`,
    text: `A ${what} request needs your decision.\n\nStatus: Pending\n`
      + `Patient: ${oneLine(d.patientName)}\nPhone: ${d.patientPhone}\n${lines}\n\n`
      + "Sign in to NIVARA to accept or reject it.",
  };

  const clinic = oneLine(d.clinicName);
  const [subject, message] = {
    requested: [
      `Your ${what} request is pending`,
      `We have received your ${what} request. It is NOT confirmed yet. `
        + "The clinic will review it and you will get another email.",
    ],
    accepted: {
      new: ["Your appointment is confirmed", "Your appointment is confirmed."],
      reschedule: ["Your appointment has been moved", "Your appointment is confirmed for the new time below."],
      cancel: ["Your appointment is cancelled", "Your appointment has been cancelled."],
    }[d.type],
    rejected: {
      new: ["About your appointment request",
        "Sorry, the clinic could not accept your appointment request. No appointment has been booked."],
      reschedule: ["About your reschedule request",
        "Sorry, the clinic could not move your appointment. Your original appointment is unchanged."],
      cancel: ["About your cancellation request",
        "The clinic did not approve your cancellation request. Your appointment is still booked."],
    }[d.type],
  }[event];
  return {
    subject,
    text: `Hello ${oneLine(d.patientName)},\n\n${message}\n\n${lines}\n\n${clinic}`
      + (d.clinicPhone ? `\nPhone: ${d.clinicPhone}` : ""),
  };
}

// Throws a short fixed message, so nothing private reaches the logs.
function must<T>(result: { data: T; error: unknown }, what: string): NonNullable<T> {
  if (result.error || !result.data) throw new Error(`Could not load ${what}`);
  return result.data as NonNullable<T>;
}

async function build(db: SupabaseClient, job: Job) {
  const r = must(await db.from("pending_changes")
    .select("clinic_id,request_type,status,expires_at,patient_name,patient_phone,patient_email,proposed_start,appointment_id,doctor_id,service_id")
    .eq("id", job.request_id).maybeSingle(), "request");

  // Never say "pending" after the request has been decided or has expired.
  if (job.event === "requested" && (r.status !== "pending" || Date.parse(r.expires_at) <= Date.now()))
    return null;
  if (job.audience === "patient" && !r.patient_email) return null;

  const clinic = must(await db.from("clinics").select("name,phone,timezone")
    .eq("id", r.clinic_id).maybeSingle(), "clinic");
  const appointment = r.appointment_id
    ? must(await db.from("appointments").select("starts_at,doctor_id,service_id")
        .eq("id", r.appointment_id).maybeSingle(), "appointment")
    : null;
  const name = async (table: "doctors" | "services", id: string | null) =>
    id ? must(await db.from(table).select("name").eq("id", id).maybeSingle(), table).name as string : null;

  let to: string = r.patient_email;
  if (job.audience === "clinic") {
    const owner = must(await db.from("memberships").select("user_id")
      .eq("clinic_id", r.clinic_id).eq("role", "owner").order("created_at").limit(1).maybeSingle(), "owner");
    const { data, error } = await db.auth.admin.getUserById(owner.user_id);
    if (error || !data.user?.email) throw new Error("Could not load owner email");
    to = data.user.email;
  }

  return { to, ...compose(job.event, job.audience, {
    type: r.request_type, patientName: r.patient_name, patientPhone: r.patient_phone,
    clinicName: clinic.name, clinicPhone: clinic.phone,
    doctor: await name("doctors", r.doctor_id ?? appointment?.doctor_id ?? null),
    service: await name("services", r.service_id ?? appointment?.service_id ?? null),
    when: formatTime(r.proposed_start ?? appointment?.starts_at ?? null, clinic.timezone),
    current: formatTime(appointment?.starts_at ?? null, clinic.timezone),
  }) };
}

// Sends what is due. A failed email is tried again later, at most five times.
export async function dispatch(db: SupabaseClient, send: Send, limit = 10) {
  const counts = { sent: 0, skipped: 0, failed: 0 };
  const { data, error } = await db.rpc("claim_notifications", { p_limit: limit });
  if (error) {
    console.error("Could not read the email queue", error.code);
    return counts;
  }
  for (const job of (data ?? []) as Job[]) {
    let update: Record<string, unknown>;
    try {
      const mail = await build(db, job);
      if (mail) await send(mail);
      update = mail ? { status: "sent", sent_at: new Date().toISOString(), last_error: null }
        : { status: "skipped" };
      counts[mail ? "sent" : "skipped"]++;
    } catch (e) {
      // Only a code is kept: mail server messages can contain the address.
      const code = String((e as { code?: unknown }).code ?? "ERROR").slice(0, 40);
      console.error("Email notification failed", job.id, code);
      update = {
        last_error: code, status: job.attempts >= 5 ? "failed" : "pending",
        next_attempt_at: new Date(Date.now() + job.attempts * 5 * 60_000).toISOString(),
      };
      counts.failed++;
    }
    const saved = await db.from("notification_outbox").update(update).eq("id", job.id);
    if (saved.error) console.error("Could not record email result", job.id, saved.error.code);
  }
  return counts;
}
