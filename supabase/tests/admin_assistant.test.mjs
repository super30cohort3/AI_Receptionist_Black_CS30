// Nixi admin assistant logic with a stand-in AI and database; needs no key and no Supabase.
// Run: node --test supabase/tests/admin_assistant.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_ADMIN_MODELS, PERIOD_NAMES, chatWithAdminNixi, compareReports, isCalendarDate,
  loadAdminClinic, readAdminMessages, resolvePeriod, resolveRange, runAdminTool,
} from "../../lib/nixi-admin.ts";

// 2026-12-30 01:30 in Asia/Kolkata (the UTC date is still 29 Dec).
const NOW = Date.parse("2026-12-29T20:00:00Z");
const CLINIC = { id: "clinic-verified", name: "Smile Clinic", timezone: "Asia/Kolkata", created_at: "2026-01-01T00:00:00Z" };
const TZ = "Asia/Kolkata";

const REPORT = {
  range: { from: "2026-12-29T18:30:00.000Z", to: "2026-12-30T18:30:00.000Z", timezone: TZ },
  interactions: {
    calls: 5, unique_callers: 4, calls_with_summary: 3, avg_call_duration_seconds: 120.5,
    total_call_duration_seconds: 600,
    recent_call_summaries: [{ time: "2026-12-29T06:00:00Z", summary: "Call 9876543210 about cleaning, email asha@example.com" }],
    customers_who_sent_requests: 6, new_patients_added: 2,
  },
  bookings: {
    requests_created: 10, nixi_requests_created: 7, staff_requests_created: 3,
    new_requests_created: 8, nixi_new_requests_created: 5, reschedule_requests_created: 1, cancel_requests_created: 1,
    new_accepted: 4, nixi_new_accepted: 3, new_rejected: 1, new_expired: 1, new_pending_now: 2, new_pending_overdue: 1,
    reschedules_accepted: 1, reschedules_rejected: 0, reschedules_expired: 0, reschedules_pending_now: 1,
    cancels_accepted: 1, cancels_rejected: 0, cancels_expired: 0, cancels_pending_now: 0,
    appointments_created: 4, appointments_confirmed_current: 2, appointments_completed_current: 1,
    appointments_cancelled_current: 1, appointments_completed_in_period: 1, appointments_cancelled_total: 2,
    upcoming_count: 2,
    upcoming_appointments: [{ starts_at: "2026-12-31T04:30:00Z", doctor: "Dr Rao", service: "Cleaning", patient_first_name: "Asha" }],
    busiest_day: { date: "2026-12-30", bookings: 3 },
    top_start_slots: [{ slot: "10:00", bookings: 3 }],
  },
  services: {
    active_services: 3,
    top_requested: [{ service: "General Consultation", requests: 4 }],
    top_booked: [{ service: "Dental consultation", bookings: 3 }],
    zero_booking_services: ["X-ray"],
  },
  operations: {
    identity_checks_started: 2, identity_checks_verified: 1, identity_wrong_code_attempts: 3,
    identity_challenges_expired_unverified: 1, notifications_sent: 6,
    notifications_failed_for_period_requests: 1, notifications_failed_total: 2, notifications_pending_backlog: 1,
  },
};

function setupDb(handler) {
  const calls = [];
  const db = {
    rpc: async (name, args) => {
      calls.push({ name, args });
      return handler ? handler(name, args, calls.length) : { data: REPORT, error: null };
    },
  };
  return { db, calls };
}

const ctx = (db, extra = {}) => ({ db, clinic: CLINIC, nowMs: NOW, ...extra });
const tool = (name, args, db = setupDb().db, extra = {}) => runAdminTool(name, args, ctx(db, extra));

// ---------- Input and periods -----------------------------------------

