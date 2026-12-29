// Server-only WhatsApp booking bot (Meta Cloud API). Each tap carries its own
// state in the row id, so nothing is stored between messages.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

type Row = { id: string; title: string };
export type Reply = { text: string; rows?: Row[] };
export type Incoming = { id: string; from: string; name: string; choice: string };

const TZ = "Asia/Kolkata";
const day = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(d);
const label = (d: Date, o: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-IN", { timeZone: TZ, ...o }).format(d);

export function validSignature(raw: string, header: string | null, secret: string) {
  const want = Buffer.from(`sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`);
  const got = Buffer.from(header ?? "");
  return got.length === want.length && timingSafeEqual(got, want);
}

export function incoming(body: any): Incoming[] {
  return (body?.entry ?? []).flatMap((e: any) => (e.changes ?? []).flatMap((c: any) =>
    (c.value?.messages ?? []).map((m: any) => ({
      id: String(m.id), from: String(m.from),
      name: String(c.value.contacts?.[0]?.profile?.name ?? "").trim().slice(0, 100) || "WhatsApp patient",
      choice: String(m.interactive?.list_reply?.id ?? ""),
    }))));
}

export async function answer(db: SupabaseClient, clinicId: string, m: Incoming): Promise<Reply> {
  const sorry = { text: "Sorry, something went wrong. Please try again in a minute." };
  const [kind, doctorId, value, extra] = m.choice.split("|");

  if (kind === "day" || kind === "more") {
    const { data, error } = await db.rpc("get_available_slots",
      { p_clinic_id: clinicId, p_doctor_id: doctorId, p_date: value });
    if (error) return sorry;
    const all = (data ?? []) as { slot_start: string }[];
    const from = Number(extra) || 0;
    const rows = all.slice(from, from + 9).map(s => ({
      id: `slot|${doctorId}|${new Date(s.slot_start).toISOString()}`,
      title: label(new Date(s.slot_start), { hour: "numeric", minute: "2-digit" }),
    }));
    if (all.length > from + 9) rows.push({ id: `more|${doctorId}|${value}|${from + 9}`, title: "Later times" });
    return rows.length ? { text: "Choose a time:", rows }
      : { text: "No free times that day. Choose another:", rows: days(doctorId) };
  }

  if (kind === "slot") {
    const phone = m.from.length === 12 && m.from.startsWith("91") ? m.from.slice(2) : m.from;
    const { error } = await db.rpc("create_new_request", { p_clinic_id: clinicId, p_patient_name: m.name,
      p_patient_phone: phone, p_doctor_id: doctorId, p_proposed_start: value, p_service_id: null });
    if (error) return { text: error.message.startsWith("Too many")
      ? "You already have 3 requests waiting. The clinic will respond to those first."
      : "That time is no longer available. Send Hi to choose again." };
    return { text: `Request sent for ${label(new Date(value), { dateStyle: "medium", timeStyle: "short" })}.\n`
      + "It is NOT confirmed yet. The clinic still has to approve it." };
  }

  if (kind === "doc") return { text: "Choose a day:", rows: days(doctorId) };

  const { data, error } = await db.from("doctors").select("id,name")
    .eq("clinic_id", clinicId).eq("active", true).order("name").limit(10);
  if (error) return sorry;
  return data.length
    ? { text: `Hi ${m.name}! I’m Nixi. Which doctor would you like to see?`,
        rows: data.map(d => ({ id: `doc|${d.id}`, title: d.name.slice(0, 24) })) }
    : { text: "Booking is not available right now. Please call the clinic." };
}

function days(doctorId: string): Row[] {
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(Date.now() + i * 864e5);
    return { id: `day|${doctorId}|${day(d)}`, title: label(d, { weekday: "short", day: "numeric", month: "short" }) };
  });
}

export const message = (to: string, r: Reply) => ({
  messaging_product: "whatsapp", to,
  ...(r.rows
    ? { type: "interactive", interactive: { type: "list", body: { text: r.text },
        action: { button: "Choose", sections: [{ title: "Options", rows: r.rows }] } } }
    : { type: "text", text: { body: r.text } }),
});
