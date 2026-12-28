"use client";
import { useCallback, useEffect, useState } from "react";
import SlotPicker from "@/components/SlotPicker";
import StaffPage from "@/components/StaffPage";
import { type Clinic, supabase } from "@/lib.supabase-browser";

type State = "free" | "booked" | "waiting" | "past";
type Row = { doctor_id: string; doctor_name: string; slot_start: string | null; state: State | null };

const looks: Record<State, [string, string]> = {
  free: ["Free", "bg-emerald-100 text-emerald-900"],
  waiting: ["Waiting for approval", "bg-amber-100 text-amber-900"],
  booked: ["Booked", "bg-deep text-white"],
  past: ["Time passed", "bg-stone-100 text-stone-600"],
};
const move = (day: string, days: number) => new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);

export default function SlotsPage() {
  return <StaffPage>{(clinic) => <Slots clinic={clinic} />}</StaffPage>;
}

function Slots({ clinic }: { clinic: Clinic }) {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: clinic.timezone });
  const [day, setDay] = useState(today);
  const [loaded, setLoaded] = useState<{ day: string; rows: Row[] }>();
  const [error, setError] = useState("");
  const [picked, setPicked] = useState("");

  const load = useCallback(async () => {
    const { data, error } = await supabase().rpc("get_day_slots", { p_clinic_id: clinic.id, p_date: day });
    if (error) return setError("Could not load the slots. Check your internet and refresh the page.");
    setError("");
    setLoaded({ day, rows: data });
  }, [clinic.id, day]);

  // Load now, then look for changes every 30 seconds.
  useEffect(() => {
    load();
    const timer = setInterval(load, 30_000);
    window.addEventListener("nivara-staff-changed", load);
    return () => { clearInterval(timer); window.removeEventListener("nivara-staff-changed", load); };
  }, [load]);

  const rows = loaded?.day === day ? loaded.rows : undefined;
  const doctors = [...new Map((loaded?.rows ?? []).map((r) => [r.doctor_id, r.doctor_name]))];
  const times = [...new Set((rows ?? []).flatMap((r) => r.slot_start ?? []))].sort();
  const stateOf = (doctor: string, time: string) =>
    rows?.find((r) => r.doctor_id === doctor && r.slot_start === time)?.state;
  const showTime = (iso: string, addHours = 0) => new Date(Date.parse(iso) + addHours * 3_600_000)
    .toLocaleTimeString("en-IN", { timeZone: clinic.timezone, hour: "numeric", minute: "2-digit" });
  const dayName = new Date(day).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" });

  const canEdit = clinic.role !== "receptionist";
  const doctorId = doctors.some(([id]) => id === picked) ? picked : doctors[0]?.[0];
  const step = "rounded-full border-2 border-rose px-5 py-2 font-bold text-deep disabled:opacity-50";

  return <>
    <h1 className="mt-6 text-4xl font-extrabold text-deep">Doctor slots</h1>
    {error && <p role="alert" className="rounded-3xl bg-blush p-5 text-lg font-bold text-deep">{error}</p>}

    <section className="card grid min-w-0 gap-5 p-6 text-lg md:p-10">
      <h2 className="text-3xl font-extrabold text-deep">{day === today && "Today, "}{dayName}</h2>
      <div className="flex flex-wrap items-center gap-3">
        <button className={step} onClick={() => setDay(move(day, -1))}>← Previous day</button>
        <input type="date" aria-label="Day" className="field !w-auto" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} />
        <button className={step} onClick={() => setDay(move(day, 1))}>Next day →</button>
        <button className={step} disabled={day === today} onClick={() => setDay(today)}>Today</button>
      </div>
      {!rows && !error && <p>Loading slots…</p>}
      {rows && doctors.length === 0 && <p className="font-bold">No doctors have joined this clinic yet.</p>}
      {rows && doctors.length > 0 && times.length === 0 && <p className="font-bold">No doctor has slots on this day.</p>}
      {times.length > 0 && <div className="overflow-x-auto rounded-3xl bg-white p-3">
        <table className="w-full border-separate border-spacing-1 text-center">
          <thead><tr>
            <th scope="col" className="p-2 text-left">Time</th>
            {doctors.map(([id, name]) => <th key={id} scope="col" className="min-w-36 p-2 text-deep">{name}</th>)}
          </tr></thead>
          <tbody>
            {times.map((time) => <tr key={time}>
              <th scope="row" className="whitespace-nowrap p-2 text-left">{showTime(time)} – {showTime(time, 1)}</th>
              {doctors.map(([id]) => {
                const state = stateOf(id, time);
                return <td key={id} className={`rounded-xl p-2 font-semibold ${state ? looks[state][1] : ""}`}>
                  {state ? looks[state][0] : <span aria-label="Not available">–</span>}
                </td>;
              })}
            </tr>)}
          </tbody>
        </table>
      </div>}
    </section>

    {canEdit && doctorId && <section className="card grid min-w-0 gap-5 p-6 text-lg md:p-10">
      <h2 className="text-3xl font-extrabold text-deep">{clinic.role === "doctor" ? "Your weekly slots" : "Weekly slots"}</h2>
      <p>Click each hour the doctor is available. It repeats every week. Click a day or a time to choose the whole line. Bookings already accepted do not change.</p>
      {doctors.length > 1 && <label className="font-semibold">Doctor
        <select className="field mt-1" value={doctorId} onChange={(e) => setPicked(e.target.value)}>
          {doctors.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>}
      <SlotPicker key={doctorId} doctorId={doctorId} onSaved={load} />
    </section>}
  </>;
}
