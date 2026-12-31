"use client";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import Nixi3D, { type NixiAction, type NixiActionRequest, type NixiState } from "@/components/Nixi3D";
import { speakNixi, stopNixiSpeech } from "@/lib/nixi-speech";

type Emotion = "happy" | "excited" | "curious" | "thinking" | "surprised" | "listening" | "caring" | "confused";
// The GLB has no facial blendshapes, so each mood maps to a body state or an action.
const moods: Record<Emotion, { state: NixiState; action?: NixiAction }> = {
  happy: { state: "idle", action: "hi" },
  excited: { state: "idle", action: "booked" },
  curious: { state: "idle", action: "hi" },
  thinking: { state: "thinking" },
  surprised: { state: "idle", action: "hi" },
  listening: { state: "idle", action: "hi" },
  caring: { state: "idle", action: "care" },
  confused: { state: "thinking" },
};

type Message = { role: "patient" | "nixi"; text: string };
// What the patient chose, as returned by /api/nixi/chat.
type Choice = {
  clinicId: string; doctorId: string; serviceId?: string; start: string;
  clinic: string; city: string; doctor: string; service?: string; time: string;
};
const hello = "Hey! I'm Nixi. I can book a clinic appointment for you. Which clinic would you like to visit?";
const contactFields = [
  { name: "patientName", label: "Patient's name", type: "text", autoComplete: "name" },
  { name: "patientPhone", label: "Phone number", type: "tel", autoComplete: "tel",
    pattern: "(\\+?91|0)?[ \\-]?[6-9]([ \\-]?[0-9]){9}", title: "A 10-digit Indian mobile number" },
  { name: "patientEmail", label: "Email", type: "email", autoComplete: "email" },
];

