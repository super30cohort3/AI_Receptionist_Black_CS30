import { after } from "next/server";
import { reply, serverDeps } from "@/lib.nixi-api";
import { guardJson } from "@/lib/http-server";
import { chatWithNixi, readMessages } from "@/lib/nixi-chat";
import { enforceRateLimit } from "@/lib/rate-limit";

// Public: anyone on the website can chat, so it is limited per visitor and for the whole site.
export const POST = async (req: Request) => {
  const bad = await guardJson(req);
  if (bad) return bad;
  const limited = await enforceRateLimit(req, "nixi:chat", 20, { failClosed: true });
  if (limited) return limited;

  const { db } = serverDeps(after), apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) console.error("Nixi chat: GROQ_API_KEY is not set");
  if (!db || !apiKey) return reply(503, { error: "Nixi's chat is not set up yet." });
  const messages = readMessages((await req.json().catch(() => null))?.messages);
  if (!messages) return reply(400, { error: "Please send a shorter message." });

  const full = await enforceRateLimit(req, "nixi:chat:global", 1000, {
    windowSeconds: 86_400, failClosed: true, identifier: "global",
  });
  if (full) return full;

  const model = process.env.GROQ_MODEL?.trim();
  const result = await chatWithNixi(messages, { db, apiKey, models: model ? [model] : undefined });
  if (!("problem" in result)) return reply(200, result);
  return result.problem === "busy"
    ? reply(429, { error: "I'm helping a lot of people right now. Please wait a minute and try again." })
    : reply(502, { error: "Sorry, I had a problem. Please try again." });
};
