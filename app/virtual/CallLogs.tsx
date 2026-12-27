const calls = [
  { id: 1, phone: "90000 00001", time: "27 Dec, 10:15 AM", duration: "2 min 10 sec", summary: "Priya asked for a dental check-up on 28 Dec at 5:00 PM." },
  { id: 2, phone: "90000 00002", time: "27 Dec, 10:40 AM", duration: "1 min 35 sec", summary: "Arjun asked to move his skin consultation to 29 Dec at 11:30 AM." },
  { id: 3, phone: "90000 00003", time: "27 Dec, 11:05 AM", duration: "55 sec", summary: "Sara asked to cancel her eye test on 30 Dec." },
  { id: 4, phone: "90000 00004", time: "27 Dec, 11:20 AM", duration: "40 sec", summary: "Caller asked about opening hours. No booking was made." },
];

export default function CallLogs() {
  return (
    <section>
      <h2 className="mt-10 text-2xl font-bold text-deep">Call logs ({calls.length})</h2>
      {calls.map((c) => (
        <div key={c.id} className="card mt-4 p-6">
          <p className="font-bold">{c.phone}</p>
          <p>{c.time}, {c.duration}</p>
          <p className="mt-2">{c.summary}</p>
        </div>
      ))}
    </section>
  );
}