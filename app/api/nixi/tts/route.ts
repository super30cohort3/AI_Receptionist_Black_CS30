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
  const text = typeof body?.text === "string" ? body.text.trim().slice(0, 5000) : "";
  if (!text) return NextResponse.json({ error: "text is required" }, { status: 400, headers: noStore });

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
    const upstreamStatus = response.status;
    let providerCode = "";
    try {
      const error = await response.json() as { detail?: { code?: string; status?: string } };
      providerCode = error.detail?.code ?? error.detail?.status ?? "";
    } catch {
      // Keep the client response non-sensitive when ElevenLabs returns a non-JSON error.
    }
    return NextResponse.json(
      { error: "ElevenLabs TTS request failed", providerStatus: upstreamStatus, providerCode },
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
