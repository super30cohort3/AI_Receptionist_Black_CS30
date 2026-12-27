"use client";
import { useState } from "react";
import CallLogs from "./CallLogs";
import ChangeHistory, { type Change } from "./ChangeHistory";

const sampleRequests = [
  { id: 1, patient: "Priya Sharma", phone: "90000 00001", doctor: "Dr. Rao", service: "Dental check-up", time: "28 Dec, 5:00 PM", type: "new", change: "New booking: 28 Dec, 5:00 PM", status: "pending" },
  { id: 2, patient: "Arjun Mehta", phone: "90000 00002", doctor: "Dr. Nair", service: "Skin consultation", time: "29 Dec, 11:30 AM", type: "reschedule", change: "28 Dec, 10:00 AM → 29 Dec, 11:30 AM", status: "pending" },
  { id: 3, patient: "Sara Khan", phone: "90000 00003", doctor: "Dr. Rao", service: "Eye test", time: "30 Dec, 4:00 PM", type: "cancel", change: "Booking on 30 Dec, 4:00 PM cancelled", status: "pending" },
];

// Pretend login: change the role with the dropdown until real login is ready.
const roles = ["owner", "admin", "doctor", "receptionist"];
const loggedInDoctor = "Dr. Rao";

export default function VirtualPage() {
  const [role, setRole] = useState("owner");
  const [requests, setRequests] = useState(sampleRequests);
  const [changes, setChanges] = useState<Change[]>([]);

  function canReview(doctor: string) {
    if (role === "owner" || role === "admin") return true;
    return role === "doctor" && doctor === loggedInDoctor;
  }

  function review(id: number, status: string) {
    setRequests(requests.map((r) => (r.id === id ? { ...r, status } : r)));

    const request = requests.find((r) => r.id === id);
    if (!request) return;
    const by = role === "doctor" ? loggedInDoctor : role;
    const when = new Date().toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
    setChanges([{ id, patient: request.patient, decision: status, change: request.change, by, when }, ...changes]);
  }

  const pending = requests.filter((r) => r.status === "pending");
  const reviewed = requests.filter((r) => r.status !== "pending");

  return (
    <main className="mx-auto max-w-3xl p-8">
      <h1 className="text-3xl font-bold text-deep">Pending requests ({pending.length})</h1>
      <p className="mt-2">Requests from Nixi, waiting for approval.</p>

      <label className="mt-4 block">
        Testing as:{" "}
        <select className="rounded border border-deep p-2" value={role} onChange={(e) => setRole(e.target.value)}>
          {roles.map((name) => <option key={name}>{name}</option>)}
        </select>
      </label>

      {pending.map((r) => (
        <div key={r.id} className="card mt-6 p-6">
          <p className="text-xl font-bold">{r.patient}</p>
          <p>{r.phone}</p>
          <p>{r.service}, {r.time}</p>
          <p>Doctor: {r.doctor}</p>
          <p className="mt-2 font-bold text-deep">Type: {r.type}</p>
          {canReview(r.doctor) ? (
            <div className="mt-4 flex gap-3">
              <button className="btn" onClick={() => review(r.id, "accepted")}>Accept</button>
              <button className="rounded-full border border-deep px-6 font-bold text-deep" onClick={() => review(r.id, "rejected")}>Reject</button>
            </div>
          ) : (
            <p className="mt-4">View only: you can&apos;t accept or reject this request.</p>
          )}
        </div>
      ))}

      <h2 className="mt-10 text-2xl font-bold text-deep">Reviewed ({reviewed.length})</h2>
      {reviewed.map((r) => (
        <p key={r.id} className="mt-3">{r.patient}, {r.type}: <b>{r.status}</b></p>
      ))}

      {(role === "owner" || role === "admin") && <ChangeHistory changes={changes} />}
      {role !== "doctor" && <CallLogs />}
    </main>
  );
}