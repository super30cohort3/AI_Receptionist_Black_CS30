
import "dotenv/config";
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import WebSocket, { WebSocketServer } from "ws";
import { bridge } from "./bridge.mjs";
import { supabase } from "./db.mjs";

const env = process.env;

for (const name of [
  "GEMINI_API_KEY",
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "NIXI_CLINIC_ID",
  "STREAM_USER",
  "STREAM_PASSWORD",
  "NIXI_VOICE_API_KEY"
]) {
  if (!env[name]) throw new Error(`Missing setting: ${name}`);
}

if (env.STREAM_PASSWORD.length < 32) {
  throw new Error("STREAM_PASSWORD needs 32 or more characters.");
}

if (env.NIXI_VOICE_API_KEY.length < 32) {
  throw new Error("NIXI_VOICE_API_KEY needs 32 or more characters.");
}

const db = supabase(env);

// Compares two secrets without revealing, by timing, how much of a guess was right.
function sameSecret(supplied, expected) {
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function authorized(req) {
  const supplied = req.headers.authorization || "";
  const expected = `Bearer ${env.NIXI_VOICE_API_KEY}`;
  return sameSecret(supplied, expected);
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk.toString();
    if (raw.length > 16 * 1024) throw new Error("Request body too large.");
  }
  return JSON.parse(raw || "{}");
}

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value;
}

const http = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;

  if (req.method === "GET" && path === "/health") {
    return sendJson(res, 200, {
      status: "ok",
      service: "NIXI voice server"
    });
  }

  if (!authorized(req)) {
    return sendJson(res, 401, { error: "Unauthorized" });
  }

  try {
    if (req.method === "GET" && path === "/api/voice/doctors") {
      return sendJson(res, 200, { doctors: await db.doctors() });
    }

    if (req.method === "POST" && path === "/api/voice/slots") {
      const body = await readBody(req);

      if (
        typeof body.doctor_id !== "string" ||
        !body.doctor_id.trim() ||
        !validDate(body.date)
      ) {
        return sendJson(res, 400, {
          error: "Valid doctor_id and date are required."
        });
      }

      return sendJson(res, 200, {
        slots: await db.slots(body.doctor_id, body.date)
      });
    }

    if (req.method === "POST" && path === "/api/voice/book") {
      const body = await readBody(req);
      const name = typeof body.patient_name === "string"
        ? body.patient_name.trim()
        : "";
      const phone = String(body.phone ?? "").replace(/\D/g, "").slice(-10);

      if (!name || name.length > 200 || phone.length !== 10) {
        return sendJson(res, 400, {
          error: "Valid patient name and 10-digit phone are required."
        });
      }

      if (
        typeof body.doctor_id !== "string" ||
        !body.doctor_id.trim() ||
        typeof body.slot_start !== "string" ||
        !validDate(body.slot_start.slice(0, 10))
      ) {
        return sendJson(res, 400, {
          error: "Valid doctor_id and slot_start are required."
        });
      }

      const slots = await db.slots(
        body.doctor_id,
        body.slot_start.slice(0, 10)
      );

      if (!slots.some(slot => slot.slot_start === body.slot_start)) {
        return sendJson(res, 409, {
          error: "This slot is no longer available."
        });
      }

      await db.request(name, phone, body.doctor_id, body.slot_start);

      return sendJson(res, 201, {
        saved: true,
        status: "pending clinic approval"
      });
    }

    return sendJson(res, 404, { error: "Endpoint not found." });

  } catch (error) {
    console.error("API error:", error.message);
    return sendJson(res, 500, { error: "Unable to process your request." });
  }
});

const sockets = new WebSocketServer({
  server: http,
  maxPayload: 256 * 1024,
  verifyClient: ({ req }) => {
    const expected = `Basic ${Buffer.from(
      `${env.STREAM_USER}:${env.STREAM_PASSWORD}`
    ).toString("base64")}`;

    return sameSecret(req.headers.authorization ?? "", expected);
  }
});

