// Nixi's chat logic with a stand-in AI and database; needs no key and no Supabase.
// Run: node --test supabase/tests/nixi_chat.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { chatWithNixi, hideContacts, readMessages } from "../../lib/nixi-chat.ts";
import { createRequest } from "../../lib.nixi-api.ts";

const doctor = (id, name) => ({ id, name, specialization: null });
const CLINICS = [
  { id: "c-1", name: "Smile", city: "Delhi", timezone: "Asia/Kolkata", doctors: [doctor("d-1", "Dr Rao")], services: [{ id: "s-1", name: "Cleaning" }] },
  { id: "c-2", name: "Smile", city: "Pune", timezone: "Asia/Kolkata", doctors: [doctor("d-2", "Dr Iyer")], services: [{ id: "s-2", name: "Eye test" }] },
];
const START = "2027-01-04T04:30:00+00:00"; // 10:00 in India
const call = (name, args) => ({ content: null, tool_calls: [
  { id: "call-1", type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } }] });
const say = (content) => ({ content });

function setup(...answers) {
  const sent = [], rpc = [];
  const query = { select: () => query, eq: () => query, order: () => query, returns: async () => ({ data: CLINICS, error: null }) };
  const db = { from: () => query, rpc: async (name, args) => (rpc.push({ name, args }), { data: [{ slot_start: START }], error: null }) };
  const fetch = async (url, init) => {
    sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    const next = answers.shift();
    return next instanceof Response ? next : Response.json({ choices: [{ message: next }] });
  };
  return { sent, rpc, ask: (text = "Book please") => chatWithNixi([{ role: "patient", text }], { db, apiKey: "secret-key", fetch }) };
}
const lastMessage = (s) => s.sent.at(-1).body.messages.at(-1);
const lastResult = (s) => JSON.parse(lastMessage(s).content);

test("a plain reply is passed on, and the key goes only in the header", async () => {
  const s = setup(say("Which clinic?"));
  assert.deepEqual(await s.ask(), { reply: "Which clinic?" });
  assert.equal(s.sent[0].headers.Authorization, "Bearer secret-key");
  assert.ok(!s.sent[0].url.includes("secret-key") && !JSON.stringify(s.sent[0].body).includes("secret-key"));
});
test("slots come from the database in clinic time, and the AI gets its own call back with the answer", async () => {
  const turn = call("check_free_slots", { doctor: "D2", date: "2027-01-04" });
  const s = setup(turn, say("10 is free"));
  assert.deepEqual(await s.ask(), { reply: "10 is free" });
  assert.deepEqual(s.rpc[0].args, { p_clinic_id: "c-2", p_doctor_id: "d-2", p_date: "2027-01-04" });
  assert.deepEqual(s.sent[1].body.messages.at(-2), { role: "assistant", content: "", tool_calls: turn.tool_calls });
  assert.equal(lastMessage(s).tool_call_id, "call-1");
  assert.deepEqual(lastResult(s), { date: "2027-01-04", weekday: "Monday", freeTimes: ["10:00"] });
});
test("the form gets the real ids and start time", async () => {
  const s = setup(call("show_booking_form", { doctor: "D1", date: "2027-01-04", time: "10:00", service: "S1", message: "Fill this in." }));
  const { reply, choice } = await s.ask();
  assert.equal(reply, "Fill this in.");
  assert.deepEqual([choice.clinicId, choice.doctorId, choice.serviceId, choice.start], ["c-1", "d-1", "s-1", START]);
  assert.match(choice.time, /Monday.*10:00/);
});
test("no form for a taken time, another clinic's service, an unknown doctor or an impossible date", async () => {
  const good = { doctor: "D1", date: "2027-01-04", time: "10:00", message: "x" };
  for (const bad of [{ time: "11:00" }, { service: "S2" }, { doctor: "D9" }, { date: "2027-02-31" }]) {
    const s = setup(call("show_booking_form", { ...good, ...bad }), say("Another time?"));
    assert.deepEqual(await s.ask(), { reply: "Another time?" });
    assert.ok(lastResult(s).error, JSON.stringify(bad));
  }
});
test("phone numbers and emails typed in the chat never reach the AI; dates and times do", async () => {
  for (const typed of ["9876543210", "+91 98765 43210", "098765-43210", "asha@example.com"])
    assert.doesNotMatch(hideContacts(`I am at ${typed} ok`), /\d{4}|example/, typed);
  assert.equal(hideContacts("on 2027-01-04 10:00 or 11:00"), "on 2027-01-04 10:00 or 11:00");
  const s = setup(say("ok"));
  await s.ask("call 9876543210");
  assert.ok(!JSON.stringify(s.sent[0].body.messages).includes("9876543210"));
});
const refuse = (status, error = {}) => Response.json({ error }, { status });
test("when one model's free limit is used up the next one answers; when all are, it is 'busy'", async () => {
  const s = setup(refuse(429), say("Hello"));
  assert.deepEqual(await s.ask(), { reply: "Hello" });
  assert.notEqual(s.sent[0].body.model, s.sent[1].body.model);
  assert.deepEqual(await setup(refuse(429), refuse(429)).ask(), { problem: "busy" });
});
test("a call Groq or this code cannot read is tried again", async () => {
  assert.deepEqual(await setup(refuse(400, { failed_generation: "{" }), say("Hello")).ask(), { reply: "Hello" });
  const s = setup(call("check_free_slots", "{broken"), say("Which doctor?"));
  assert.deepEqual(await s.ask(), { reply: "Which doctor?" });
  assert.ok(lastResult(s).error);
});
test("a wrong key, an empty reply and endless tool calls are 'failed'", async () => {
  assert.deepEqual(await setup(refuse(401)).ask(), { problem: "failed" });
  assert.deepEqual(await setup(say("")).ask(), { problem: "failed" });
  const loop = setup(...Array.from({ length: 9 }, () => call("check_free_slots", { doctor: "D1", date: "2027-01-04" })));
  assert.deepEqual(await loop.ask(), { problem: "failed" });
  assert.equal(loop.sent.length, 5);
});
test("conversations are checked and shortened", () => {
  const p = (text) => ({ role: "patient", text }), n = (text) => ({ role: "nixi", text });
  assert.deepEqual(readMessages([n("Hi"), p(" a ")]), [p("a")]);
  for (const bad of [null, [], "x", [n("Hi")], [p("a"), n("b")], [p("x".repeat(501))], [{ role: "system", text: "x" }], [null], [p("")]])
    assert.equal(readMessages(bad), null);
  assert.equal(readMessages(Array.from({ length: 50 }, () => p("a"))).length, 20);
});
test("the form's request is refused without valid details", async () => {
  const db = { rpc: async () => assert.fail("reached the database") };
  assert.equal((await createRequest(db, { clinicId: "x" })).status, 400);
});
