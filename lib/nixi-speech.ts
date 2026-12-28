let currentAudio: HTMLAudioElement | null = null;
let audioUrl: string | null = null;
let requestVersion = 0;

export function stopNixiSpeech() {
  requestVersion++;
  currentAudio?.pause();
  currentAudio = null;
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = null;
  window.speechSynthesis?.cancel();
}

function browserSpeak(line: string, lang: string, onState: (speaking: boolean) => void) {
  if (!window.speechSynthesis) {
    onState(false);
    return;
  }
  window.speechSynthesis.cancel();
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) {
    window.speechSynthesis.addEventListener("voiceschanged", () => browserSpeak(line, lang, onState), { once: true });
    return;
  }
  const langPrefix = lang.toLowerCase().split("-")[0];
  const female = (voice: SpeechSynthesisVoice) =>
    /female|woman|samantha|zira|susan|hazel|victoria|karen|moira|tessa|heera|veena/i.test(voice.name);
  const matchingFemale = voices.find(voice =>
    female(voice) && voice.lang.toLowerCase().startsWith(langPrefix),
  );
  const anyFemale = voices.find(female);
  const matchingLang = voices.find(voice => voice.lang.toLowerCase().startsWith(langPrefix));
  const voice = matchingFemale ?? anyFemale ?? matchingLang ?? voices[0];
  const utterance = new SpeechSynthesisUtterance(line);
  utterance.lang = lang;
  if (voice) utterance.voice = voice;
  utterance.rate = 0.92;
  utterance.pitch = voice && female(voice) ? 1.08 : 1.16;
  utterance.onstart = () => onState(true);
  utterance.onend = utterance.onerror = () => onState(false);
  window.speechSynthesis.speak(utterance);
}

export async function speakNixi(line: string, lang: string, onState: (speaking: boolean) => void) {
  stopNixiSpeech();
  const version = requestVersion;
  try {
    const response = await fetch("/api/nixi/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: line, language: lang }),
    });
    if (!response.ok) {
      let detail = "";
      try {
        const payload = await response.json() as { providerStatus?: number; providerCode?: string };
        detail = payload.providerStatus ? ` (${payload.providerStatus}${payload.providerCode ? ` ${payload.providerCode}` : ""})` : "";
      } catch {
        // Browser fallback remains available when the route returns no JSON.
      }
      console.warn(`ElevenLabs TTS unavailable${detail}; using browser speech fallback.`);
      throw new Error(`Nixi TTS unavailable (${response.status})`);
    }
    if (version !== requestVersion) return;
    const blob = await response.blob();
    if (version !== requestVersion) return;
    audioUrl = URL.createObjectURL(blob);
    currentAudio = new Audio(audioUrl);
    currentAudio.onplaying = () => onState(true);
    currentAudio.onended = currentAudio.onerror = () => {
      onState(false);
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      audioUrl = null;
    };
    await currentAudio.play();
  } catch {
    if (version === requestVersion) browserSpeak(line, lang, onState);
  }
}
