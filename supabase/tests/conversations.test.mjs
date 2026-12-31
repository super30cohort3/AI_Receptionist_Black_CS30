// Conversation transcript logging with a stand-in database; needs no Supabase.
// Run: node --test supabase/tests/conversations.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  beginExchange, detectLanguage, finishExchange, linkConversationRequest, readConversationRef,
} from "../../lib/conversation-log.ts";

const CONV = "11111111-1111-4111-8111-111111111111";
const CLINIC = "22222222-2222-4222-8222-222222222222";
const REQUEST = "33333333-3333-4333-8333-333333333333";
const PATIENT_MSG = "44444444-4444-4444-8444-444444444444";
const CHOICE = {
  clinicId: CLINIC, doctorId: "55555555-5555-4555-8555-555555555555", serviceId: "66666666-6666-4666-8666-666666666666",
  start: "2027-01-04T04:30:00.000Z", clinic: "Smile Clinic", city: "Delhi",
  doctor: "Dr Rao", service: "Cleaning", time: "Monday, 4 January 2027, 10:00 am",
};

function fakeDb(handler) {
  const queries = [];
  const from = (table) => {
    const q = { table, filters: [], order: null, limit: null, op: null, payload: null };
    const builder = {
      select(columns) { q.columns = columns; if (!q.op) q.op = "select"; return builder; },
      insert(payload) { q.op = "insert"; q.payload = payload; return builder; },
      update(payload) { q.op = "update"; q.payload = payload; return builder; },
      eq(col, value) { q.filters.push(["eq", col, value]); return builder; },
      is(col, value) { q.filters.push(["is", col, value]); return builder; },
      or(expr) { q.filters.push(["or", expr]); return builder; },
      contains(col, value) { q.filters.push(["contains", col, value]); return builder; },
      order(col, opts) { q.order = [col, opts]; return builder; },
      limit(n) { q.limit = n; return builder; },
      then(onFulfilled, onRejected) { queries.push(q); return Promise.resolve(handler(q, queries.length)).then(onFulfilled, onRejected); },
      maybeSingle() { queries.push(q); return Promise.resolve(handler(q, queries.length)); },
      single() { queries.push(q); return Promise.resolve(handler(q, queries.length)); },
      returns() { queries.push(q); return Promise.resolve(handler(q, queries.length)); },
    };
    return builder;
  };
  return { db: { from }, queries };
}

// A small in-memory "database" for the happy paths.
function memoryDb(seed = {}) {
  const conversations = seed.conversations ?? [];
  const messages = seed.messages ?? [];
  let nextId = 100;
  const id = () => `00000000-0000-4000-8000-${String(++nextId).padStart(12, "0")}`;
  return fakeDb((q) => {
    const get = (col) => q.filters.find((f) => f[0] === "eq" && f[1] === col)?.[2];
    const isNull = (col) => q.filters.some((f) => f[0] === "is" && f[1] === col && f[2] === null);
    if (q.table === "conversations") {
      if (q.op === "insert") {
        const row = { id: id(), ...q.payload, clinic_id: null, pending_change_id: null };
        conversations.push(row);
        return { data: q.columns === "id" ? { id: row.id } : row, error: null };
      }
      if (q.op === "update") {
        const rows = conversations.filter((c) => c.id === get("id")
          && (!isNull("clinic_id") || c.clinic_id === null)
          && (!isNull("pending_change_id") || c.pending_change_id === null)
          && (!q.filters.some((f) => f[0] === "or") || c.clinic_id === null || c.clinic_id === q.payload.clinic_id));
        for (const c of rows) Object.assign(c, q.payload);
        return { data: rows.map((c) => ({ id: c.id })), error: null };
      }
      const row = conversations.find((c) => c.id === get("id"));
      return { data: q.columns === "id" ? (row ? { id: row.id } : null) : row ?? null, error: null };
    }
    if (q.table === "conversation_messages") {
      if (q.op === "insert") {
        // The real table has a unique index on (conversation_id, client_message_id).
        if (q.payload.client_message_id && messages.some((m) => m.conversation_id === q.payload.conversation_id
          && m.client_message_id === q.payload.client_message_id)) {
          return { data: null, error: { code: "23505" } };
        }
        const row = { id: id(), created_at: new Date().toISOString(), ...q.payload };
        messages.push(row);
        return { data: q.columns === "id" ? { id: row.id } : row, error: null };
      }
      if (get("client_message_id")) {
        const row = messages.find((m) => m.conversation_id === get("conversation_id") && m.client_message_id === get("client_message_id"));
        return { data: row ? { id: row.id } : null, error: null };
      }
      if (get("reply_to_message_id")) {
        const rows = messages.filter((m) => m.reply_to_message_id === get("reply_to_message_id") && m.sender_type === "nixi");
        return { data: rows.slice(0, q.limit ?? rows.length).map((m) => ({ content: m.content, metadata: m.metadata })), error: null };
      }
      const rows = messages.filter((m) => m.conversation_id === get("conversation_id") && m.sender_type === "nixi" && m.message_type === "booking_form"
        && m.metadata?.clinicId === q.filters.find((f) => f[0] === "contains")?.[2]?.clinicId);
      return { data: rows.slice(0, q.limit ?? rows.length).map((m) => ({ id: m.id })), error: null };
    }
    return { data: null, error: { code: "XX000" } };
  });
}

