"use client";
import { useEffect, useState } from "react";
import StaffPage from "@/components/StaffPage";
import { type Clinic, supabase } from "@/lib.supabase-browser";

type Booking = {
  id: string; starts_at: string; ends_at: string; status: "confirmed" | "completed";
  patients: { full_name: string; phone: string } | null;
  doctors: { name: string } | null;
  services: { name: string } | null;
};

const DAY = 86_400_000;
// Days are written as "2026-12-27", the same way the date box does.
const move = (day: string, days: number) => new Date(Date.parse(day) + days * DAY).toISOString().slice(0, 10);

export default function BookingsPage() {
  return <StaffPage>{(clinic) => <Bookings clinic={clinic} />}</StaffPage>;
}

function Bookings({ clinic }: { clinic: Clinic }) {
  const dayOf = (time: string | number) => new Date(time).toLocaleDateString("en-CA", { timeZone: clinic.timezone });
  const showTime = (iso: string) =>
    new Date(iso).toLocaleTimeString("en-IN", { timeZone: clinic.timezone, hour: "numeric", minute: "2-digit" });

  const today = dayOf(Date.now());
  const [day, setDay] = useState(today);
  const [loaded, setLoaded] = useState<{ day: string; bookings: Booking[] }>();
  const [error, setError] = useState("");

  // Load the chosen day now, then look for new bookings every 30 seconds.
  useEffect(() => {
    let left = false;
    async function load() {
      // Ask for a day extra on each side, then keep the bookings that fall on this day in the clinic's timezone.
      const { data, error } = await supabase().from("appointments")
        .select("id, starts_at, ends_at, status, patients(full_name, phone), doctors(name), services(name)")
        .eq("clinic_id", clinic.id).in("status", ["confirmed", "completed"])
        .gte("starts_at", move(day, -1)).lt("starts_at", move(day, 2))
        .order("starts_at").returns<Booking[]>();
      if (left) return;
      if (error) return setError("Could not load the bookings. Check your internet and refresh the page.");
      setError("");
      setLoaded({ day, bookings: data.filter((b) => dayOf(b.starts_at) === day) });
    }
    load();
    const timer = setInterval(load, 30_000);
    return () => { left = true; clearInterval(timer); };
  }, [clinic.id, clinic.timezone, day]);

  const bookings = loaded?.day === day ? loaded.bookings : undefined;
  const dayName = new Date(day).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const step = "rounded-full border-2 border-rose px-5 py-2 font-bold text-deep disabled:opacity-50";

  return <>
    <header className="flex items-end justify-between gap-6 overflow-hidden rounded-[2rem] bg-blush px-6 md:px-12">
      <div className="self-center py-10">
        <h1 className="text-4xl font-extrabold leading-tight text-deep md:text-6xl">Bookings{bookings && ` (${bookings.length})`}</h1>
        <p className="mt-3 text-lg md:text-2xl">{day === today && "Today, "}{dayName}</p>
      </div>
      <img src="/spin/0.webp" alt="" className="hidden h-64 w-56 object-cover object-top md:block" />
    </header>

    <div className="flex flex-wrap items-center gap-3 text-lg">
      <button className={step} onClick={() => setDay(move(day, -1))}>← Previous day</button>
      <input type="date" aria-label="Day" className="field !w-auto" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} />
      <button className={step} onClick={() => setDay(move(day, 1))}>Next day →</button>
      <button className={step} disabled={day === today} onClick={() => setDay(today)}>Today</button>
    </div>

    {error && <p role="alert" className="rounded-3xl bg-blush p-5 text-lg font-bold text-deep">{error}</p>}
    {!bookings && !error && <p className="text-lg">Loading bookings…</p>}

    {bookings && (
      <section className="card p-6 md:p-10">
        {bookings.length === 0 && <>
          <p className="text-2xl font-bold text-deep">No bookings on this day.</p>
          <p className="mt-2 text-lg">When a request is accepted on the Requests page, it shows here on its day.</p>
        </>}
        <div className="grid gap-4">
          {bookings.map((b) => (
            <div key={b.id} className="grid gap-3 rounded-3xl bg-white p-6 text-lg md:grid-cols-[14rem_1fr_1fr_auto] md:items-center md:gap-6">
              <p className="text-xl font-bold text-deep">{showTime(b.starts_at)} – {showTime(b.ends_at)}</p>
              <div>
                <p className="text-xl font-bold">{b.patients?.full_name ?? "Name not available"}</p>
                <p>{b.patients?.phone}</p>
              </div>
              <div>
                <p>Doctor: {b.doctors?.name ?? "Not listed"}</p>
                <p>{b.services?.name ?? "No service chosen"}</p>
              </div>
              <p className="justify-self-start rounded-full bg-blush px-4 py-1 font-bold text-deep">{b.status}</p>
            </div>
          ))}
        </div>
      </section>
    )}
  </>;
}