test("admin messages are validated and old customer roles are refused", () => {
  const a = (text) => ({ role: "admin", text }), n = (text) => ({ role: "nixi", text });
  assert.deepEqual(readAdminMessages([n("Hi"), a(" How many bookings? ")]), [a("How many bookings?")]);
  assert.deepEqual(readAdminMessages([a("q")]), [a("q")]);
  for (const bad of [null, [], "x", [a("q"), n("r")], [a("")], [{ role: "patient", text: "q" }],
    [{ role: "admin", text: "x".repeat(2001) }], [{ role: "admin", text: 5 }], [null]]) {
    assert.equal(readAdminMessages(bad), null, JSON.stringify(bad)?.slice(0, 40));
  }
  const long = readAdminMessages(Array.from({ length: 50 }, (_, i) => (i % 2 ? a("q") : n("r"))));
  assert.equal(long.length, 19); // Keeps the last 20, then drops the leading Nixi line.
  assert.equal(long.at(-1).role, "admin");
});

test("periods use the clinic timezone and Monday week starts", () => {
  const p = (name) => resolvePeriod(name, NOW, TZ, CLINIC.created_at);
  const expected = {
    today: ["2026-12-29T18:30:00.000Z", "2026-12-30T18:30:00.000Z"],
    yesterday: ["2026-12-28T18:30:00.000Z", "2026-12-29T18:30:00.000Z"],
    this_week: ["2026-12-27T18:30:00.000Z", "2027-01-03T18:30:00.000Z"],
    last_week: ["2026-12-20T18:30:00.000Z", "2026-12-27T18:30:00.000Z"],
    this_month: ["2026-11-30T18:30:00.000Z", "2026-12-31T18:30:00.000Z"],
    last_month: ["2026-10-31T18:30:00.000Z", "2026-11-30T18:30:00.000Z"],
    last_7_days: ["2026-12-23T18:30:00.000Z", "2026-12-30T18:30:00.000Z"],
    last_30_days: ["2026-11-30T18:30:00.000Z", "2026-12-30T18:30:00.000Z"],
    this_year: ["2025-12-31T18:30:00.000Z", "2026-12-31T18:30:00.000Z"],
    all_time: ["2025-12-31T18:30:00.000Z", "2026-12-30T18:30:00.000Z"],
  };
  for (const name of PERIOD_NAMES) {
    assert.deepEqual([p(name).from, p(name).to], expected[name], name);
  }
  assert.deepEqual([p("today").start_date, p("today").end_date], ["2026-12-30", "2026-12-30"]);
  assert.deepEqual([p("this_month").start_date, p("this_month").end_date], ["2026-12-01", "2026-12-31"]);
  assert.equal(p("today").timezone, TZ);
});

test("custom date ranges are validated", () => {
  const base = { timeZone: TZ, nowMs: NOW };
  const ok = resolveRange({ start_date: "2026-12-01", end_date: "2026-12-05" }, base);
  assert.deepEqual([ok.from, ok.to, ok.name], ["2026-11-30T18:30:00.000Z", "2026-12-05T18:30:00.000Z", "custom"]);
  for (const bad of [
    { start_date: "2026-12-01" },
    { start_date: "2026-02-31", end_date: "2026-03-01" },
    { start_date: "2026-12-05", end_date: "2026-12-01" },
    { start_date: "2025-01-01", end_date: "2026-12-31" },
    { period: "someday" },
  ]) assert.ok("error" in resolveRange(bad, base), JSON.stringify(bad));
  assert.equal(isCalendarDate("2027-02-31"), false);
  assert.equal(isCalendarDate("2027-02-28"), true);
  // A follow-up with no period keeps the last period used.
  assert.equal(resolveRange({}, { ...base, defaultPeriod: "last_month" }).name, "last_month");
  assert.equal(resolveRange({}, base).name, "today");
});

// ---------- Access control --------------------------------------------

test("clinic access is refused unless the database confirms owner or admin", async () => {
  const denied = { rpc: async () => ({ data: null, error: { code: "P0001", message: "Only clinic owners and admins can use the admin assistant" } }) };
  assert.deepEqual(await loadAdminClinic(denied, "clinic-verified"), { status: 403, error: "Only clinic owners and admins can use the admin assistant." });
  const broken = { rpc: async () => ({ data: null, error: { code: "XX000", message: "boom" } }) };
  assert.equal((await loadAdminClinic(broken, "clinic-verified")).status, 500);
  const empty = { rpc: async () => ({ data: null, error: null }) };
  assert.equal((await loadAdminClinic(empty, "clinic-verified")).status, 403);
  const good = { rpc: async (name, args) => { assert.equal(name, "admin_clinic_context"); assert.equal(args.p_clinic_id, "clinic-verified"); return { data: CLINIC, error: null }; } };
  assert.deepEqual(await loadAdminClinic(good, "clinic-verified"), { clinic: CLINIC });
});

