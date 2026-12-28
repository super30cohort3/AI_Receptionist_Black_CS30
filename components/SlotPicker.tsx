"use client";
import { useEffect, useState } from "react";
import { supabase } from "@/lib.supabase-browser";

// Monday first. The database counts Sunday as 0.
const days = [[1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [0, "Sun"]] as const;
const clock = (hour: number) => `${hour % 12 || 12} ${hour % 24 < 12 ? "AM" : "PM"}`;
const key = (day: number, hour: number) => `${day}-${hour}`;
const toHours = (time: string) => { const [h, m] = time.split(":").map(Number); return h + m / 60; };

type Block = { weekday: number; starts_at: string; ends_at: string };

// The weekly table where a doctor ticks each one-hour slot they are available for.
export default function SlotPicker({ doctorId, onSaved }: { doctorId: string; onSaved?: () => void }) {
  const [chosen, setChosen] = useState<Set<string>>();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let left = false;
    const read = (table: string) =>
      supabase().from(table).select("weekday, starts_at, ends_at").eq("doctor_id", doctorId).returns<Block[]>();
    Promise.all([read("doctor_availability"), read("doctor_lunch_breaks")]).then(([hours, lunch]) => {
      if (left) return;
      if (hours.error || lunch.error) return setError("Could not load the slots. Please refresh the page.");
      const slots = new Set<string>();
      for (const h of hours.data)
        for (let hour = Math.ceil(toHours(h.starts_at)); hour + 1 <= toHours(h.ends_at); hour++)
          if (!lunch.data.some((b) => b.weekday === h.weekday && hour < toHours(b.ends_at) && hour + 1 > toHours(b.starts_at)))
            slots.add(key(h.weekday, hour));
      setChosen(slots);
    });
    return () => { left = true; };
  }, [doctorId]);

  // Ticks everything in the list, or clears it when all of it is already ticked.
  function toggle(keys: string[]) {
    const next = new Set(chosen);
    const clear = keys.every((k) => next.has(k));
    keys.forEach((k) => clear ? next.delete(k) : next.add(k));
    setChosen(next); setSaved(false);
  }

  async function save() {
    const week: Record<string, number[]> = {};
    chosen!.forEach((k) => { const [day, hour] = k.split("-"); (week[day] ??= []).push(Number(hour)); });
    setBusy(true); setError("");
    const { error } = await supabase().rpc("save_doctor_slots", { p_doctor_id: doctorId, p_week: week });
    setBusy(false);
    if (error) return setError(error.code === "P0001" ? error.message : "Could not save the slots. Please try again.");
    setSaved(true);
    onSaved?.();
  }

  const alert = error && <p role="alert" className="font-bold text-deep">{error}</p>;
  if (!chosen) return alert || <p>Loading slots…</p>;

  // 7 AM to 10 PM, or wider when the doctor already works outside that.
  const used = [...chosen].map((k) => Number(k.split("-")[1]));
  const first = Math.min(7, ...used), last = Math.max(21, ...used);
  const hours = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  const head = "w-full rounded-xl px-2 py-2 font-bold text-deep hover:bg-blush";

  return (
    <div className="grid gap-5">
      <div className="overflow-x-auto rounded-3xl bg-white p-3">
        <table className="w-full min-w-[40rem] border-separate border-spacing-1 text-center">
          <thead><tr>
            <th scope="col" className="px-2 text-left">Time</th>
            {days.map(([day, name]) => <th key={day} scope="col">
              <button type="button" title={`Choose or clear all of ${name}`} className={head}
                onClick={() => toggle(hours.map((h) => key(day, h)))}>{name}</button>
            </th>)}
          </tr></thead>
          <tbody>
            {hours.map((hour) => <tr key={hour}>
              <th scope="row">
                <button type="button" title="Choose or clear this time on every day" className={`${head} whitespace-nowrap !text-left`}
                  onClick={() => toggle(days.map(([day]) => key(day, hour)))}>{clock(hour)} – {clock(hour + 1)}</button>
              </th>
              {days.map(([day, name]) => {
                const on = chosen.has(key(day, hour));
                return <td key={day}>
                  <button type="button" aria-pressed={on} aria-label={`${name} ${clock(hour)}`} onClick={() => toggle([key(day, hour)])}
                    className={`block h-10 w-full rounded-xl border-2 font-bold ${on ? "border-deep bg-deep text-white" : "border-blush bg-cream hover:border-rose"}`}>{on && "✓"}</button>
                </td>;
              })}
            </tr>)}
          </tbody>
        </table>
      </div>
      {alert}
      <div className="flex flex-wrap items-center gap-4">
        <button className="btn !bg-deep" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save slots"}</button>
        <p role="status">{saved ? "Saved. Patients can now ask for these slots." : `${chosen.size} slots chosen each week`}</p>
      </div>
    </div>
  );
}
