"use client";
import { useState } from "react";
import Nixi3D, { type NixiAction, type NixiActionRequest } from "./Nixi3D";

const acts: { label: string; text: string; action: NixiAction }[] = [
  { label: "Say Hi", text: "Hi! I’m Nixi.", action: "hi" },
  { label: "Turn Around", text: "Nice to meet you!", action: "turn" },
  { label: "Booking Done", text: "Your appointment is booked!", action: "booked" },
  { label: "Take Care", text: "Take care. See you soon.", action: "care" },
];

export default function HeroNixi() {
  const [i, setI] = useState(0);
  const [actionId, setActionId] = useState(0);
  const a = acts[i];
  const action: NixiActionRequest | null = actionId === 0 ? null : { name: a.action, id: actionId };
  return <div className="relative flex h-full w-full flex-col">
    <p aria-live="polite" className="mx-auto rounded-3xl bg-white px-4 py-2 text-sm font-bold text-deep shadow-lg">{a.text}</p>
    <div className="min-h-0 flex-1"><Nixi3D state="idle" action={action} interactive initialGreeting /></div>
    <div className="relative z-10 flex flex-wrap justify-center gap-2" onClick={e => e.stopPropagation()}>{acts.map((x, n) =>
      <button key={x.label} onClick={() => { setI(n); setActionId(id => id + 1); }} aria-pressed={n === i} className={`rounded-full px-3 py-1 text-xs font-bold transition-colors ${n === i ? "bg-deep text-white" : "bg-blush text-deep"}`}>{x.label}</button>)}</div>
    <div className="mt-1 flex items-center justify-end gap-2 text-[10px]">Created with Tripo Studio<img src="/tripo-qr.png" alt="Tripo QR code" className="h-10 w-10 rounded" /></div>
  </div>;
}
