"use client";
import { useCallback, useEffect, useState } from "react";
import { type Clinic, supabase } from "@/lib.supabase-browser";

type Joiner = { id: string; full_name: string; email: string; role: string; listed_doctor: string | null; asked_at: string };

// The message an owner or admin sees when someone has used a joining code.
export default function JoinRequests({ clinic }: { clinic: Clinic }) {
  const [joiners, setJoiners] = useState<Joiner[]>([]);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const { data, error } = await supabase().rpc("list_join_requests", { p_clinic_id: clinic.id });
    if (!error) setJoiners(data);
  }, [clinic.id]);

  // Look now, then every 30 seconds.
  useEffect(() => {
    load();
    const timer = setInterval(load, 30_000);
    return () => clearInterval(timer);
  }, [load]);

  async function review(id: string, decision: "confirmed" | "declined") {
    setBusyId(id); setError("");
    const { error } = await supabase().rpc("review_join_request", { p_request_id: id, p_decision: decision });
    if (error) setError(error.code === "P0001" ? error.message : "Could not save your decision. Please try again.");
    else window.dispatchEvent(new Event("nivara-staff-changed"));
    await load();
    setBusyId("");
  }

  if (joiners.length === 0 && !error) return null;
  return (
    <section aria-label="People waiting to join" className="mt-4 grid gap-4 rounded-[2rem] border-2 border-deep bg-white p-6 text-lg md:p-8">
      {error && <p role="alert" className="font-bold text-deep">{error}</p>}
      {joiners.map((j) => (
        <div key={j.id} role="status" className="flex flex-wrap items-center justify-between gap-5">
          <div className="min-w-0">
            <h2 className="text-2xl font-extrabold text-deep">{j.full_name} wants to join as {j.role === "admin" ? "an admin" : `a ${j.role}`}</h2>
            <p className="break-words">{j.email}</p>
            {j.listed_doctor && <p>Will use the login for {j.listed_doctor}</p>}
            <p className="mt-1">Confirm only if you know this person. They can&apos;t see anything until you do.</p>
          </div>
          <div className="flex flex-wrap gap-3">
            <button className="btn !bg-deep" disabled={busyId !== ""} onClick={() => review(j.id, "confirmed")}>{busyId === j.id ? "Saving…" : "Confirm"}</button>
            <button className="rounded-full border-2 border-rose px-6 py-3 font-bold text-deep" disabled={busyId !== ""} onClick={() => review(j.id, "declined")}>Decline</button>
          </div>
        </div>
      ))}
    </section>
  );
}
