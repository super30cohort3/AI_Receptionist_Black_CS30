export type Call = { id: string; caller_phone: string | null; call_time: string; duration_seconds: number | null; summary: string | null };

const length = (seconds: number) => `${Math.floor(seconds / 60)} min ${seconds % 60} sec`;

export default function CallLogs({ calls, showTime }: { calls: Call[]; showTime: (iso: string) => string }) {
  return (
    <section className="card p-6 md:p-10">
      <h2 className="text-3xl font-extrabold text-deep">Call logs</h2>
      {calls.length === 0 && <p className="mt-4 text-lg">No calls yet.</p>}
      <div className="mt-6 grid gap-4">
        {calls.map((c) => (
          <div key={c.id} className="grid gap-2 rounded-3xl bg-white p-6 text-lg md:grid-cols-[11rem_14rem_1fr] md:items-center md:gap-6">
            <p className="text-xl font-bold">{c.caller_phone ?? "Unknown number"}</p>
            <div>
              <p>{showTime(c.call_time)}</p>
              {c.duration_seconds !== null && <p className="text-base text-deep">{length(c.duration_seconds)}</p>}
            </div>
            <p>{c.summary ?? "No summary"}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
