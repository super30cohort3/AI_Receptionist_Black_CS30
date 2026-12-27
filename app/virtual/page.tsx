"use client";
import { useCallback, useEffect, useState } from "react";
import StaffPage from "@/components/StaffPage";
import { type Clinic, signOut, supabase } from "@/lib.supabase-browser";
import CallLogs, { type Call } from "./CallLogs";
import ChangeHistory from "./ChangeHistory";

type Named = { name: string } | null;
type Request = {
  id: string; request_type: "new" | "reschedule" | "cancel"; status: string;
  patient_name: string; patient_phone: string; proposed_start: string | null;
  reviewed_at: string | null; reviewed_by: string | null;
  doctors: Named; services: Named;
  appointments: { starts_at: string; doctors: Named; services: Named } | null;
};
type Data = { pending: Request[]; reviewed: Request[]; calls: Call[]; names: Record<string, string> };

const typeNames = { new: "New booking", reschedule: "Reschedule", cancel: "Cancellation" };
const columns = `id, request_type, status, patient_name, patient_phone, proposed_start, reviewed_at, reviewed_by,
  doctors(name), services(name), appointments(starts_at, doctors(name), services(name))`;

export default function VirtualPage() {
  return <StaffPage>{(clinic) => <Requests clinic={clinic} />}</StaffPage>;
}

