// Route logic with a stand-in database; needs no Supabase.  node --test supabase/tests/nixi_routes.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { confirmIdentity, hashCode, newRequest, serverDeps, startIdentity, verifiedRequest } from "../../lib.nixi-api.ts";

const key = "k".repeat(40), secret = "s".repeat(40), id = "11111111-1111-4111-8111-111111111111";
const post = (body, token = key) => new Request("http://localhost", { method: "POST",
  headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
function setup(result = { data: id, error: null }, extra = {}) {
  const calls = [], sent = [], tasks = [];
  const deps = { apiKey: key, otpSecret: secret,
    db: { rpc: async (name, args) => (calls.push({ name, args }), result) },
    send: async (...a) => void sent.push(a), defer: t => tasks.push(t()), ...extra };
  return { deps, calls, sent, tasks };
}
const start = { clinicId: id, patientName: "Asha", patientPhone: "+91 98765 43210", appointmentDate: "2027-01-04", action: "cancel" };
const booking = { clinicId: id, doctorId: id, patientName: "Asha", patientPhone: "+91 98765-43210", proposedStart: "2027-01-04T10:00:00+05:30",
  patientEmail: "asha@example.com" };

test("every route refuses a wrong key without touching the database", async () => {
  for (const route of [newRequest, startIdentity, confirmIdentity, verifiedRequest]) {
    const s = setup();
    assert.equal((await route(post({}, "wrong"), s.deps)).status, 401);
    assert.equal(s.calls.length, 0);
  }
});
test("unset or short API key fails closed", async () => {
  for (const apiKey of [undefined, "short"]) {
    const s = setup(undefined, { apiKey });
    assert.equal((await newRequest(post(booking, apiKey), s.deps)).status, 503);
  }
});
test("this project has no sender, so starting a check is refused", async () => {
  assert.equal(serverDeps(() => {}).send, null);
  const s = setup(undefined, { send: null });
  assert.equal((await startIdentity(post(start), s.deps)).status, 503);
  assert.equal(s.calls.length, 0);
});
test("code goes only to the number on file; only its HMAC reaches the database", async () => {
  const s = setup({ data: "9000000000", error: null });
  const res = await startIdentity(post(start), s.deps);
  const text = await res.text(), { challengeId } = JSON.parse(text);
  await Promise.all(s.tasks);
  const [phone, code] = s.sent[0];
  assert.equal(res.status, 202);
  assert.equal(phone, "9000000000");
  assert.match(code, /^\d{6}$/);
  assert.equal(s.calls[0].args.p_code_hash, hashCode(secret, challengeId, code));
  assert.ok(!JSON.stringify(s.calls).includes(`"${code}"`));
  assert.ok(!text.includes(phone) && !text.includes(secret));
});
test("no match and failed delivery look the same to the caller", async () => {
  const none = setup({ data: null, error: null });
  const broken = setup({ data: "9000000000", error: null }, { send: async () => { throw new Error("down"); } });
  const bodies = [];
  for (const s of [none, broken]) {
    const res = await startIdentity(post(start), s.deps);
    await Promise.all(s.tasks);
    assert.equal(res.status, 202);
    bodies.push((await res.json()).message);
  }
  assert.equal(none.sent.length, 0);
  assert.equal(bodies[0], bodies[1]);
});
test("wrong code is 403; malformed code is 400", async () => {
  assert.equal((await confirmIdentity(post({ challengeId: id, code: "000000" }), setup({ data: false, error: null }).deps)).status, 403);
  assert.equal((await confirmIdentity(post({ challengeId: id, code: "12ab" }), setup().deps)).status, 400);
});
test("new request normalises the phone and stays pending", async () => {
  const s = setup();
  const res = await newRequest(post(booking), s.deps);
  assert.equal(res.status, 201);
  assert.equal((await res.json()).status, "pending");
  assert.equal(s.calls[0].name, "create_new_request_with_email");
  assert.equal(s.calls[0].args.p_patient_phone, "9876543210");
  assert.equal(s.calls[0].args.p_patient_email, "asha@example.com");
});
test("a missing, broken or overlong patient email is refused before the database", async () => {
  for (const patientEmail of [undefined, "", "asha", "a@b", "a@b.com,c@d.com", "x".repeat(250) + "@example.com"]) {
    const s = setup();
    assert.equal((await newRequest(post({ ...booking, patientEmail }), s.deps)).status, 400);
    assert.equal(s.calls.length, 0);
  }
});
test("database refusals map to safe statuses", async () => {
  for (const [code, message, status] of [["P0001", "Too many open requests for this number", 429],
    ["P0001", "Identity verification is required", 403], ["P0001", "Appointment overlaps the doctor lunch break", 422],
    ["23P01", "x", 409], ["XX000", "secret internals", 500]]) {
    const res = await verifiedRequest(post({ challengeId: id }), setup({ data: null, error: { code, message } }).deps);
    assert.equal(res.status, status);
    assert.ok(!(await res.text()).includes("internals"));
  }
});
