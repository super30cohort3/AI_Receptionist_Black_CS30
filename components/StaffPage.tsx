"use client";
import { type ReactNode, useEffect, useState } from "react";
import AdminNixi from "@/components/AdminNixi";
import JoinRequests from "@/components/JoinRequests";
import SlotPicker from "@/components/SlotPicker";
import { type Clinic, myClinics, signOut, supabase } from "@/lib.supabase-browser";

// Top bar for signed-in pages. Sends anyone without a clinic to the login page.
export default function StaffPage({ children }: { children: (clinic: Clinic) => ReactNode }) {
  const [clinics, setClinics] = useState<Clinic[]>([]);
  const [clinicId, setClinicId] = useState("");
  const [error, setError] = useState("");
  const [newDoctor, setNewDoctor] = useState(""); // A doctor who has not chosen any slots yet.
  const isDoctor = clinics.find((c) => c.id === clinicId)?.role === "doctor";

  useEffect(() => {
    myClinics().then((list) => {
      if (list.length === 0) return window.location.replace("/login");
      const last = localStorage.getItem("nivara-clinic");
      setClinics(list);
      setClinicId((list.find((c) => c.id === last) ?? list[0]).id);
    }).catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    setNewDoctor("");
    if (!isDoctor) return;
    let left = false;
    // The database shows a doctor only their own row.
    supabase().from("doctors").select("id, doctor_availability(id)").eq("clinic_id", clinicId).eq("active", true)
      .maybeSingle<{ id: string; doctor_availability: { id: string }[] }>()
      .then(({ data }) => { if (!left && data?.doctor_availability.length === 0) setNewDoctor(data.id); });
    return () => { left = true; };
  }, [clinicId, isDoctor]);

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
          <a href="/slots" className="text-deep">Slots</a>
          {!isDoctor && <a href="/calls" className="text-deep">Calls</a>}
          {manager && <a href="/conversations" className="text-deep">Conversations</a>}
          {manager && <a href="/team" className="text-deep">Team</a>}
          <button className="text-deep underline" onClick={signOut}>Sign out</button>
        </div>
      </nav>
      <div key={clinic.id} className="grid grid-cols-1 gap-8 px-5 md:px-10">
        {manager && <JoinRequests clinic={clinic} />}
        {newDoctor ? (
          <section className="card mt-6 grid min-w-0 gap-5 p-6 text-lg md:p-10">
            <h1 className="text-4xl font-extrabold text-deep">Which slots are you available for?</h1>
            <p>Click each hour you can see patients, then save. It repeats every week, and you can change it later on the Slots page. Until you choose, nobody can book you.</p>
            <SlotPicker doctorId={newDoctor} onSaved={() => window.location.assign("/slots")} />
          </section>
        ) : children(clinic)}
      </div>
      {manager && <AdminNixi clinic={clinic} />}
    </main>
  );
}
