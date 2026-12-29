import { after } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { answer, incoming, message, validSignature } from "@/lib.whatsapp";

const seen = new Set<string>(); // Meta may deliver a message twice.

export function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const token = process.env.WHATSAPP_VERIFY_TOKEN;
  return token && q.get("hub.mode") === "subscribe" && q.get("hub.verify_token") === token
    ? new Response(q.get("hub.challenge")) : new Response("Forbidden", { status: 403 });
}

export async function POST(req: Request) {
  const { SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key, WHATSAPP_APP_SECRET: secret,
    WHATSAPP_TOKEN: token, WHATSAPP_PHONE_NUMBER_ID: from, WHATSAPP_CLINIC_ID: clinic } = process.env;
  if (!url || !key || !secret || !token || !from || !clinic)
    return new Response("Not configured", { status: 503 });
  const raw = await req.text();
  if (!validSignature(raw, req.headers.get("x-hub-signature-256"), secret))
    return new Response("Forbidden", { status: 403 });
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return new Response("Bad request", { status: 400 }); }

  const db = createClient(url, key, { auth: { persistSession: false } });
  after(async () => {
    for (const m of incoming(body)) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      if (seen.size > 1000) seen.delete(seen.values().next().value!);
      const res = await fetch(`https://graph.facebook.com/v23.0/${from}/messages`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(message(m.from, await answer(db, clinic, m))),
      });
      if (!res.ok) console.error("WhatsApp send failed", res.status);
    }
  });
  return new Response("OK");
}
