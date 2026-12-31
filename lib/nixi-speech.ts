type SpeechIssue = (message: string) => void;

const BLOCKED_MESSAGE =
  "Sound could not play. Check that your device is not muted, then tap the button again.";
const NO_SPEECH_MESSAGE =
  "This browser cannot play Nixi's voice. Try Chrome, Edge or Safari, or read the reply on screen.";
const NO_HINDI_VOICE_MESSAGE =
  "No Hindi voice is installed on this device, so Nixi may sound off or stay silent. Try English or Hinglish.";
const SILENT_WAV =
  "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";
const FEMALE_VOICE = /female|woman|samantha|zira|susan|hazel|victoria|karen|moira|tessa|heera|veena|lekha|kalpana|swara|neerja|aditi|raveena/i;
const DEVANAGARI = /[\u0900-\u097F]/;

let sharedAudio: HTMLAudioElement | null = null;
let audioUrl: string | null = null;
let requestVersion = 0;

function getAudio() {
  if (!sharedAudio) sharedAudio = new Audio();
  return sharedAudio;
}

// Must run synchronously inside a click/tap handler. Safari and iOS only allow
// audio that is first started from a user gesture, and the real speech starts
// later (after a timer or a network request), so the gesture is used up here.
export function primeNixiAudio() {
  if (typeof window === "undefined") return;
  try {
    const audio = getAudio();
    audio.src = SILENT_WAV;
    void audio.play().catch(() => {});
  } catch {
    // Priming is best effort; speakNixi still reports a failure if sound is blocked.
  }
  try {
    const synth = window.speechSynthesis;
    if (synth && typeof SpeechSynthesisUtterance !== "undefined") {
      const silent = new SpeechSynthesisUtterance(" ");
      silent.volume = 0;
      synth.speak(silent);
    }
  } catch {
    // Same as above.
  }
}

export function stopNixiSpeech() {
  requestVersion++;
  if (sharedAudio) {
    sharedAudio.onplaying = null;
    sharedAudio.onended = null;
    sharedAudio.onerror = null;
    sharedAudio.pause();
  }
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = null;
  if (typeof window !== "undefined") window.speechSynthesis?.cancel();
}

function loadVoices(): Promise<SpeechSynthesisVoice[]> {
  const synth = window.speechSynthesis;
  const ready = synth.getVoices();
  if (ready.length) return Promise.resolve(ready);
  // Some browsers load voices late and a few never fire voiceschanged.
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer);
      synth.removeEventListener("voiceschanged", done);
      resolve(synth.getVoices());
    };
    const timer = setTimeout(done, 1500);
    synth.addEventListener("voiceschanged", done);
  });
}

function preferFemale(pool: SpeechSynthesisVoice[]) {
  return pool.find(voice => FEMALE_VOICE.test(voice.name)) ?? pool[0] ?? null;
}

// Language match comes first: an English voice reading Devanagari stays silent.
function pickVoice(voices: SpeechSynthesisVoice[], lang: string, line: string) {
  const want = lang.toLowerCase();
  const prefix = want.split("-")[0];
  const normal = (voice: SpeechSynthesisVoice) => voice.lang.toLowerCase().replace("_", "-");
  const exact = voices.filter(voice => normal(voice) === want);
  if (exact.length) return preferFemale(exact);
  const sameLanguage = voices.filter(voice => normal(voice).startsWith(prefix));
  if (sameLanguage.length) return preferFemale(sameLanguage);
  if (!DEVANAGARI.test(line)) {
    // Hinglish is written in Latin letters, so an Indian English voice reads it well.
    const english = voices.filter(voice => normal(voice).startsWith("en"));
    const indianEnglish = english.filter(voice => normal(voice) === "en-in");
    return preferFemale(indianEnglish.length ? indianEnglish : english);
  }
  return null;
}

async function browserSpeak(
  line: string,
  lang: string,
  version: number,
  onState: (speaking: boolean) => void,
  onIssue?: SpeechIssue,
) {
  const synth = window.speechSynthesis;
  if (!synth || typeof SpeechSynthesisUtterance === "undefined") {
    onState(false);
    onIssue?.(NO_SPEECH_MESSAGE);
    return;
  }
  const voices = await loadVoices();
  if (version !== requestVersion) return;
  const voice = pickVoice(voices, lang, line);
  if (!voice && DEVANAGARI.test(line)) onIssue?.(NO_HINDI_VOICE_MESSAGE);

  const utterance = new SpeechSynthesisUtterance(line);
  utterance.lang = voice?.lang ?? lang;
  if (voice) utterance.voice = voice;
  utterance.rate = 0.95;
  utterance.pitch = 1.08;

  let started = false;
  const watchdog = setTimeout(() => {
    if (started || version !== requestVersion) return;
    synth.cancel();
    onState(false);
    onIssue?.(BLOCKED_MESSAGE);
  }, 5000);
  utterance.onstart = () => {
    started = true;
    clearTimeout(watchdog);
    onState(true);
  };
  utterance.onend = () => {
    clearTimeout(watchdog);
    onState(false);
  };
  utterance.onerror = event => {
    clearTimeout(watchdog);
    onState(false);
    if (version === requestVersion && event.error !== "canceled" && event.error !== "interrupted") {
      onIssue?.(BLOCKED_MESSAGE);
    }
  };

  synth.cancel();
  synth.resume();
  // Chrome can drop an utterance queued in the same tick as cancel().
  setTimeout(() => {
    if (version === requestVersion) synth.speak(utterance);
  }, 60);
}

export async function speakNixi(
  line: string,
  lang: string,
  onState: (speaking: boolean) => void,
  onIssue?: SpeechIssue,
) {
  stopNixiSpeech();
  const version = requestVersion;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    let response: Response;
    try {
      response = await fetch("/api/nixi/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: line, language: lang }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }
    if (!response.ok) {
      console.warn(`ElevenLabs TTS unavailable (${response.status}); using browser speech fallback.`);
      throw new Error(`Nixi TTS unavailable (${response.status})`);
    }
    if (version !== requestVersion) return;
    const blob = await response.blob();
    if (version !== requestVersion) return;
    if (!blob.size) throw new Error("Nixi TTS returned no audio");

    audioUrl = URL.createObjectURL(blob);
    const audio = getAudio();
    audio.onplaying = () => onState(true);
    audio.onended = () => {
      onState(false);
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      audioUrl = null;
    };
    audio.onerror = () => onState(false);
    audio.src = audioUrl;
    await audio.play();
  } catch {
    if (version === requestVersion) await browserSpeak(line, lang, version, onState, onIssue);
  }
}
