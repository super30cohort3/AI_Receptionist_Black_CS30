import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { answer, incoming, message, validSignature } from "../../lib.whatsapp.ts";

const m = choice => ({ id: "1", from: "919876543210", name: "Asha", choice });
const calls = [];
const db = result => ({ rpc: async (n, a) => (calls.push([n, a]), result) });

test("only Meta's signature is accepted", () => {
  const good = "sha256=" + createHmac("sha256", "s").update("{}").digest("hex");
  assert.ok(validSignature("{}", good, "s"));
  assert.ok(!validSignature("{ }", good, "s"));
  assert.ok(!validSignature("{}", null, "s"));
});
test("status updates are ignored", () => assert.equal(incoming({ entry: [{ changes: [{ value: {} }] }] }).length, 0));
test("long slot lists are paged within WhatsApp's 10 row limit", async () => {
  const data = Array.from({ length: 12 }, (_, i) => ({ slot_start: new Date(Date.UTC(2027, 0, 4, i)).toISOString() }));
  const r = await answer(db({ data }), "c", m("day|d|2027-01-04"));
  assert.equal(r.rows.length, 10);
  assert.equal(r.rows.at(-1).id, "more|d|2027-01-04|9");
});
test("booking is a pending request and says so", async () => {
  const r = await answer(db({ error: null }), "c", m("slot|d|2027-01-04T04:30:00.000Z"));
  const [name, args] = calls.at(-1);
  assert.equal(name, "create_new_request");
  assert.equal(args.p_patient_phone, "9876543210");
  assert.match(r.text, /NOT confirmed/);
  assert.equal(message("9", r).type, "text");
});
test("a taken time is reported", async () => {
  const r = await answer(db({ error: { message: "That time is already booked" } }), "c", m("slot|d|x"));
  assert.match(r.text, /no longer available/);
});