test("conversation references and language detection are strict and honest", () => {
  assert.deepEqual(readConversationRef({ conversationId: CONV.toUpperCase(), messageId: "msg-12345678" }),
    { conversationId: CONV, messageId: "msg-12345678" });
  assert.deepEqual(readConversationRef({ conversationId: "nope", messageId: "short" }), { conversationId: undefined, messageId: undefined });
  assert.deepEqual(readConversationRef(null), { conversationId: undefined, messageId: undefined });
  assert.equal(detectLanguage("नमस्ते, appointment chahiye"), "hindi");
  assert.equal(detectLanguage("Hello, I need a cleaning"), "roman");
  assert.equal(detectLanguage("Haan ji, kal 10 baje"), "roman");
  assert.equal(detectLanguage("12345 67890"), null);
});

test("a customer message starts a conversation and is saved exactly, Hindi kept as typed", async () => {
  const { db, queries } = memoryDb({ conversations: [{ id: CONV, clinic_id: null, status: "active" }] });
  const text = "नमस्ते, कल सुबह का slot मिलेगा?";
  const out = await beginExchange(db, text, { messageId: "msg-aaaaaaaa" });
  assert.ok(out?.conversationId);
  assert.ok(out?.patientMessageId);
  assert.equal(out?.storedReply, undefined);
  const convo = queries.find((q) => q.table === "conversations" && q.op === "insert");
  assert.equal(convo.payload.language, "hindi");
  assert.equal(convo.payload.channel, "web_chat");
  const saved = queries.find((q) => q.table === "conversation_messages" && q.op === "insert");
  assert.deepEqual(
    [saved.payload.sender_type, saved.payload.content, saved.payload.client_message_id, saved.payload.message_type],
    ["customer", text, "msg-aaaaaaaa", "text"],
  );
  // No AI prompt, token or contact field is stored with the message.
  assert.ok(!JSON.stringify(saved.payload).includes("phone"));
});

test("a follow-up message stays in the same conversation and updates its language", async () => {
  const { db, queries } = memoryDb({ conversations: [{ id: CONV, clinic_id: CLINIC, status: "active", language: "hindi" }] });
  const out = await beginExchange(db, "Ok book it", { conversationId: CONV, messageId: "msg-bbbbbbbb" });
  assert.equal(out.conversationId, CONV);
  assert.equal(queries.filter((q) => q.table === "conversations" && q.op === "insert").length, 0);
  const update = queries.find((q) => q.table === "conversations" && q.op === "update");
  assert.equal(update.payload.language, "roman");
  assert.equal(queries.find((q) => q.table === "conversation_messages" && q.op === "insert").payload.conversation_id, CONV);
});

test("Nixi's reply is saved with the real sender and a booking form keeps the choice", async () => {
  const { db, queries } = memoryDb({ conversations: [{ id: CONV, clinic_id: null, status: "active" }] });
  const exchange = { conversationId: CONV, patientMessageId: PATIENT_MSG };
  await finishExchange(db, exchange, "Please fill in the form.", CHOICE);
  const saved = queries.find((q) => q.table === "conversation_messages" && q.op === "insert");
  assert.equal(saved.payload.sender_type, "nixi");
  assert.equal(saved.payload.message_type, "booking_form");
  assert.equal(saved.payload.reply_to_message_id, PATIENT_MSG);
  assert.equal(saved.payload.metadata.clinicId, CLINIC);
  const update = queries.find((q) => q.table === "conversations" && q.op === "update");
  assert.equal(update.payload.clinic_id, CLINIC);
  // A plain reply is a text message and never links a clinic.
  const plain = memoryDb({ conversations: [{ id: CONV, clinic_id: null, status: "active" }] });
  await finishExchange(plain.db, exchange, "Which clinic do you want?", undefined);
  const text = plain.queries.find((q) => q.table === "conversation_messages" && q.op === "insert");
  assert.equal(text.payload.message_type, "text");
  assert.deepEqual(text.payload.metadata, {});
  assert.equal(plain.queries.filter((q) => q.table === "conversations" && q.op === "update").length, 0);
  // A failed AI call has no reply, so nothing is saved.
  const failed = memoryDb({ conversations: [{ id: CONV, clinic_id: null, status: "active" }] });
  await finishExchange(failed.db, exchange, "   ", undefined);
  assert.equal(failed.queries.length, 0);
});

