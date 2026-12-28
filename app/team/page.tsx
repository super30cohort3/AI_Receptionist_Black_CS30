"use client";
import { type FormEvent, useEffect, useState } from "react";
import StaffPage from "@/components/StaffPage";
import { type Clinic, supabase } from "@/lib.supabase-browser";

type Person = { user_id: string; full_name: string; role: string };
type Doctor = { id: string; name: string };

export default function TeamPage() {
  return <StaffPage>{(clinic) => <Team clinic={clinic} />}</StaffPage>;
}

function Team({ clinic }: { clinic: Clinic }) {
  const [staff, setStaff] = useState<Person[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]); // Listed doctors who have no login yet.
  const [role, setRole] = useState("receptionist");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const manager = clinic.role === "owner" || clinic.role === "admin";

  useEffect(() => {
    if (!manager) return;
    const load = () => Promise.all([
      supabase().rpc("list_clinic_staff", { p_clinic_id: clinic.id }),
      supabase().from("doctors").select("id, name").eq("clinic_id", clinic.id).is("user_id", null).order("name"),
    ]).then(([people, unlinked]) => {
      if (people.error || unlinked.error) return setError("Could not load your team. Please refresh the page.");
      setStaff(people.data);
      setDoctors(unlinked.data);
    });
    load();
    // Someone was confirmed in the message at the top of the page.
    window.addEventListener("nivara-staff-changed", load);
    return () => window.removeEventListener("nivara-staff-changed", load);
  }, [clinic.id, manager]);

  async function invite(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const doctorId = new FormData(e.currentTarget).get("doctor") || null;
    setBusy(true); setError(""); setCode("");
    const { data, error } = await supabase().rpc("create_staff_invite",
      { p_clinic_id: clinic.id, p_role: role, p_doctor_id: doctorId });
    setBusy(false);
    if (error) return setError(error.code === "P0001" ? error.message : "Could not create a code. Please try again.");
    setCode(data);
  }

  if (!manager) return <p className="card p-10 text-lg">Only the clinic&apos;s owner or an admin can manage the team.</p>;

  return <>
    <h1 className="mt-6 text-4xl font-extrabold text-deep">Your team</h1>
    {error && <p role="alert" className="rounded-3xl bg-blush p-5 font-bold text-deep">{error}</p>}
    <div className="grid items-start gap-6 lg:grid-cols-2">
      <form onSubmit={invite} className="card grid gap-5 p-6 md:p-10">
        <h2 className="text-3xl font-extrabold text-deep">Add someone</h2>
        <label className="font-semibold">They are a
          <select className="field mt-1" value={role} onChange={(e) => { setRole(e.target.value); setCode(""); }}>
            <option value="receptionist">Receptionist (can view requests)</option>
            <option value="doctor">Doctor (can decide their own requests)</option>
            {clinic.role === "owner" && <option value="admin">Admin (can decide every request)</option>}
          </select>
        </label>
        {role === "doctor" && doctors.length > 0 && <label className="font-semibold">Which doctor?
          <select name="doctor" className="field mt-1" onChange={() => setCode("")}>
            <option value="">A new doctor</option>
            {doctors.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>}
        <button className="btn !bg-deep" disabled={busy}>{busy ? "Please wait…" : "Create joining code"}</button>
        {code && <div role="status" className="rounded-3xl bg-white p-6">
          <p className="select-all text-3xl font-extrabold tracking-wider text-deep">{code}</p>
          <p className="mt-3">Send this only to that person. They open Staff login, then Join my clinic. It works once, for 7 days, and is not shown again. When they use it, you get a message here to confirm them.</p>
        </div>}
      </form>
      <section className="card p-6 md:p-10">
        <h2 className="text-3xl font-extrabold text-deep">People ({staff.length})</h2>
        <div className="mt-6 grid gap-4">
          {staff.map((p) => (
            <div key={p.user_id} className="flex flex-wrap items-center justify-between gap-3 rounded-3xl bg-white p-6 text-lg">
              <p className="text-xl font-bold">{p.full_name}</p>
              <p className="text-deep">{p.role}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  </>;
}
