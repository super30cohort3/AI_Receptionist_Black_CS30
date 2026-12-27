export type Change = { id: string; patient: string; decision: string; change: string; by: string; when: string };

export default function ChangeHistory({ changes }: { changes: Change[] }) {
  return (
    <section className="card p-6 md:p-10">
      <h2 className="text-3xl font-extrabold text-deep">Change history</h2>
      {changes.length === 0 && <p className="mt-4 text-lg">No decisions yet.</p>}
      <div className="mt-6 grid gap-4">
        {changes.map((c) => (
          <div key={c.id} className="rounded-3xl bg-white p-6 text-lg">
            <p className="text-xl font-bold">{c.patient}: {c.decision}</p>
            <p className="mt-1">{c.decision === "accepted" ? c.change : "Nothing was changed"}</p>
            <p className="mt-2 text-base text-deep">By {c.by}, {c.when}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