test("a retried request does not duplicate the customer message or call the AI again", async () => {
  const { db } = memoryDb({ conversations: [{ id: CONV, clinic_id: CLINIC, status: "active" }], messages: [] });
  const first = await beginExchange(db, "Book please", { conversationId: CONV, messageId: "msg-cccccccc" });
  await finishExchange(db, first, "Which clinic?", undefined);
  const retry = await beginExchange(db, "Book please", { conversationId: CONV, messageId: "msg-cccccccc" });
  assert.equal(retry.conversationId, CONV);
  assert.deepEqual(retry.storedReply, { reply: "Which clinic?" });

  // Retry after a failed AI call: same message row, no reply yet, so the AI may answer now.
  const broken = memoryDb({ conversations: [{ id: CONV, clinic_id: CLINIC, status: "active" }], messages: [] });
  const pending = await beginExchange(broken.db, "Hello", { conversationId: CONV, messageId: "msg-dddddddd" });
  const retryPending = await beginExchange(broken.db, "Hello", { conversationId: CONV, messageId: "msg-dddddddd" });
  assert.equal(retryPending.conversationId, pending.conversationId);
  assert.equal(retryPending.patientMessageId, pending.patientMessageId);
  assert.equal(retryPending.storedReply, undefined);
});

test("an unknown conversation id is replaced by a fresh conversation; a broken log never throws", async () => {
  const { db, queries } = memoryDb({ conversations: [] });
  const out = await beginExchange(db, "Hi Nixi", { conversationId: CONV, messageId: "msg-eeeeeeee" });
  assert.ok(out?.conversationId);
  assert.equal(queries.filter((q) => q.table === "conversations" && q.op === "insert").length, 1);

  const broken = fakeDb(() => ({ data: null, error: { code: "XX000" } }));
  assert.equal(await beginExchange(broken.db, "Hi", { messageId: "msg-ffffffff" }), null);
  // A failed message insert returns the conversation so the chat can still continue.
  const half = fakeDb((q) => q.table === "conversations" && q.op === "insert"
    ? { data: { id: CONV }, error: null }
    : q.table === "conversations" ? { data: { id: CONV }, error: null }
    : { data: null, error: { code: "XX000" } });
  const kept = await beginExchange(half.db, "Hi", { messageId: "msg-gggggggg" });
  assert.deepEqual(kept, { conversationId: CONV, patientMessageId: null });
});

test("the booking form links the request and contact details, but only for the clinic whose form was shown", async () => {
  const seed = () => ({
    conversations: [{ id: CONV, clinic_id: null, status: "active", pending_change_id: null }],
    messages: [{
      id: "99999999-9999-4999-8999-999999999999", conversation_id: CONV, sender_type: "nixi",
      content: "Fill the form", message_type: "booking_form", metadata: { ...CHOICE },
    }],
  });
  const ok = memoryDb(seed());
  await linkConversationRequest(ok.db, CONV, {
    requestId: REQUEST, clinicId: CLINIC, patientName: "Asha", patientPhone: "9876543210", patientEmail: "asha@example.com",
  });
  const update = ok.queries.find((q) => q.table === "conversations" && q.op === "update");
  assert.equal(update.payload.pending_change_id, REQUEST);
  assert.equal(update.payload.customer_phone, "9876543210");
  const system = ok.queries.find((q) => q.table === "conversation_messages" && q.op === "insert");
  assert.equal(system.payload.sender_type, "system");
  assert.equal(system.payload.message_type, "system_event");
  assert.ok(!system.payload.content.includes("Asha") && !system.payload.content.includes("9876543210"));
  assert.equal(system.payload.metadata.request_id, REQUEST);

  // Another clinic's id does not match the booking form that was shown.
  const other = "77777777-7777-4777-8777-777777777777";
  const wrong = memoryDb(seed());
  await linkConversationRequest(wrong.db, CONV, {
    requestId: REQUEST, clinicId: other, patientName: "Asha", patientPhone: "9876543210", patientEmail: "asha@example.com",
  });
  assert.equal(wrong.queries.filter((q) => q.op === "update" || q.op === "insert").length, 0);

  // Bad or missing ids are ignored without touching the database.
  const none = memoryDb(seed());
  await linkConversationRequest(none.db, "not-a-uuid", {
    requestId: REQUEST, clinicId: CLINIC, patientName: "Asha", patientPhone: "9876543210", patientEmail: "asha@example.com",
  });
  await linkConversationRequest(none.db, undefined, {
    requestId: REQUEST, clinicId: CLINIC, patientName: "Asha", patientPhone: "9876543210", patientEmail: "asha@example.com",
  });
  assert.equal(none.queries.length, 0);
});
