export type Change = { id: number; patient: string; decision: string; change: string; by: string; when: string };

export default function ChangeHistory({ changes }: { changes: Change[] }) {
  return (
    <section>
      <h2 className="mt-10 text-2xl font-bold text-deep">Change history ({changes.length})</h2>
      {changes.length === 0 && <p className="mt-3">No decisions yet.</p>}
      {changes.map((c) => (
        <div key={c.id} className="card mt-4 p-6">
          <p className="font-bold">{c.patient}: {c.decision}</p>
          <p>{c.decision === "accepted" ? c.change : "Nothing was changed"}</p>
          <p className="mt-2">By {c.by}, {c.when}</p>
        </div>
      ))}
    </section>
  );
}