sockets.on("connection", phone => {
  const model = env.GEMINI_LIVE_MODEL || "gemini-live-1";

  console.log("Exotel call connected.");
  console.log("Connecting to Google Gemini Live:", model);

  const endpoint =
    "wss://generativelanguage.googleapis.com/ws/" +
    "google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

  const ai = new WebSocket(
    `${endpoint}?key=${encodeURIComponent(env.GEMINI_API_KEY)}`,
    { perMessageDeflate: false, maxPayload: 4 * 1024 * 1024 }
  );

  const isOpen = socket => socket.readyState === WebSocket.OPEN;

  const call = bridge(
    {
      send(data) {
        if (isOpen(phone)) {
          phone.send(data);
          return true;
        }
        return false;
      }
    },
    {
      send(data) {
        if (isOpen(ai)) {
          ai.send(data);
          return true;
        }
        return false;
      }
    },
    db,
    new Date(),
    model
  );

  // One database row is maintained for the entire Exotel call.
  let providerCallId = "";
  let answeredAt = null;
  let aiConnected = false;
  let aiFailed = false;
  let logQueue = Promise.resolve();

  function queueLog(task) {
    logQueue = logQueue
      .then(task)
      .catch(error => console.error("Call log error:", error.message));
    return logQueue;
  }

  async function handlePhoneMessage(data) {
    let message;

    try {
      message = JSON.parse(data.toString());
    } catch {
      console.error("Invalid Exotel message.");
      return;
    }

    if (message.event === "start") {
      const start = message.start || {};

      const streamSid = start.stream_sid || "";
      providerCallId =
        start.call_sid ||
        start.callSid ||
        streamSid;

      const caller = String(start.from || "")
        .replace(/\D/g, "")
        .slice(-10);

      const helpline = String(
        start.to || start.called || start.destination || ""
      ).trim();

      if (providerCallId) {
        queueLog(() =>
          db.startCall(providerCallId, caller, helpline)
        );

        console.log("Call tracking started:", providerCallId);
      } else {
        console.error("Exotel start event did not include a call ID.");
      }
    }

    await call.fromPhone(message);
  }

  async function handleAIMessage(data) {
    let message;

    try {
      message = JSON.parse(data.toString());
    } catch {
      console.error("Invalid Gemini message.");
      return;
    }

    if (message.setupComplete && providerCallId) {
      aiConnected = true;
      answeredAt = new Date();

      await queueLog(() =>
        db.updateCall(
          providerCallId,
          "connected",
          answeredAt.toISOString()
        )
      );

      console.log("Call marked connected in dashboard.");
    }

    await call.fromAI(message);
  }

  const callLimit = setTimeout(() => {
    console.log("Call time limit reached.");
    if (isOpen(phone)) phone.close();
    if (isOpen(ai)) ai.close();
  }, 10 * 60 * 1000);

  ai.on("open", () => {
    console.log("Gemini WebSocket connected.");

    if (providerCallId) {
      queueLog(() => db.updateCall(providerCallId, "connecting"));
    }

    call.ready();
  });

  phone.on("message", data => {
    handlePhoneMessage(data).catch(error =>
      console.error("Exotel message error:", error.message)
    );
  });

  ai.on("message", data => {
    handleAIMessage(data).catch(error =>
      console.error("Gemini message error:", error.message)
    );
  });

  ai.on("unexpected-response", (request, response) => {
    let body = "";

    console.error("GEMINI HTTP STATUS:", response.statusCode);

    response.on("data", chunk => {
      body += chunk.toString();
    });

    response.on("end", () => {
      console.error("GEMINI ERROR DETAILS:", body);
      aiFailed = true;
      if (isOpen(phone)) phone.close();
    });
  });

  ai.on("error", error => {
    console.error("Gemini connection error:", error.message);
    aiFailed = true;
    if (isOpen(phone)) phone.close();
  });

  ai.on("close", (code, reason) => {
    console.log("Gemini connection closed:", code, reason.toString());
    if (!aiConnected) aiFailed = true;
    if (isOpen(phone)) phone.close();
  });

  phone.on("error", error => {
    console.error("Exotel connection error:", error.message);
    if (
      ai.readyState !== WebSocket.CLOSED &&
      ai.readyState !== WebSocket.CLOSING
    ) {
      ai.close();
    }
  });

  phone.on("close", () => {
    clearTimeout(callLimit);

    if (providerCallId) {
      const finalStatus = aiConnected && !aiFailed ? "ended" : "failed";

      // queueLog already runs tasks in order, so this happens after earlier updates.
      queueLog(() =>
        db.finishCall(providerCallId, finalStatus, answeredAt)
      );
    }

    if (
      ai.readyState !== WebSocket.CLOSED &&
      ai.readyState !== WebSocket.CLOSING
    ) {
      ai.close();
    }

    console.log("Call ended.");
  });
});

http.listen(Number(env.PORT) || 8080, () => {
  console.log("NIXI voice server started.");
  console.log("HTTP APIs and WebSocket server running.");
  console.log("AI provider: Google Gemini Live.");
});