function Requests({ clinic }: { clinic: Clinic }) {
  const [data, setData] = useState<Data>();
  const [busyId, setBusyId] = useState("");
  const [loadError, setLoadError] = useState("");
  const [reviewError, setReviewError] = useState("");

  const manager = clinic.role === "owner" || clinic.role === "admin";
  // Doctors only receive their own requests from the database, so they can decide all they see.
  const canReview = manager || clinic.role === "doctor";

  const load = useCallback(async () => {
    const db = supabase();
    const requests = () => db.from("pending_changes").select(columns).eq("clinic_id", clinic.id);
    const [pending, reviewed, calls, staff] = await Promise.all([
      requests().eq("status", "pending").gt("expires_at", new Date().toISOString())
        .order("created_at").limit(200).returns<Request[]>(),
      requests().in("status", ["accepted", "rejected"])
        .order("reviewed_at", { ascending: false }).limit(20).returns<Request[]>(),
      db.from("call_logs").select("id, caller_phone, call_time, duration_seconds, summary")
        .eq("clinic_id", clinic.id).order("call_time", { ascending: false }).limit(50),
      db.rpc("list_clinic_staff", { p_clinic_id: clinic.id }),
    ]);
    if (pending.error || reviewed.error || calls.error)
      return setLoadError("Could not load the requests. Check your internet and refresh the page.");
    setLoadError("");
    const people: { user_id: string; full_name: string }[] = staff.data ?? [];
    setData({ pending: pending.data, reviewed: reviewed.data, calls: calls.data,
      names: Object.fromEntries(people.map((p) => [p.user_id, p.full_name])) });
  }, [clinic.id]);

  // Load now, then look for new requests every 30 seconds.
  useEffect(() => {
    load();
    const timer = setInterval(load, 30_000);
    return () => clearInterval(timer);
  }, [load]);

  async function review(requestId: string, decision: "accepted" | "rejected") {
    setBusyId(requestId); setReviewError("");
    try {
      const { data: auth } = await supabase().auth.getSession();
      if (!auth.session) return signOut();
      const r = await fetch("/api/appointment-requests/review", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${auth.session.access_token}` },
        body: JSON.stringify({ requestId, decision }),
      });
      if (!r.ok) setReviewError((await r.json()).error);
      await load();
    } catch {
      setReviewError("Could not save your decision. Please try again.");
    } finally {
      setBusyId("");
    }
  }

  const showTime = (iso: string) =>
    new Date(iso).toLocaleString("en-IN", { timeZone: clinic.timezone, dateStyle: "medium", timeStyle: "short" });
  const time = (r: Request) => showTime((r.proposed_start ?? r.appointments?.starts_at)!);

  function change(r: Request) {
    if (r.request_type === "new") return `Booked for ${time(r)}`;
    if (r.request_type === "reschedule") return `Moved to ${time(r)}`;
    return `Booking on ${time(r)} cancelled`;
  }

  const error = reviewError || loadError;
  const alert = error && <p role="alert" className="rounded-3xl bg-blush p-5 text-lg font-bold text-deep">{error}</p>;
  if (!data) return alert || <p className="text-lg">Loading requests…</p>;
  const { pending, reviewed, calls, names } = data;

  return <>
    <header className="flex items-end justify-between gap-6 overflow-hidden rounded-[2rem] bg-blush px-6 md:px-12">
      <div className="self-center py-10">
        <h1 className="text-4xl font-extrabold leading-tight text-deep md:text-6xl">Pending requests ({pending.length})</h1>
        <p className="mt-3 text-lg md:text-2xl">Requests from Nixi, waiting for approval.</p>
      </div>
      <img src="/spin/0.webp" alt="" className="hidden h-64 w-56 object-cover object-top md:block" />
    </header>

    {alert}

    <section className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
      {pending.length === 0 && <p className="card col-span-full p-10 text-center text-2xl font-bold text-deep">All done! No requests are waiting.</p>}
      {pending.map((r) => (
        <div key={r.id} className="card flex flex-col p-6 text-lg md:p-8">
          <p className="self-start rounded-full bg-white px-4 py-1 font-bold text-deep">{typeNames[r.request_type]}</p>
          <h2 className="mt-5 text-3xl font-extrabold">{r.patient_name}</h2>
          <p className="mt-1">{r.patient_phone}</p>

          <div className="mb-6 mt-5 rounded-3xl bg-white p-5">
            <p className="text-2xl font-bold text-deep">{time(r)}</p>
            {r.request_type === "reschedule" && r.appointments && <p className="mt-1">Now booked: {showTime(r.appointments.starts_at)}</p>}
            <p className="mt-1">{(r.services ?? r.appointments?.services)?.name ?? "No service chosen"}</p>
            <p>Doctor: {(r.doctors ?? r.appointments?.doctors)?.name ?? "Not listed"}</p>
          </div>

          {canReview ? (
            <div className="mt-auto grid grid-cols-2 gap-3">
              <button className="btn !bg-deep" disabled={busyId !== ""} onClick={() => review(r.id, "accepted")}>{busyId === r.id ? "Saving…" : "Accept"}</button>
              <button className="rounded-full border-2 border-rose px-6 py-3 font-bold text-deep" disabled={busyId !== ""} onClick={() => review(r.id, "rejected")}>Reject</button>
            </div>
          ) : (
            <p className="mt-auto">View only: you can&apos;t accept or reject this request.</p>
          )}
        </div>
      ))}
    </section>

    <div className={manager ? "grid gap-6 lg:grid-cols-2" : "grid gap-6"}>
      <section className="card p-6 md:p-10">
        <h2 className="text-3xl font-extrabold text-deep">Reviewed</h2>
        {reviewed.length === 0 && <p className="mt-4 text-lg">Accepted and rejected requests will show here.</p>}
        <div className="mt-6 grid gap-4">
          {reviewed.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 rounded-3xl bg-white p-6 text-lg">
              <div>
                <p className="text-xl font-bold">{r.patient_name}</p>
                <p>{typeNames[r.request_type]}</p>
              </div>
              <p className={`rounded-full border-2 border-deep px-4 py-1 font-bold ${r.status === "accepted" ? "bg-deep text-white" : "text-deep"}`}>{r.status}</p>
            </div>
          ))}
        </div>
      </section>
      {manager && <ChangeHistory changes={reviewed.map((r) => ({
        id: r.id, patient: r.patient_name, decision: r.status, change: change(r),
        by: names[r.reviewed_by ?? ""] ?? "a staff member", when: r.reviewed_at ? showTime(r.reviewed_at) : "",
      }))} />}
    </div>

    {clinic.role !== "doctor" && <CallLogs calls={calls} showTime={showTime} />}
  </>;
}
