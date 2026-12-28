// MCP server: lets an AI use Nixi's booking routes as tools, for every clinic on NIVARA.
// It can only create PENDING requests. The clinic still accepts or rejects them.
// Never use console.log here: standard output carries the MCP messages.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

// Uses the website's own .env.local, so the key is kept in one place.
const envFile = fileURLToPath(new URL("../.env.local", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);
const key = process.env.NIXI_API_KEY;
const site = (process.env.NIVARA_URL || "http://localhost:3000").replace(/\/+$/, "");
if (!key) {
  console.error("Add NIXI_API_KEY to .env.local in the project folder.");
  process.exit(1);
}

const text = (value, isError = false) => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }], isError,
});
const showTime = (iso, timeZone) => new Date(iso).toLocaleString("en-IN", { timeZone, dateStyle: "full", timeStyle: "short" });

// Calls one Nixi route. Returns { data }, or { problem } in words for the AI.
async function call(route, body = {}) {
  let res, data;
  try {
    res = await fetch(`${site}/api/nixi/${route}`, {
      method: "POST", signal: AbortSignal.timeout(20_000),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });
    data = await res.json();
  } catch {
    return { problem: route === "requests"
      ? "No answer from the NIVARA website, so it is not known if the request was saved. Do not try again. Ask the patient to call the clinic."
      : "Could not reach the NIVARA website. It may not be running, or it may be an older version." };
  }
  return res.ok ? { data } : { problem: data.error ?? "Something went wrong." };
}

// Looks the clinic up first, so its name and time zone always come from the website and not from the AI.
async function atClinic(clinicId, route, body, answer) {
  const list = await call("clinics");
  if (list.problem) return text(list.problem, true);
  const clinic = list.data.clinics.find((c) => c.id === clinicId);
  if (!clinic) return text("There is no clinic with this id. Use list_clinics.", true);
  const { data, problem } = await call(route, { clinicId, ...body });
  return problem ? text(problem, true) : text(answer(data, clinic));
}

const server = new McpServer({ name: "nivara", version: "2.0.0" }, {
  instructions: "You are Nixi, the receptionist for every clinic on NIVARA. First list the clinics and find the one the "
    + "patient wants. If they have not named one, or more than one fits, ask; never choose for them. Then list its doctors, "
    + "check free slots, and request the booking. Ids belong to one clinic, so never mix them. Only offer "
    + "times that check_free_slots returned. A request is not a confirmed booking: tell the patient that the clinic will "
    + "confirm by email. You cannot move or cancel a booking; ask the patient to call the clinic.",
});

const clinicId = z.uuid().describe("From list_clinics");

server.registerTool("list_clinics", {
  title: "List clinics",
  description: "Every clinic on NIVARA with its id, city and doctors' names. Use this first. Clinics can share a name; "
    + "use the city and doctors to tell them apart. A clinic without doctors cannot take bookings yet.",
  annotations: { readOnlyHint: true },
}, async () => {
  const { data, problem } = await call("clinics");
  if (problem) return text(problem, true);
  return text(data.clinics.length ? data.clinics.map(({ id, name, city, doctors }) => ({ id, name, city, doctors }))
    : "No clinics have joined NIVARA yet.");
});

server.registerTool("list_doctors_and_services", {
  title: "List doctors and services",
  description: "One clinic's doctors and services with their ids, and today's date there.",
  inputSchema: { clinicId },
  annotations: { readOnlyHint: true },
}, ({ clinicId }) => atClinic(clinicId, "directory", {}, ({ doctors, services }, { name, timezone }) => ({
  clinic: name, today: new Date().toLocaleDateString("en-CA", { timeZone: timezone }), timeZone: timezone, doctors, services,
})));

server.registerTool("check_free_slots", {
  title: "Check free slots",
  description: "A doctor's free one-hour slots on one date.",
  inputSchema: {
    clinicId,
    doctorId: z.uuid().describe("From list_doctors_and_services"),
    date: z.iso.date().describe("YYYY-MM-DD, in the clinic's time zone"),
  },
  annotations: { readOnlyHint: true },
}, ({ clinicId, ...query }) => atClinic(clinicId, "slots", query, ({ slots }, { timezone }) => slots.length
  ? slots.map((s) => ({ time: showTime(s.slot_start, timezone), start: s.slot_start }))
  : "No free slots on this date. Try another date or doctor."));

server.registerTool("request_booking", {
  title: "Request a booking",
  description: "Asks one clinic for a new appointment. Before using it, read the clinic, doctor, time, name, phone "
    + "and email back to the patient and get a yes. The result is PENDING, not confirmed.",
  inputSchema: {
    clinicId,
    doctorId: z.uuid().describe("From list_doctors_and_services"),
    start: z.iso.datetime({ offset: true }).describe("The exact start value from check_free_slots"),
    patientName: z.string().trim().min(1).max(200),
    patientPhone: z.string().describe("10-digit Indian mobile number, given by the patient"),
    patientEmail: z.email().describe("Given by the patient. The confirmation is sent here. Never guess it."),
    serviceId: z.uuid().optional().describe("From list_doctors_and_services, if the patient chose a service"),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
}, ({ clinicId, start, ...details }) => atClinic(clinicId, "requests", { ...details, proposedStart: start },
  ({ requestId }, { name, timezone }) => ({
  status: "pending", requestId, clinic: name, time: showTime(start, timezone),
  tellPatient: "The clinic will check this request and email you. It is not confirmed yet.",
})));

await server.connect(new StdioServerTransport());