// ---------- Tools and counting rules ----------------------------------

test("booking stats use the verified clinic and today's real boundaries, never a clinic from tool args", async () => {
  const { db, calls } = setupDb();
  const out = await tool("get_booking_stats", { period: "today", clinicId: "other-clinic" }, db);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    name: "admin_assistant_report",
    args: { p_clinic_id: "clinic-verified", p_from: "2026-12-29T18:30:00.000Z", p_to: "2026-12-30T18:30:00.000Z" },
  });
  assert.deepEqual(out.data, REPORT.bookings);
  assert.equal(out.period.dates, "30 Dec 2026");
  assert.match(out.definitions.nixi_new_accepted, /created by Nixi/);
  assert.match(out.definitions.requests_created, /pending_changes/);
});

test("chat conversation counts come from saved transcripts; limits are reported, not guessed", async () => {
  const { db } = setupDb((name) => name === "admin_list_conversations"
    ? { data: { total: 7, conversations: [] }, error: null }
    : { data: REPORT, error: null });
  const out = await tool("get_conversation_stats", { period: "this_month" }, db);
  assert.equal(out.data.saved_web_conversations_by_last_activity, 7);
  assert.equal(out.data.available_contact_counts.calls, 5);
  assert.ok(out.data.available_contact_counts.customers_who_sent_requests === 6);
  assert.ok(!("conversations" in out.data.available_contact_counts));
  assert.match(out.data.note, /Contact counts are different/i);
  assert.ok(out.not_recorded.some((l) => /Transcripts from before/i.test(l)));
  assert.ok(out.not_recorded.some((l) => /Unanswered customer questions/i.test(l)));
  assert.ok(out.not_recorded.some((l) => /Language split/i.test(l)));
  // Without the conversation table the count is null, never a made-up number.
  const missing = await tool("get_conversation_stats", { period: "this_month" });
  assert.equal(missing.data.saved_web_conversations_by_last_activity, null);
});

test("find_conversations returns masked summaries and links for the verified clinic only", async () => {
  const rows = [{
    id: "11111111-1111-4111-8111-111111111111", customer_name: "Asha", customer_phone: "9876543210",
    customer_email: "asha@example.com", status: "completed", language: "roman", started_at: "2026-12-29T05:00:00Z",
    last_message_at: "2026-12-29T05:10:00Z", message_count: 6,
    last_message: "Call me on 9876543210 or asha@example.com", has_appointment: true, appointment_status: "confirmed",
  }, {
    id: "22222222-2222-4222-8222-222222222222", customer_name: "Ravi", customer_phone: null,
    customer_email: null, status: "inactive", language: "hindi", started_at: "2026-12-20T05:00:00Z",
    last_message_at: "2026-12-20T05:05:00Z", message_count: 2,
    last_message: "Kal ka slot?", has_appointment: false, appointment_status: null,
  }];
  const { db, calls } = setupDb((name) => name === "admin_find_conversations"
    ? { data: rows, error: null }
    : { data: REPORT, error: null });
  const out = await tool("find_conversations", { search: "Asha", has_appointment: true, clinicId: "other" }, db);
  assert.equal(calls[0].name, "admin_find_conversations");
  assert.equal(calls[0].args.p_clinic_id, "clinic-verified");
  assert.equal(calls[0].args.p_search, "Asha");
  assert.equal(calls[0].args.p_has_appointment, true);
  // With no period named it looks at the last 30 days, not only today.
  assert.equal(calls[0].args.p_from, "2026-11-30T18:30:00.000Z");
  const first = out.data.conversations[0];
  assert.equal(first.link, "/conversations?c=11111111-1111-4111-8111-111111111111");
  assert.ok(!JSON.stringify(out.data).includes("9876543210"));
  assert.ok(!JSON.stringify(out.data).includes("asha@example.com"));
  assert.equal(out.data.conversations.length, 2);
  assert.equal(out.data.conversations[1].link, "/conversations?c=22222222-2222-4222-8222-222222222222");
  // A bad id is refused before the database, and a database error is not guessed around.
  const bad = await tool("find_conversations", { conversation_id: "not-an-id" }, db);
  assert.ok(bad.error);
  assert.equal(calls.length, 1);
  const down = await tool("find_conversations", {}, setupDb(() => ({ data: null, error: { code: "XX000" } })).db);
  assert.match(down.error, /Do not guess/i);
});

