"use client";
import { useCallback, useEffect, useState } from "react";
import NixiAvatar from "@/components/NixiAvatar";
import { type Clinic, supabase } from "@/lib.supabase-browser";

// Contract: supabase/CALL_EVENTS.md. A row without a status is an older, finished call.
type Status = "incoming" | "connecting" | "connected" | "ended" | "failed";
type Call = {
  id: string; caller_phone: string | null; call_time: string; duration_seconds: number | null;
  status?: Status | null; helpline_phone?: string | null; answered_at?: string | null;
  ended_at?: string | null; outcome?: string | null;
};
const title: Record<Status, string> = { incoming: "Incoming call", connecting: "Connecting", connected: "Call connected", ended: "Call ended", failed: "Connection failed" };
const outcomes: Record<string, string> = { booked: "Appointment booked", enquiry: "Enquiry", disconnected: "Disconnected", unresolved: "Unresolved" };
// A "live" row this old means the end event was lost, so it is not shown as active.
const STALE_MS = 2 * 60 * 60 * 1000;

const isLive = (c: Call, now: number) =>
  (c.status === "incoming" || c.status === "connecting" || c.status === "connected") && now - Date.parse(c.call_time) < STALE_MS;
const clock = (s: number) => [s / 3600, (s / 60) % 60, s % 60].map((n) => String(Math.floor(n)).padStart(2, "0")).join(":");

export default function CallDashboard({ clinic }: { clinic: Clinic }) {
  const [calls, setCalls] = useState<Call[] | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [online, setOnline] = useState(false);
  const [ready, setReady] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const db = supabase();
    const [list, probe] = await Promise.all([
      db.from("call_logs").select("*").eq("clinic_id", clinic.id).order("call_time", { ascending: false }).limit(50),
      db.from("call_logs").select("status").limit(1),
    ]);
    if (list.error) return setError("Could not load calls. Check your internet and refresh the page.");
    setError("");
    setReady(!probe.error);
    setCalls(list.data as Call[]);
  }, [clinic.id]);

  useEffect(() => {
    const db = supabase();
    load();
    // Supabase Realtime is a WebSocket. Reload on each change, and poll in case an event is missed.
    const channel = db.channel(`calls-${clinic.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "call_logs", filter: `clinic_id=eq.${clinic.id}` }, () => load())
      .subscribe((s) => { setOnline(s === "SUBSCRIBED"); if (s === "SUBSCRIBED") load(); });
    const poll = setInterval(load, 15_000);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearInterval(poll); clearInterval(tick); db.removeChannel(channel); };
  }, [clinic.id, load]);

  const when = (iso?: string | null) => iso
    ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "Not recorded";

  if (clinic.role === "doctor") return <p className="card mt-6 p-6">Call activity is visible to owners, admins and receptionists.</p>;
  const live = calls?.filter((c) => isLive(c, now)) ?? [];
  const past = calls?.filter((c) => !isLive(c, now)) ?? [];

  return (
    <div className="mt-6 grid gap-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-4xl text-deep md:text-6xl">Nixi call activity</h1>
        <p role="status" className="font-semibold text-muted">{online && ready ? "Live updates on" : "Live updates unavailable"}</p>
      </header>
      {!ready && <p className="card p-5">Live call tracking is not set up yet. Your backend team needs to apply the call events migration.</p>}
      {error && <p role="alert" className="card p-5">{error}</p>}

      <section aria-live="polite" className="grid gap-5">
        {calls && live.length === 0 && (
          <div className="card grid justify-items-center gap-3 p-8 text-center">
            <div className="h-44 w-44"><NixiAvatar mood="happy" /></div>
            <p className="text-xl font-bold">{online && ready ? "Nixi is waiting for the next call." : "Live call status is not available right now."}</p>
          </div>
        )}
        {live.map((c) => {
          const on = c.status === "connected";
          return (
            <article key={c.id} style={{ animation: "nixi-pop .4s ease" }} className="grid items-center gap-6 rounded-[1.75rem] bg-night p-6 text-white md:grid-cols-[13rem_1fr] md:p-10">
              <div className="mx-auto h-52 w-52 rounded-3xl bg-white"><NixiAvatar mood={on ? "care" : "help"} /></div>
              <div className="grid gap-4">
                <p className="w-fit rounded-full bg-lime px-4 py-1 font-extrabold text-ink">{title[c.status!]}</p>
                <h2 className="text-3xl md:text-4xl">{on ? "Nixi has picked up the call!" : c.status === "incoming" ? "Nixi is receiving a call" : "Connecting the call"}</h2>
                <dl className="grid gap-3 sm:grid-cols-3">
                  <div><dt className="opacity-70">Caller</dt><dd className="text-xl font-bold">{c.caller_phone ?? "Unknown number"}</dd></div>
                  <div><dt className="opacity-70">NIVARA helpline</dt><dd className="text-xl font-bold">{c.helpline_phone ?? "Not provided"}</dd></div>
                  <div><dt className="opacity-70">Duration</dt><dd className="text-3xl font-extrabold tabular-nums text-lime">
                    {on && c.answered_at ? clock(Math.max(0, (now - Date.parse(c.answered_at)) / 1000)) : "00:00:00"}</dd></div>
                </dl>
                <div aria-hidden className="flex h-5 items-center gap-1">
                  {Array.from({ length: 18 }, (_, i) => <span key={i} className="nixi-bar w-1.5 rounded-full bg-lime motion-reduce:!animate-none" style={{ animationDelay: `${(i % 6) * 0.12}s` }} />)}
                </div>
              </div>
            </article>
          );
        })}
      </section>

      <section className="card p-6 md:p-10">
        <h2 className="text-3xl text-deep">Recent calls</h2>
        {!calls && !error && <p className="mt-4">Loading…</p>}
        {calls && past.length === 0 && <p className="mt-4">No completed calls yet.</p>}
        <ul className="mt-4 divide-y divide-dusty">
          {past.map((c) => {
            // A stale live row has no known ending.
            const state = c.status === "failed" ? title.failed : !c.status || c.status === "ended" ? title.ended : "End not reported";
            return (
              <li key={c.id} className="grid gap-2 py-4 md:grid-cols-[1fr_1fr_auto] md:items-center">
                <div><p className="text-lg font-bold">{c.caller_phone ?? "Unknown number"}</p><p className="text-muted">To {c.helpline_phone ?? "number not recorded"}</p></div>
                <div><p>Started {when(c.call_time)}</p><p>Finished {when(c.ended_at)}</p>
                  {c.duration_seconds != null && <p className="text-deep">Duration {clock(c.duration_seconds)}</p>}</div>
                <div className="flex flex-wrap gap-2"><span className="rounded-full bg-blush px-3 py-1 font-semibold">{state}</span>
                  {c.outcome && <span className="rounded-full border border-dusty px-3 py-1">{outcomes[c.outcome] ?? c.outcome}</span>}</div>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
