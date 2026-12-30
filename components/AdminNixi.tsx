"use client";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { type Clinic, signOut, supabase } from "@/lib.supabase-browser";

type Message = { role: "admin" | "nixi"; text: string };

const WELCOME = "Hi! I'm Nixi, your AI Operations Assistant. I've got your business activity and performance insights ready. Ask me anything about customer interactions, bookings, services or my daily work!";

const SUGGESTIONS: { label: string; prompt: string }[] = [
  { label: "Today's Performance", prompt: "Give me today's performance report." },
  { label: "Total Bookings", prompt: "How many appointments were booked this week?" },
  { label: "Customer Interactions", prompt: "How many customers interacted with us today?" },
  { label: "Most Requested Services", prompt: "Which services are requested the most this month?" },
  { label: "Unresolved Queries", prompt: "Which booking requests or operations are unresolved right now?" },
  { label: "Weekly Summary", prompt: "Summarise your work this week." },
];

function Inline({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return <>{parts.map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**")) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`")) return <code key={i} className="rounded bg-white/70 px-1 text-[0.9em]">{part.slice(1, -1)}</code>;
    return part;
  })}</>;
}

// Renders Nixi's small Markdown subset safely with React elements (no raw HTML).
function ReplyText({ text }: { text: string }) {
  const lines = text.replace(/\r/g, "").split("\n");
  const blocks: ReactNode[] = [];
  let list: string[] = [];
  let key = 0;
  let i = 0;
  const flushList = () => {
    if (!list.length) return;
    blocks.push(
      <ul key={key++} className="my-1 grid gap-0.5 pl-1">
        {list.map((item, j) => (
          <li key={j} className="flex gap-1.5"><span aria-hidden="true" className="select-none text-deep/60">•</span><span><Inline text={item} /></span></li>
        ))}
      </ul>,
    );
    list = [];
  };
  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line) { flushList(); i++; continue; }
    if (line.startsWith("|") && line.endsWith("|")) {
      flushList();
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|") && lines[i].trim().endsWith("|")) {
        const cells = lines[i].trim().slice(1, -1).split("|").map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
        i++;
      }
      const [head, ...body] = rows;
      if (head?.length) {
        blocks.push(
          <div key={key++} className="my-2 overflow-x-auto rounded-xl bg-white/80">
            <table className="w-full border-collapse text-left text-[0.78rem]">
              <thead>
                <tr>{head.map((c, j) => <th key={j} className="border-b border-blush px-2 py-1.5 font-bold text-deep"><Inline text={c} /></th>)}</tr>
              </thead>
              <tbody>
                {body.map((r, ri) => (
                  <tr key={ri}>{r.map((c, j) => <td key={j} className="border-b border-blush/50 px-2 py-1.5"><Inline text={c} /></td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>,
        );
      }
      continue;
    }
    if (/^[-*•]\s+/.test(line)) { list.push(line.replace(/^[-*•]\s+/, "")); i++; continue; }
    flushList();
    const heading = line.match(/^#{1,4}\s+(.*)$/) || line.match(/^\*\*([^*]+)\*\*:?$/);
    if (heading) {
      blocks.push(<p key={key++} className="mt-2.5 font-extrabold text-deep first:mt-0"><Inline text={heading[1]} /></p>);
    } else {
      blocks.push(<p key={key++} className="my-1 first:mt-0"><Inline text={line} /></p>);
    }
    i++;
  }
  flushList();
  return <>{blocks}</>;
}

const storageKey = (clinicId: string) => `nivara-admin-nixi:${clinicId}`;

function loadHistory(clinicId: string): Message[] {
  try {
    const saved = sessionStorage.getItem(storageKey(clinicId));
    if (!saved) return [{ role: "nixi", text: WELCOME }];
    const parsed = JSON.parse(saved);
    if (Array.isArray(parsed) && parsed.length && parsed.every((m) =>
      (m?.role === "admin" || m?.role === "nixi") && typeof m.text === "string")) {
      return parsed.slice(-40) as Message[];
    }
  } catch {
    // Ignore unavailable or corrupt session storage.
  }
  return [{ role: "nixi", text: WELCOME }];
}

// Admin-only "Ask Nixi" operations assistant. Rendered inside the staff dashboard
// for clinic owners and admins (see StaffPage).
export default function AdminNixi({ clinic }: { clinic: Clinic }) {
  const allowed = clinic.role === "owner" || clinic.role === "admin";
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>(() => loadHistory(clinic.id));
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [lastPeriod, setLastPeriod] = useState<string>();
  const logRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (!allowed) return;
    try {
      sessionStorage.setItem(storageKey(clinic.id), JSON.stringify(messages.slice(-40)));
    } catch {
      // Storage may be full or blocked; the chat still works in memory.
    }
  }, [allowed, clinic.id, messages]);

  useEffect(() => {
    if (!open) return;
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [messages, busy, open]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
    else if (wasOpen.current) triggerRef.current?.focus();
    wasOpen.current = open;
  }, [open]);

  if (!allowed) return null;

  async function send(text: string) {
    const question = text.trim();
    if (!question || busy) return;
    const next: Message[] = [...messages, { role: "admin", text: question }];
    setMessages(next);
    setInput("");
    setError("");
    setBusy(true);
    try {
      const { data: auth } = await supabase().auth.getSession();
      if (!auth.session) return signOut();
      const res = await fetch("/api/admin/nixi", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${auth.session.access_token}` },
        body: JSON.stringify({
          clinicId: clinic.id,
          messages: next.slice(-20),
          context: lastPeriod ? { period: lastPeriod } : undefined,
        }),
      });
      if (res.status === 401) return signOut();
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Nixi could not answer that right now. Please try again.");
        return;
      }
      setMessages((list) => [...list, { role: "nixi", text: String(data.reply ?? "") }]);
      if (typeof data.period === "string") setLastPeriod(data.period);
    } catch {
      setError("Could not reach Nixi. Check your internet and try again.");
    } finally {
      setBusy(false);
    }
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void send(input);
  }

  function clearChat() {
    setMessages([{ role: "nixi", text: WELCOME }]);
    setLastPeriod(undefined);
    setError("");
    setInput("");
    try { sessionStorage.removeItem(storageKey(clinic.id)); } catch { /* ignore */ }
    inputRef.current?.focus();
  }

  if (!open) {
    return (
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Open Ask Nixi, your AI Operations Assistant"
        aria-expanded={false}
        aria-controls="admin-nixi-panel"
        className="fixed bottom-4 left-4 z-30 flex items-center gap-2.5 rounded-full border border-blush bg-cream/95 p-1.5 pr-4 shadow-xl backdrop-blur transition hover:scale-[1.03] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-deep sm:bottom-6 sm:left-6"
      >
        <span className="relative block h-11 w-11 overflow-hidden rounded-full bg-blush">
          <img src="/nixi.jpg" alt="" className="h-full w-full object-cover object-top" />
          <span aria-hidden="true" className="absolute bottom-0.5 right-0.5 h-2.5 w-2.5 rounded-full border-2 border-cream bg-green-500" />
        </span>
        <span className="text-left leading-tight">
          <span className="block text-sm font-extrabold text-deep">Ask Nixi</span>
          <span className="block text-[11px] font-semibold text-ink/70">AI Operations Assistant</span>
        </span>
      </button>
    );
  }

  return (
    <section
      id="admin-nixi-panel"
      role="dialog"
      aria-label="Ask Nixi, your AI Operations Assistant"
      onKeyDown={(e) => { if (e.key === "Escape") { setOpen(false); } }}
      className="nixi-pop fixed bottom-4 left-4 z-30 flex max-h-[min(88svh,46rem)] w-[min(94vw,27rem)] flex-col overflow-hidden rounded-3xl border border-blush bg-cream shadow-2xl sm:bottom-6 sm:left-6"
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      <header className="flex items-center gap-3 bg-deep px-4 py-3 text-white">
        <span className="relative block h-10 w-10 shrink-0 overflow-hidden rounded-full bg-blush">
          <img src="/nixi.jpg" alt="" className="h-full w-full object-cover object-top" />
          <span aria-hidden="true" className="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full border-2 border-deep bg-green-400" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-extrabold leading-tight">Ask Nixi</h2>
          <p className="truncate text-[11px] font-semibold text-white/80">Your AI Operations Assistant · Online</p>
        </div>
        <button
          type="button"
          onClick={clearChat}
          disabled={busy}
          className="rounded-full bg-white/15 px-2.5 py-1 text-[11px] font-bold transition hover:bg-white/25 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
        >
          Clear conversation
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="Minimise Ask Nixi"
          className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-white/15 text-lg font-bold leading-none transition hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
        >
          ×
        </button>
      </header>

      <div
        ref={logRef}
        role="log"
        aria-live="polite"
        aria-label="Conversation with Nixi"
        tabIndex={0}
        className="flex min-h-[12rem] flex-1 flex-col gap-2.5 overflow-y-auto p-4 text-sm"
      >
        {messages.map((m, i) => (
          <div
            key={i}
            className={`max-w-[92%] break-words rounded-2xl px-3.5 py-2.5 shadow-sm ${
              m.role === "nixi" ? "self-start bg-white text-ink" : "self-end bg-deep text-white"
            }`}
          >
            <span className="sr-only">{m.role === "nixi" ? "Nixi: " : "You: "}</span>
            {m.role === "nixi" && i === 0 && m.text === WELCOME
              ? <p>{WELCOME}</p>
              : m.role === "nixi" ? <ReplyText text={m.text} /> : <p>{m.text}</p>}
          </div>
        ))}
        {busy && (
          <p className="self-start rounded-2xl bg-white px-3.5 py-2.5 font-semibold text-deep shadow-sm" role="status">
            Nixi is checking your records<span aria-hidden="true" className="animate-pulse">…</span>
          </p>
        )}
        {error && (
          <p role="alert" className="self-stretch rounded-2xl bg-blush px-3.5 py-2.5 font-semibold text-deep">
            {error}
          </p>
        )}
      </div>

      <div className="border-t border-blush/70 bg-white/60 px-4 pb-4 pt-3">
        <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wide text-deep/70">Suggested questions</p>
        <div className="flex flex-wrap gap-1.5">
          {SUGGESTIONS.map((s) => (
            <button
              key={s.label}
              type="button"
              disabled={busy}
              onClick={() => void send(s.prompt)}
              className="rounded-full bg-blush px-2.5 py-1 text-[11px] font-bold text-deep transition hover:bg-dusty/60 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-deep"
            >
              {s.label}
            </button>
          ))}
        </div>
        <form onSubmit={submit} className="mt-3 flex items-end gap-2">
          <label htmlFor="admin-nixi-input" className="sr-only">Ask Nixi about your clinic</label>
          <textarea
            id="admin-nixi-input"
            ref={inputRef}
            rows={1}
            maxLength={2000}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(input); }
            }}
            placeholder="Ask about bookings, customers, services…"
            className="field max-h-28 min-h-[2.6rem] flex-1 resize-y text-sm"
            autoComplete="off"
          />
          <button
            type="submit"
            disabled={busy || !input.trim()}
            className="btn !px-5 !py-2.5 text-sm disabled:opacity-50"
          >
            {busy ? "…" : "Send"}
          </button>
        </form>
        <p className="mt-2 text-[10px] leading-snug text-ink/60">
          Answers come only from this clinic&apos;s records. Nixi will say when a metric is not recorded. Reports are visible to clinic owners and admins only.
        </p>
      </div>
    </section>
  );
}