test("response time, feedback, unresolved and service tools state limits and use real rows", async () => {
  const time = await tool("get_response_time_stats", { period: "today" });
  assert.equal(time.data.avg_call_duration_seconds, 120.5);
  assert.match(time.data.note, /not chat response time/i);
  assert.ok(time.not_recorded.some((l) => /Chat response times/i.test(l)));

  const feedback = await tool("get_customer_feedback_summary", { period: "today" });
  const summary = feedback.data.recent_call_summaries[0].summary;
  assert.ok(!summary.includes("9876543210") && !summary.includes("asha@example.com"));
  assert.match(summary, /\[phone hidden\]/);
  assert.ok(feedback.not_recorded.some((l) => /no feedback table exists/i.test(l)));

  const open = await tool("get_unresolved_queries", { period: "today" });
  assert.equal(open.data.new_requests_pending_confirmation_now, 2);
  assert.equal(open.data.new_requests_pending_overdue, 1);
  assert.equal(open.data.notifications_failed_for_period_requests, 1);
  assert.equal(open.data.notifications_pending_backlog, 1);
  assert.ok(open.not_recorded.some((l) => /Unanswered customer chat questions/i.test(l)));

  const services = await tool("get_service_performance", { period: "this_month" });
  assert.deepEqual(services.data, REPORT.services);
  assert.deepEqual(services.data.zero_booking_services, ["X-ray"]);

  const cancellations = await tool("get_cancellation_stats", { period: "today" });
  assert.equal(cancellations.data.cancels_accepted, 1);
  assert.equal(cancellations.data.appointments_cancelled_total_snapshot, 2);
  assert.ok(cancellations.not_recorded.some((l) => /Cancellation reasons/i.test(l)));
});

test("report tools return the full real report and refuse bad arguments", async () => {
  const daily = await tool("get_daily_performance_report", { period: "today" });
  assert.equal(daily.period.name, "today");
  assert.equal(daily.data.bookings.nixi_new_accepted, 3);
  assert.equal(daily.data.clinic.name, "Smile Clinic");
  assert.equal(daily.data.interactions.unique_callers, 4);

  for (const [name, args] of [
    ["get_booking_stats", { period: "someday" }],
    ["get_booking_stats", { start_date: "2026-12-01" }],
    ["not_a_tool", {}],
  ]) {
    const bad = await tool(name, args);
    assert.ok(bad.error, `${name} ${JSON.stringify(args)}`);
    assert.equal(bad.data, undefined);
  }
});

test("database errors are reported honestly with no numbers", async () => {
  const { db } = setupDb(() => ({ data: null, error: { code: "XX000", message: "connection lost" } }));
  const out = await tool("get_booking_stats", { period: "today" }, db);
  assert.equal(out.data, undefined);
  assert.match(out.error, /Do not guess/i);
});

