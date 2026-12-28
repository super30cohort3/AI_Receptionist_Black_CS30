"use client";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { createClinic, type JoinRequest, joinClinic, myClinics, myJoinRequests, openAccount, signOut, supabase } from "@/lib.supabase-browser";

// signin: has an account. join: new staff with a code. finish: signed in, but in no clinic yet.
// waiting: used a code, and the clinic has not confirmed them yet.
type Mode = "loading" | "signin" | "join" | "finish" | "waiting";

const Field = ({ label, ...input }: { label: string } & React.InputHTMLAttributes<HTMLInputElement>) => (
  <label className="block font-semibold">{label}<input className="field mt-1" required maxLength={200} {...input} /></label>
);

export default function Login() {
  const [mode, setMode] = useState<Mode>("loading");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [saved, setSaved] = useState<Record<string, string>>({});

  const [requests, setRequests] = useState<JoinRequest[]>([]);

  // Sends people with a clinic to their page, and everyone else to the right form.
  async function route() {
    if ((await myClinics()).length > 0) return window.location.replace("/virtual");
    const { data } = await supabase().auth.getSession();
    setSaved(data.session?.user.user_metadata ?? {});
    if (!data.session) return setMode("signin");
    const asked = await myJoinRequests();
    setRequests(asked);
    setMode(asked.some((r) => !r.declined) ? "waiting" : "finish");
  }

  useEffect(() => {
    route().catch((e: Error) => { setMessage(e.message); setMode("signin"); });
  }, []);

  // While waiting, look every 15 seconds and go in as soon as the clinic confirms.
  useEffect(() => {
    if (mode !== "waiting") return;
    const timer = setInterval(() => route().catch(() => {}), 15_000);
    return () => clearInterval(timer);
  }, [mode]);

  function onSubmit(action: (get: (name: string) => string) => Promise<void>) {
    return async (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      const data = new FormData(e.currentTarget);
      setBusy(true); setMessage("");
      try { await action((name) => String(data.get(name) ?? "").trim()); }
      catch (x) { setMessage((x as Error).message); }
      setBusy(false);
    };
  }

  const signIn = onSubmit(async (get) => {
    const { error } = await supabase().auth.signInWithPassword({ email: get("email"), password: get("password") });
    if (error?.code === "email_not_confirmed") throw new Error("Please confirm your email first. Check your inbox.");
    if (error) throw new Error("Wrong email or password.");
    await route();
  });

  const join = onSubmit(async (get) => {
    const ready = await openAccount(get("email"), get("password"), { full_name: get("name") });
    if (!ready) {
      setMode("signin");
      return setMessage("Check your email to confirm your address. Then sign in here and enter your code.");
    }
    try { await joinClinic(get("code"), get("name")); }
    catch (x) { await route(); throw x; } // The account exists now, so only the code is asked again.
    await route();
  });

  const useCode = onSubmit(async (get) => { await joinClinic(get("code"), get("name")); await route(); });
  const newClinic = onSubmit(async (get) => {
    await createClinic(get("clinic"), get("city"), saved.clinic_phone ?? null);
    await route();
  });

  const button = (text: string) => <button className="btn !bg-deep" disabled={busy}>{busy ? "Please wait…" : text}</button>;
  const tab = (name: Mode, text: string): ReactNode => (
    <button type="button" aria-pressed={mode === name} onClick={() => { setMode(name); setMessage(""); }}
      className={`rounded-full px-4 py-2 font-bold ${mode === name ? "bg-deep text-white" : "text-deep"}`}>{text}</button>
  );

  return (
    <main className="mx-auto max-w-lg px-5 py-8">
      <a href="/" className="font-bold text-deep">← Back to home</a>
      <h1 className="mt-6 text-4xl font-extrabold text-deep">Staff login</h1>
      <p className="mb-6 mt-2">For clinics that use NIVARA.</p>

      {message && <p role="alert" className="mb-6 rounded-3xl bg-blush p-5 font-bold text-deep">{message}</p>}
      {mode === "loading" && <p>Loading…</p>}

      {(mode === "signin" || mode === "join") && <>
        <div className="mb-6 grid grid-cols-2 rounded-full bg-blush p-1">{tab("signin", "Sign in")}{tab("join", "Join my clinic")}</div>
        {mode === "signin" ? (
          <form key="signin" onSubmit={signIn} className="card grid gap-5 p-6 md:p-8">
            <Field label="Email" name="email" type="email" autoComplete="email" />
            <Field label="Password" name="password" type="password" autoComplete="current-password" />
            {button("Sign in")}
          </form>
        ) : (
          <form key="join" onSubmit={join} className="card grid gap-5 p-6 md:p-8">
            <p>Ask your clinic&apos;s owner or admin for a joining code.</p>
            <Field label="Joining code" name="code" placeholder="XXXX-XXXX-XXXX" autoComplete="off" />
            <Field label="Your name" name="name" autoComplete="name" />
            <Field label="Email" name="email" type="email" autoComplete="email" />
            <Field label="Password (8 or more characters)" name="password" type="password" minLength={8} autoComplete="new-password" />
            {button("Join my clinic")}
          </form>
        )}
        <p className="mt-6 text-center">New organisation? <a href="/join" className="font-bold text-deep underline">Register here</a></p>
      </>}

      {mode === "waiting" && <div className="grid gap-6">
        {requests.filter((r) => !r.declined).map((r, i) => (
          <section key={i} role="status" className="card grid gap-3 p-6 md:p-8">
            <h2 className="text-2xl font-extrabold text-deep">Waiting for {r.clinic_name} to confirm you</h2>
            <p>You asked to join as {r.role === "admin" ? "an admin" : `a ${r.role}`}. The clinic&apos;s owner or admin will see a message to confirm you. This page opens by itself when they do.</p>
          </section>
        ))}
        <button className="font-bold text-deep underline" onClick={signOut}>Sign out</button>
      </div>}

      {mode === "finish" && <div className="grid gap-6">
        {requests[0]?.declined && <p role="status" className="rounded-3xl bg-blush p-5 font-bold text-deep">{requests[0].clinic_name} did not confirm your request to join. If this is a mistake, ask them for a new code.</p>}
        <p>You are signed in, but not in a clinic yet. Choose one:</p>
        <form onSubmit={useCode} className="card grid gap-5 p-6 md:p-8">
          <h2 className="text-2xl font-extrabold text-deep">Join a clinic</h2>
          <Field label="Joining code" name="code" placeholder="XXXX-XXXX-XXXX" autoComplete="off" />
          <Field label="Your name" name="name" defaultValue={saved.full_name} autoComplete="name" />
          {button("Join")}
        </form>
        <form onSubmit={newClinic} className="card grid gap-5 p-6 md:p-8">
          <h2 className="text-2xl font-extrabold text-deep">Set up a new clinic</h2>
          <Field label="Clinic name" name="clinic" defaultValue={saved.clinic_name} />
          <Field label="City" name="city" defaultValue={saved.clinic_city} />
          {button("Create clinic")}
        </form>
        <button className="font-bold text-deep underline" onClick={signOut}>Sign out</button>
      </div>}
    </main>
  );
}
