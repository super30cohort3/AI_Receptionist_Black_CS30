// Email wording and queue handling with a stand-in database.  node --test supabase/tests/notifications.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { compose, dispatch } from "../../lib/notifications/booking.ts";

const details = { type: "new", patientName: "Asha\nBcc: x", patientPhone: "9876543210", clinicName: "Care",
  clinicPhone: null, doctor: "Dr Rao", service: null, when: "Monday 10:00", current: null };

test("a new request is never described as confirmed", () => {
  const mail = compose("requested", "patient", details);
  assert.match(mail.text, /NOT confirmed/);
  assert.ok(!mail.subject.includes("Asha") && mail.text.startsWith("Hello Asha Bcc: x,"));
});
test("rejections say what still stands", () => {
  assert.match(compose("rejected", "patient", details).text, /No appointment has been booked/);
  assert.match(compose("rejected", "patient", { ...details, type: "reschedule" }).text, /original appointment is unchanged/);
  assert.match(compose("rejected", "patient", { ...details, type: "cancel" }).text, /still booked/);
});

function fake(request, attempts = 1) {
  const updates = [];
  const rows = { pending_changes: request, clinics: { name: "Care", phone: null, timezone: "Asia/Kolkata" },
    doctors: { name: "Dr Rao" } };
  const db = {
    rpc: async () => ({ data: [{ id: 1, request_id: "r", attempts, event: "accepted", audience: "patient" }], error: null }),
    from: table => {
      const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: rows[table], error: null }),
        update: v => ({ eq: async () => (updates.push(v), { error: null }) }) };
      return q;
    },
  };
  return { db, updates };
}
const request = { clinic_id: "c", request_type: "new", status: "accepted", expires_at: "2099-01-01",
  patient_name: "Asha", patient_phone: "9876543210", patient_email: "asha@example.com",
  proposed_start: "2027-01-04T04:30:00Z", appointment_id: null, doctor_id: "d", service_id: null };

test("sends to the request's address and records it", async () => {
  const s = fake(request), mails = [];
  assert.equal((await dispatch(s.db, async m => mails.push(m))).sent, 1);
  assert.equal(mails[0].to, "asha@example.com");
  assert.match(mails[0].text, /10:00/);
  assert.equal(s.updates[0].status, "sent");
});
test("no address means skipped, not an error", async () => {
  const s = fake({ ...request, patient_email: null });
  await dispatch(s.db, async () => assert.fail("must not send"));
  assert.equal(s.updates[0].status, "skipped");
});
test("a failure is kept for retry, then given up; no address is logged", async () => {
  for (const [attempts, status] of [[1, "pending"], [5, "failed"]]) {
    const s = fake(request, attempts);
    await dispatch(s.db, async () => { throw Object.assign(new Error("asha@example.com rejected"), { code: "EAUTH" }); });
    assert.equal(s.updates[0].status, status);
    assert.equal(s.updates[0].last_error, "EAUTH");
  }
});
