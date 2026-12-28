// Starts the MCP server against a stand-in website.  Run "npm test" in this folder.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const clinic = "11111111-1111-4111-8111-111111111111", friends = "33333333-3333-4333-8333-333333333333", doctor = "22222222-2222-4222-8222-222222222222";
const booking = { clinicId: clinic, doctorId: doctor, start: "2027-01-04T04:30:00+00:00", patientName: "Asha",
  patientPhone: "9876543210", patientEmail: "asha@example.com" };

test("the tools call the booking routes and never claim a booking is confirmed", async (t) => {
  const calls = [];
  let answer = [200, {}];
  const clinics = [{ id: clinic, name: "City Clinic", city: "Delhi", timezone: "Asia/Kolkata", doctors: ["Dr Rao"] },
    { id: friends, name: "Friend Clinic", city: "Dubai", timezone: "Asia/Dubai", doctors: ["Dr Ali"] }];
  const site = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    calls.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
    if (req.url === "/api/nixi/clinics") return res.end(JSON.stringify({ clinics }));
    if (!answer) return req.socket.destroy();
    res.writeHead(answer[0], { "Content-Type": "application/json" }).end(JSON.stringify(answer[1]));
  }).listen(0, "127.0.0.1");
  await new Promise((done) => site.once("listening", done));
  const client = new Client({ name: "test", version: "1.0.0" });
  t.after(async () => { await client.close(); site.closeAllConnections(); site.close(); });
  // These values win over .env.local.
  await client.connect(new StdioClientTransport({ command: process.execPath,
    args: [fileURLToPath(new URL("server.mjs", import.meta.url))],
    env: { NIXI_API_KEY: "test-key", NIVARA_URL: `http://127.0.0.1:${site.address().port}` } }));
  const use = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { failed: Boolean(r.isError), text: r.content[0].text };
  };

  assert.deepEqual((await client.listTools()).tools.map((x) => x.name),
    ["list_clinics", "list_doctors_and_services", "check_free_slots", "request_booking"]);

  assert.match((await use("list_clinics")).text, /City Clinic[^]*Friend Clinic/);
  calls.length = 0;

  answer = [200, { doctors: [{ id: doctor, name: "Dr Rao" }], services: [] }];
  assert.match((await use("list_doctors_and_services", { clinicId: clinic })).text, /Dr Rao/);
  assert.equal(calls[0].auth, "Bearer test-key");
  assert.equal(calls[1].body.clinicId, clinic);

  answer = [200, { slots: [{ slot_start: "2027-01-04T04:30:00+00:00", slot_end: "2027-01-04T05:30:00+00:00" }] }];
  assert.match((await use("check_free_slots", { clinicId: clinic, doctorId: doctor, date: "2027-01-04" })).text, /4 January 2027.*10:00/);
  // Another clinic: its own id is sent, and its own time zone is shown.
  assert.match((await use("check_free_slots", { clinicId: friends, doctorId: doctor, date: "2027-01-04" })).text, /8:30/);
  assert.equal(calls.at(-1).body.clinicId, friends);

  answer = [201, { requestId: "r1", status: "pending" }];
  const made = await use("request_booking", booking);
  assert.ok(!made.failed && /pending/.test(made.text) && /not confirmed/.test(made.text));
  assert.equal(calls.at(-1).body.proposedStart, booking.start);
  assert.equal(calls.at(-1).body.patientEmail, "asha@example.com");

  const before = calls.length;
  assert.ok((await use("request_booking", { ...booking, clinicId: undefined })).failed, "clinic is required");
  assert.ok((await use("request_booking", { ...booking, patientEmail: undefined })).failed, "email is required");
  assert.equal(calls.length, before);
  assert.match((await use("request_booking", { ...booking, clinicId: doctor })).text, /no clinic with this id/);
  assert.equal(calls.at(-1).url, "/api/nixi/clinics");

  answer = [409, { error: "That time or appointment already has a request or booking." }];
  assert.deepEqual(await use("request_booking", booking), { failed: true, text: answer[1].error });

  answer = null;
  assert.match((await use("request_booking", booking)).text, /not known.*Do not try again/);
});
