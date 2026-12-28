import { NextResponse } from "next/server";
import { guardJson } from "@/lib/http-server";
import { enforceRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

const noStore = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  // Public, billable endpoint: enforce JSON, size and per-IP rate limits first.
  const bad = await guardJson(request, 16 * 1024);
  if (bad) return bad;
  const limited = await enforceRateLimit(request, "nixi:tts", 20, {
    windowSeconds: 60,
    failClosed: true,
  });
  if (limited) return limited;

  const apiKey = process.env.ELEVENLABS_API_KEY;
  const voiceId = process.env.ELEVENLABS_VOICE_ID;
  if (!apiKey || !voiceId) {
    return NextResponse.json(
      { error: "ElevenLabs TTS is not configured" },
      { status: 503, headers: noStore },
    );
  }

  const body = await request.json().catch(() => null) as
    | { text?: unknown; language?: unknown }
    | null;
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (!text) return NextResponse.json({ error: "text is required" }, { status: 400, headers: noStore });

  if (text.length > 500) {
    return NextResponse.json({ error: "text is too long" }, { status: 413, headers: noStore });
  }

  // Site-wide cap, so many IPs together cannot drain the credits.
  const busy = await enforceRateLimit(request, "nixi:tts:global", 300, {
    windowSeconds: 3600,
    failClosed: true,
    identifier: "global",
  });
  if (busy) return busy;

  const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
    method: "POST",
    headers: {
      "xi-api-key": apiKey,
      "Content-Type": "application/json",
      Accept: "audio/mpeg",
    },
    body: JSON.stringify({
      text,
      model_id: "eleven_multilingual_v2",
      voice_settings: {
        stability: 0.55,
        similarity_boost: 0.75,
        style: 0.35,
        use_speaker_boost: true,
      },
    }),
  });

  if (!response.ok) {
    // Logged for the owner only; visitors get no provider details.
    console.error("ElevenLabs TTS request failed", response.status);
    return NextResponse.json(
      { error: "ElevenLabs TTS request failed" },
      { status: 502, headers: noStore },
    );
  }

  return new NextResponse(response.body, {
    headers: {
      "Content-Type": response.headers.get("Content-Type") ?? "audio/mpeg",
      "Cache-Control": "no-store",
    },
  });
}