test("period comparison uses real numbers, differences and percentages", async () => {
  const previous = {
    ...REPORT,
    interactions: { ...REPORT.interactions, calls: 0 },
    bookings: { ...REPORT.bookings, nixi_new_accepted: 2, requests_created: 5 },
  };
  const current = { ...REPORT, bookings: { ...REPORT.bookings, nixi_new_accepted: 3, requests_created: 10 } };
  const { db, calls } = setupDb((name, args, n) => ({ data: n === 1 ? current : previous, error: null }));
  const out = await tool("compare_performance_periods", { period: "this_week", compare_with: "last_week" }, db);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].args.p_from, "2026-12-27T18:30:00.000Z");
  assert.equal(calls[1].args.p_from, "2026-12-20T18:30:00.000Z");
  const row = (metric) => out.data.comparison.rows.find((r) => r.metric === metric);
  assert.deepEqual(row("Bookings created by Nixi"), { metric: "Bookings created by Nixi", previous: 2, current: 3, change: 1, change_percent: 50 });
  assert.equal(row("Booking requests created").change_percent, 100);
  assert.equal(row("Calls recorded").change_percent, null); // No divide by zero.
  // The current period defaults from the comparison chosen.
  const auto = await tool("compare_performance_periods", { compare_with: "yesterday" });
  assert.equal(auto.period.name, "today");
  const bad = await tool("compare_performance_periods", { compare_with: "someday" });
  assert.ok(bad.error);
  assert.equal(compareReports(previous, current, "A", "B").rows.length > 0, true);
});

// ---------- AI tool-calling loop --------------------------------------

const toolCall = (name, args, id = "call-1") => ({ content: null, tool_calls: [
  { id, type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } }] });
const say = (content) => ({ content });
const refuse = (status, error = {}) => Response.json({ error }, { status });
const lastMessage = (sent) => sent.at(-1).body.messages.at(-1);
const lastToolResult = (sent) => JSON.parse(lastMessage(sent).content);

function setupChat(...answers) {
  const { db, calls } = setupDb();
  const sent = [];
  const fetch = async (url, init) => {
    sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    const next = answers.shift();
    return next instanceof Response ? next : Response.json({ choices: [{ message: next }] });
  };
  const ask = (text = "How many bookings today?", extra = {}) =>
    chatWithAdminNixi([{ role: "admin", text }], { db, clinic: CLINIC, apiKey: "secret-key", fetch, now: () => NOW, ...extra });
  return { db, calls, sent, ask };
}

test("the admin assistant has the 13 controlled tools and a management identity", async () => {
  const s = setupChat(say("Hello"));
  await s.ask();
  const names = s.sent[0].body.tools.map((t) => t.function.name).sort();
  assert.deepEqual(names, [
    "compare_performance_periods", "find_conversations", "get_booking_stats", "get_cancellation_stats",
    "get_conversation_stats", "get_customer_feedback_summary", "get_customer_interaction_stats",
    "get_daily_performance_report", "get_monthly_performance_report", "get_response_time_stats",
    "get_service_performance", "get_unresolved_queries", "get_weekly_performance_report",
  ]);
  const system = s.sent[0].body.messages[0];
  assert.equal(system.role, "system");
  assert.match(system.content, /AI Operations Assistant/);
  assert.match(system.content, /Never act like the customer-facing receptionist/);
  assert.match(system.content, /Never invent, estimate/);
  assert.match(system.content, /30 December 2026/);
  // No SQL tools, no clinic id or table name in tool parameters.
  const schemas = JSON.stringify(s.sent[0].body.tools);
  assert.ok(!/clinic_id|p_clinic|select |pending_changes|service_role/i.test(schemas));
  assert.equal(s.sent[0].headers.Authorization, "Bearer secret-key");
  assert.ok(!s.sent[0].url.includes("secret-key") && !JSON.stringify(s.sent[0].body).includes("secret-key"));
});

test("a tool call returns real data to the AI with the period and counting rules", async () => {
  const s = setupChat(toolCall("get_service_performance", { period: "this_month" }), say("Dental consultation had the most bookings."));
  const result = await s.ask("Which service had the most bookings this month?");
  assert.deepEqual(result, { reply: "Dental consultation had the most bookings.", period: "this_month" });
  assert.equal(s.calls[0].args.p_clinic_id, "clinic-verified");
  assert.equal(s.calls[0].args.p_from, "2026-11-30T18:30:00.000Z");
  assert.deepEqual(s.sent[1].body.messages.at(-2), { role: "assistant", content: "", tool_calls: toolCall("get_service_performance", { period: "this_month" }).tool_calls });
  const back = lastToolResult(s.sent);
  assert.equal(lastMessage(s.sent).tool_call_id, "call-1");
  assert.deepEqual(back.data.top_booked, REPORT.services.top_booked);
  assert.equal(back.period.name, "this_month");
  assert.ok(back.definitions.top_booked);
});

