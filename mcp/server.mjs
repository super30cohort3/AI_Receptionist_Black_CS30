// MCP server: lets an AI use Nixi's booking routes as tools, for one clinic.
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
const { NIXI_API_KEY: key, NIXI_CLINIC_ID: clinicId } = process.env;
const site = (process.env.NIVARA_URL || "http://localhost:3000").replace(/\/+$/, "");
const timeZone = process.env.NIXI_TIMEZONE || "Asia/Kolkata";
if (!key || !clinicId) {
  console.error("Add NIXI_API_KEY and NIXI_CLINIC_ID to .env.local in the project folder.");
  process.exit(1);
}

const text = (value, isError = false) => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }], isError,
});
const showTime = (iso) => new Date(iso).toLocaleString("en-IN", { timeZone, dateStyle: "full", timeStyle: "short" });

// Calls one Nixi route and turns the answer, or the problem, into words for the AI.
async function call(route, body, answer) {
  let res, data;
  try {
    res = await fetch(`${site}/api/nixi/${route}`, {
      method: "POST", signal: AbortSignal.timeout(20_000),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ clinicId, ...body }),
    });
    data = await res.json();
  } catch {
    return text(route === "requests"
      ? "No answer from the NIVARA website, so it is not known if the request was saved. Do not try again. Ask the patient to call the clinic."
      : "Could not reach the NIVARA website. It may not be running.", true);
  }
  return res.ok ? text(answer(data)) : text(data.error ?? "Something went wrong.", true);
}

const server = new McpServer({ name: "nivara", version: "1.0.0" }, {
  instructions: "You are Nixi, a clinic's receptionist. First list the doctors, then check free slots, then request the "
    + "booking. Only offer times that check_free_slots returned. A request is not a confirmed booking: tell the patient "
    + "that the clinic will confirm by email. You cannot move or cancel a booking; ask the patient to call the clinic.",
});

server.registerTool("list_doctors_and_services", {
  title: "List doctors and services",
  description: "The clinic's doctors and services with their ids, and today's date. Use this first.",
  annotations: { readOnlyHint: true },
}, () => call("directory", {}, ({ doctors, services }) => ({
  today: new Date().toLocaleDateString("en-CA", { timeZone }), timeZone, doctors, services,
})));

server.registerTool("check_free_slots", {
  title: "Check free slots",
  description: "A doctor's free one-hour slots on one date.",
  inputSchema: {
    doctorId: z.uuid().describe("From list_doctors_and_services"),
    date: z.iso.date().describe("YYYY-MM-DD, in the clinic's time zone"),
  },
  annotations: { readOnlyHint: true },
}, ({ doctorId, date }) => call("slots", { doctorId, date }, ({ slots }) => slots.length
  ? slots.map((s) => ({ time: showTime(s.slot_start), start: s.slot_start }))
  : "No free slots on this date. Try another date or doctor."));

server.registerTool("request_booking", {
  title: "Request a booking",
  description: "Asks the clinic for a new appointment. Before using it, read the doctor, time, name, phone and email back "
    + "to the patient and get a yes. The result is PENDING, not confirmed.",
  inputSchema: {
    doctorId: z.uuid().describe("From list_doctors_and_services"),
    start: z.iso.datetime({ offset: true }).describe("The exact start value from check_free_slots"),
    patientName: z.string().trim().min(1).max(200),
    patientPhone: z.string().describe("10-digit Indian mobile number, given by the patient"),
    patientEmail: z.email().describe("Given by the patient. The confirmation is sent here. Never guess it."),
    serviceId: z.uuid().optional().describe("From list_doctors_and_services, if the patient chose a service"),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
}, ({ start, ...details }) => call("requests", { ...details, proposedStart: start }, ({ requestId }) => ({
  status: "pending", requestId, time: showTime(start),
  tellPatient: "The clinic will check this request and email you. It is not confirmed yet.",
})));

await server.connect(new StdioServerTransport());