export default function Nixi() {
  const [emotion, setEmotion] = useState<Emotion>("happy");
  const [speaking, setSpeaking] = useState(false);
  const [text, setText] = useState("Click Nixi, type, or press Talk.");
  const [messages, setMessages] = useState<Message[]>([{ role: "nixi", text: hello }]);
  const [conversationId, setConversationId] = useState<string>();
  const [choice, setChoice] = useState<Choice>();
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const logRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [action, setAction] = useState<NixiActionRequest>({ name: "hi", id: 0 });

  useEffect(() => () => stopNixiSpeech(), []);
  useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight }); }, [messages, busy]);
  useEffect(() => { if (choice) formRef.current?.scrollIntoView({ block: "nearest" }); }, [choice]);

  const setMood = useCallback((mood: Emotion) => {
    setEmotion(mood);
    const act = moods[mood].action;
    if (act) setAction(a => ({ name: act, id: a.id + 1 }));
  }, []);

  function say(line: string, mood: Emotion) {
    setText(""); setMood(mood);
    setMessages(m => [...m, { role: "nixi", text: line }]);
    void speakNixi(line, /[\u0900-\u097F]/.test(line) ? "hi-IN" : "en-IN", setSpeaking, issue => setText(issue));
  }
  async function answer(q: string) {
    if (busy) return;
    stopNixiSpeech(); setSpeaking(false);
    const next: Message[] = [...messages, { role: "patient", text: q }];
    setMessages(next); setChoice(undefined); setText(""); setBusy(true); setMood("thinking");
    try {
      const messageId = typeof crypto.randomUUID === "function" ? crypto.randomUUID() : undefined;
      const res = await fetch("/api/nixi/chat", { method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: next.slice(-20), conversationId, messageId }) });
      const data = await res.json();
      if (typeof data.conversationId === "string") setConversationId(data.conversationId);
      if (!res.ok) { setText(data.error ?? "Something went wrong. Please try again."); setMood("confused"); return; }
      setFormError(""); setChoice(data.choice);
      say(data.reply, "happy");
    } catch {
      setText("I couldn't connect. Check your internet and try again."); setMood("confused");
    } finally { setBusy(false); }
  }
  async function sendRequest(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!choice || busy) return;
    const { clinicId, doctorId, serviceId, start, clinic, doctor, time } = choice;
    const contact = Object.fromEntries(new FormData(e.currentTarget));
    setBusy(true); setFormError("");
    try {
      const res = await fetch("/api/nixi/chat/request", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clinicId, doctorId, serviceId, proposedStart: start, conversationId, ...contact }) });
      const data = await res.json();
      if (!res.ok) return setFormError(data.error ?? "Could not send the request. Please try again.");
      setChoice(undefined);
      say(`Your request for ${doctor} at ${clinic} on ${time} is sent. It is not confirmed yet. The clinic will check it and email you.`, "excited");
    } catch {
      setFormError("I couldn't tell if your request was sent. Please call the clinic before trying again.");
    } finally { setBusy(false); }
  }
  function listen() {
    const w = window as any;
    const Rec = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Rec) return setText("Voice input isn't supported in this browser. Please type instead.");
    stopNixiSpeech(); setSpeaking(false);
    const r = new Rec(); r.lang = "en-IN";
    r.onresult = (e: any) => void answer(e.results[0][0].transcript);
    r.onerror = () => { setText("I couldn't hear you. Check microphone permission."); setMood("confused"); };
    r.onend = () => setEmotion(m => m === "listening" ? "happy" : m);
    setMood("listening"); r.start();
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const q = String(new FormData(e.currentTarget).get("q")).trim();
    if (q && !busy) { void answer(q); e.currentTarget.reset(); }
  }
  return <main className="mx-auto max-w-3xl px-5 py-6 text-center">
    <a href="/" className="font-bold text-deep">← Back to home</a>
    <h1 className="my-3 text-3xl font-extrabold text-deep">Talk to Nixi</h1>
    <div className="card h-[40svh] min-h-[260px] overflow-hidden p-2">
      <Nixi3D state={speaking ? "speaking" : moods[emotion].state} action={action} talking={speaking} interactive indicator />
    </div>
    <div ref={logRef} role="log" aria-label="Chat with Nixi" tabIndex={0} className="mt-4 flex max-h-72 flex-col gap-2 overflow-y-auto p-1 text-left">
      {messages.map((m, i) => <p key={i} className={`max-w-[85%] whitespace-pre-line break-words rounded-2xl px-4 py-2 font-semibold shadow-sm ${m.role === "nixi" ? "self-start bg-white" : "self-end bg-lime text-ink"}`}>
        <span className="sr-only">{m.role === "nixi" ? "Nixi: " : "You: "}</span>{m.text}</p>)}
      {busy && !choice && <p className="self-start rounded-2xl bg-white px-4 py-2 font-semibold shadow-sm">Nixi is thinking…</p>}
    </div>
    {choice && <form ref={formRef} onSubmit={sendRequest} className="card mt-4 p-5 text-left">
      <h2 className="text-xl font-extrabold text-deep">Your appointment</h2>
      <p className="mt-1 font-semibold">{choice.doctor}{choice.service && `, ${choice.service}`}<br />{choice.clinic}, {choice.city}<br />{choice.time}</p>
      <div className="mt-4 grid gap-3">{contactFields.map(({ label, ...f }) =>
        <label key={f.name} className="font-bold text-deep">{label}<input {...f} required maxLength={200} className="field mt-1 font-normal text-ink" /></label>)}</div>
      {formError && <p role="alert" className="mt-3 font-semibold text-deep">{formError}</p>}
      <button className="btn mt-4 w-full disabled:opacity-60" disabled={busy}>{busy ? "Sending…" : "Send booking request"}</button>
      <p className="mt-2 text-sm">To change the time, doctor or clinic, just tell Nixi.</p>
    </form>}
    <p role="status" className="my-4 font-semibold">{text}</p>
    <form onSubmit={submit} className="flex gap-2">
      <input name="q" aria-label="Message Nixi" className="field" placeholder="Say hello…" maxLength={500} autoComplete="off" />
      <button className="btn disabled:opacity-60" disabled={busy}>Send</button><button type="button" className="btn disabled:opacity-60" disabled={busy} onClick={listen}>🎙 Talk</button>
    </form>
    <p className="mt-3 text-sm">Demo: please use made-up patient details. Chats are answered by an AI service (Groq), so don&apos;t share health details.</p>
    <div className="mt-4 flex flex-wrap justify-center gap-2">{(Object.keys(moods) as Emotion[]).map(m =>
      <button key={m} onClick={() => setMood(m)} aria-pressed={m === emotion} className={`rounded-full px-3 py-1 capitalize ${m === emotion ? "bg-lime text-ink" : "bg-blush"}`}>{m}</button>)}</div>
  </main>;
}