test("an AI tool call with a clinic id or bad period cannot change the clinic or reach the database", async () => {
  const s = setupChat(toolCall("get_booking_stats", { clinicId: "other-clinic", period: "not-a-period" }), say("Which period do you mean?"));
  const result = await s.ask();
  assert.equal(result.reply, "Which period do you mean?");
  assert.equal(s.calls.length, 0);
  assert.match(lastToolResult(s.sent).error, /period must be one of/);

  const s2 = setupChat(toolCall("delete_all_bookings", {}), say("I can't do that."));
  await s2.ask();
  assert.equal(s2.calls.length, 0);
  assert.match(lastToolResult(s2.sent).error, /no such tool/i);

  // Broken tool arguments fall back to today, but still use only the verified clinic.
  const s3 = setupChat(toolCall("get_booking_stats", "{broken"), say("Here are today's numbers."));
  await s3.ask();
  assert.equal(s3.calls.length, 1);
  assert.equal(s3.calls[0].args.p_clinic_id, "clinic-verified");
  assert.equal(lastToolResult(s3.sent).period.name, "today");
});

test("a database error is passed to the AI as an error, never as numbers", async () => {
  const { db } = setupDb(() => ({ data: null, error: { code: "XX000", message: "down" } }));
  const sent = [];
  const fetch = async (url, init) => {
    sent.push({ body: JSON.parse(init.body) });
    const next = [toolCall("get_booking_stats", { period: "today" }), say("I could not read the records right now.")][sent.length - 1];
    return Response.json({ choices: [{ message: next }] });
  };
  const result = await chatWithAdminNixi([{ role: "admin", text: "Bookings today?" }], { db, clinic: CLINIC, apiKey: "k", fetch, now: () => NOW });
  assert.equal(result.reply, "I could not read the records right now.");
  const toolMsg = lastToolResult(sent);
  assert.match(toolMsg.error, /Do not guess/);
  assert.equal(toolMsg.data, undefined);
});

test("follow-up context uses the last period when no period is named, and custom ranges work", async () => {
  const { db, calls } = setupDb();
  const out = await runAdminTool("get_booking_stats", {}, { db, clinic: CLINIC, nowMs: NOW, defaultPeriod: "yesterday" });
  assert.equal(out.period.name, "yesterday");
  assert.equal(calls[0].args.p_from, "2026-12-28T18:30:00.000Z");
  const custom = await runAdminTool("get_booking_stats", { start_date: "2026-12-01", end_date: "2026-12-03" }, { db, clinic: CLINIC, nowMs: NOW });
  assert.equal(custom.period.name, "custom");
  assert.equal(calls.at(-1).args.p_from, "2026-11-30T18:30:00.000Z");
  assert.equal(calls.at(-1).args.p_to, "2026-12-03T18:30:00.000Z");
});

test("model fallback, busy, failed key, empty reply and endless tool loops are handled", async () => {
  const s = setupChat(refuse(429), say("Hello"));
  assert.deepEqual(await s.ask(), { reply: "Hello" });
  assert.equal(s.sent[0].body.model, DEFAULT_ADMIN_MODELS[0]);
  assert.notEqual(s.sent[0].body.model, s.sent[1].body.model);
  assert.deepEqual(await setupChat(refuse(429), refuse(429)).ask(), { problem: "busy" });
  assert.deepEqual(await setupChat(refuse(401)).ask(), { problem: "failed" });
  assert.deepEqual(await setupChat(say("")).ask(), { problem: "failed" });
  assert.deepEqual(await setupChat(refuse(400, { failed_generation: "{" }), say("Hello")).ask(), { reply: "Hello" });

  const loop = setupChat(...Array.from({ length: 8 }, () => toolCall("get_booking_stats", { period: "today" })));
  assert.deepEqual(await loop.ask(), { problem: "failed" });
  assert.equal(loop.sent.length, 6);
});
