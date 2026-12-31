
import test from "node:test";
import assert from "node:assert/strict";
import { bridge } from "./bridge.mjs";

function setup() {
  const phone = [];
  const ai = [];
  const saved = [];

  const sock = (list) => ({
    send: (data) => list.push(JSON.parse(data))
  });

  const db = {
    doctors: async () => [],
    slots: async () => [
      { slot_start: "2027-01-04T04:30:00+00:00" }
    ],
    request: async (...args) => saved.push(args)
  };

  return {
    phone,
    ai,
    saved,
    call: bridge(sock(phone), sock(ai), db)
  };
}

const booking = {
  patient_name: "Asha",
  phone: "+919876543210",
  doctor_id: "d",
  slot_start: "2027-01-04T04:30:00+00:00"
};

test("starts Gemini only when both connections are ready", async () => {
  const s = setup();

  s.call.ready();

  assert.equal(s.ai.length, 0);

  await s.call.fromPhone({
    event: "start",
    start: {
      stream_sid: "x",
      from: "+919876543210"
    }
  });

  assert.equal(s.ai.length, 1);
  assert.ok(s.ai[0].setup);
  assert.equal(
    s.ai[0].setup.model,
    "models/gemini-live-1"
  );

  await s.call.fromAI({ setupComplete: {} });

  assert.equal(s.ai.length, 2);
  assert.ok(s.ai[1].clientContent);
});

test("books only a slot returned by get_slots", async () => {
  const s = setup();

  await s.call.fromAI({
    toolCall: {
      functionCalls: [{
        id: "call1",
        name: "request_booking",
        args: booking
      }]
    }
  });

  assert.equal(s.saved.length, 0);

  await s.call.fromAI({
    toolCall: {
      functionCalls: [{
        id: "call2",
        name: "get_slots",
        args: {
          doctor_id: "d",
          date: "2027-01-04"
        }
      }]
    }
  });

  await s.call.fromAI({
    toolCall: {
      functionCalls: [{
        id: "call3",
        name: "request_booking",
        args: booking
      }]
    }
  });

  assert.deepEqual(s.saved, [[
    "Asha",
    "9876543210",
    "d",
    booking.slot_start
  ]]);

  const responses = s.ai
    .filter((message) => message.toolResponse)
    .map((message) => message.toolResponse.functionResponses[0]);

  assert.equal(responses.length, 3);
  assert.ok(responses[0].response.error);
  assert.ok(responses[2].response.saved);
});

test("sends Gemini audio in complete Exotel frames", async () => {
  const s = setup();

  await s.call.fromPhone({
    event: "start",
    start: { stream_sid: "x" }
  });

  const audio = Buffer.alloc(5000).toString("base64");

  await s.call.fromAI({
    serverContent: {
      modelTurn: {
        parts: [{
          inlineData: {
            mimeType: "audio/pcm",
            data: audio
          }
        }]
      },
      turnComplete: true
    }
  });

  const frames = s.phone
    .filter((message) => message.event === "media")
    .map((message) =>
      Buffer.from(message.media.payload, "base64")
    );

  assert.equal(frames.length, 6);

  for (const frame of frames) {
    assert.equal(frame.length, 960);
  }

  assert.equal(
    frames.reduce((total, frame) => total + frame.length, 0),
    5760
  );
});

test("wraps lists in an object for Gemini", async () => {
  const s = setup();

  await s.call.fromAI({
    toolCall: {
      functionCalls: [{ id: "call1", name: "list_doctors", args: {} }]
    }
  });

  const [answer] = s.ai[0].toolResponse.functionResponses;
  assert.deepEqual(answer.response, { result: [] });
});
