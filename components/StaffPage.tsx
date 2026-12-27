"use client";
import { type ReactNode, useEffect, useState } from "react";
import { type Clinic, myClinics, signOut } from "@/lib.supabase-browser";

// Top bar for signed-in pages. Sends anyone without a clinic to the login page.
export default function StaffPage({ children }: { children: (clinic: Clinic) => ReactNode }) {
  const [clinics, setClinics] = useState<Clinic[]>([]);
  const [clinicId, setClinicId] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    myClinics().then((list) => {
      if (list.length === 0) return window.location.replace("/login");
      const last = localStorage.getItem("nivara-clinic");
      setClinics(list);
      setClinicId((list.find((c) => c.id === last) ?? list[0]).id);
    }).catch((e: Error) => setError(e.message));
  }, []);

  function choose(id: string) {
    localStorage.setItem("nivara-clinic", id);
    setClinicId(id);
  }

  const clinic = clinics.find((c) => c.id === clinicId);
  if (!clinic) return <main className="p-10 text-lg" role={error ? "alert" : undefined}>{error || "Loading…"}</main>;
  const manager = clinic.role === "owner" || clinic.role === "admin";

  return (
    <main className="min-h-screen pb-16">
      <nav className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 bg-cream/90 px-5 py-3 backdrop-blur md:px-10">
        <a href="/" className="flex items-center gap-2 text-2xl font-extrabold text-deep">
          <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 21C5 16 2 12.5 2 8.5a5 5 0 0 1 10-1 5 5 0 0 1 10 1c0 4-3 7.500-10 12.500Z" /><path d="M12 8v6M9 11h6" /></svg>
          <span className="hidden sm:inline">NIVARA</span>
        </a>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 font-semibold">
          {clinics.length > 1 ? (
            <select aria-label="Clinic" className="field !w-auto" value={clinicId} onChange={(e) => choose(e.target.value)}>
              {clinics.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          ) : <span>{clinic.name}</span>}
          <span className="rounded-full bg-blush px-3 py-1 text-deep">{clinic.role}</span>
          <a href="/bookings" className="text-deep">Bookings</a>
          <a href="/virtual" className="text-deep">Requests</a>
          {manager && <a href="/team" className="text-deep">Team</a>}
          <button className="text-deep underline" onClick={signOut}>Sign out</button>
        </div>
      </nav>
      <div key={clinic.id} className="grid gap-8 px-5 md:px-10">{children(clinic)}</div>
    </main>
  );
}
