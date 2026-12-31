"use client";
import { motion } from "framer-motion";
import dynamic from "next/dynamic";
import { useState } from "react";
import VideoDemo from "@/components/VideoDemo";
const HeroNixi = dynamic(() => import("@/components/HeroNixi"), { ssr: false });
const FloatingNixi = dynamic(() => import("@/components/FloatingNixi"), { ssr: false });

const Demo = dynamic(() => import("@/components/Demo"), { ssr: false });
const features = [["📞","AI Call Reception","Answers incoming business calls 24/7."],["🗣️","Indian Language Support","Understands Hindi, English and Hinglish."],["📅","Smart Appointment Booking","Automatically checks availability and books appointments."],["💬","WhatsApp Confirmations","Sends booking confirmations and reminders."],["🔁","Missed Call Recovery","Helps businesses recover lost customers."],["🤝","Human Handover","Transfers complicated calls to a real person."]];
const steps = [["🏥","Connect Your Business"],["📲","Nixi Answers Customer Calls"],["🗓️","Nixi Books Appointments"],["✅","Customers Receive WhatsApp Confirmations"]];
const bubbles = [["📞 Incoming call","left-0 top-10"],["✅ Appointment booked","right-0 top-1/4"],["💬 WhatsApp confirmed","left-0 bottom-1/4"],["🟢 Online 24/7","right-0 bottom-12"]];
const ticker = ["Care. Anytime.", "Hindi", "English", "Hinglish", "24/7 Reception", "Smart Booking", "WhatsApp Confirmations"];
const reveal = { initial: { opacity: 0, y: 30 }, whileInView: { opacity: 1, y: 0 }, viewport: { once: true } };
const H = ({ children, kicker }: { children: string; kicker?: string }) => <div className="mb-10 flex flex-col items-center gap-3 text-center">
  {kicker && <span className="rounded-full border border-deep/30 px-3 py-1 text-xs font-bold uppercase tracking-widest text-deep">{kicker}</span>}
  <h2 className="text-balance text-5xl text-ink md:text-7xl">{children}</h2></div>;
const Logo = () => <span className="flex items-center gap-2 font-display text-3xl uppercase text-deep">
  <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 21C5 16 2 12.5 2 8.5a5 5 0 0 1 10-1 5 5 0 0 1 10 1c0 4-3 7.500-10 12.500Z"/><path d="M12 8v6M9 11h6"/></svg>NIVARA</span>;

export default function Home() {
  const [hello, setHello] = useState(false);
  return <>
  <main className="overflow-x-hidden">
    <nav className="sticky top-0 z-20 border-b border-dusty/60 bg-cream/85 backdrop-blur-md">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-3 md:px-8">
        <a href="#top" aria-label="NIVARA home"><Logo /></a>
        <div className="hidden gap-6 text-sm font-bold uppercase tracking-wide text-ink/80 lg:flex">
          <a href="#features" className="hover:text-deep">Features</a><a href="#nixi" className="hover:text-deep">Nixi</a><a href="#demo" className="hover:text-deep">Demo</a><a href="#how" className="hover:text-deep">How it works</a>
        </div>
        <div className="flex items-center gap-3 text-sm md:gap-4">
          <a href="/nixi" className="hidden font-bold text-ink hover:text-deep sm:inline">Book appointments</a>
          <a href="/login" className="font-bold text-ink hover:text-deep">Staff login</a>
          <a href="/join" className="btn !px-4 !py-2 text-xs">JOIN HERE ♥</a>
        </div>
      </div>
    </nav>

    <section id="top" className="relative mx-auto grid min-h-[90svh] max-w-6xl items-center gap-8 px-5 py-12 md:grid-cols-[minmax(0,.92fr)_minmax(22rem,1.08fr)] md:px-8">
      <motion.div initial={{ opacity: 0, x: -30 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: .6 }} className="relative z-10 max-w-xl">
        <span className="mb-6 inline-flex items-center gap-2 rounded-full border border-dusty bg-pale px-3 py-1 text-xs font-bold uppercase tracking-widest text-ink/80">
          <span className="h-2 w-2 animate-pulse rounded-full bg-lime" aria-hidden />AI receptionist · Online 24/7
        </span>
        <h1 className="text-balance text-[clamp(3.5rem,8vw,7rem)] text-ink">
          Your Business Deserves a Receptionist.
          <span className="mt-2 block"><span className="bg-lime px-3 text-ink [box-decoration-break:clone]">Meet Nixi!</span></span>
        </h1>
        <p className="mt-7 max-w-xl text-pretty text-lg leading-relaxed text-ink/75 md:text-xl">
          Your friendly AI receptionist that answers calls, books appointments and takes care of your customers 24/7.
        </p>
        <div className="mt-8 flex flex-wrap items-center gap-3">
          <a href="/join" className="btn !px-7 !py-3.5">JOIN HERE ♥</a>
          <a href="/nixi" className="rounded-full border-2 border-ink/30 px-7 py-3.5 font-bold uppercase tracking-wide text-ink transition hover:border-lime hover:text-deep">Book appointments</a>
        </div>
        <p className="mt-5 text-sm font-bold uppercase tracking-widest text-deep">Care. Anytime.</p>
      </motion.div>
      <motion.div initial={{ opacity: 0, scale: .96 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: .7, delay: .15 }} className="relative flex h-[68svh] min-h-[34rem] items-center justify-center md:h-[78svh]">
        <div aria-hidden className="absolute inset-[8%_2%_5%] rounded-[2.5rem] border border-dusty bg-pale shadow-xl" />
        <div onClick={() => setHello(!hello)} className="relative z-10 h-full w-full"><HeroNixi /></div>
        {bubbles.map(([t, p], i) => <motion.div key={t} animate={{ y: [0, -10, 0] }} transition={{ repeat: Infinity, duration: 3 + i * .5 }} className={`pointer-events-none absolute z-20 ${p} rounded-2xl border border-dusty bg-white/95 px-3 py-2 text-xs font-bold text-ink shadow-lg`}>{t}</motion.div>)}
        {hello && <motion.p role="status" initial={{ scale: .6 }} animate={{ scale: 1 }} className="absolute bottom-4 z-20 max-w-xs rounded-3xl bg-lime p-4 text-center font-semibold text-night shadow-xl">Hey! I&apos;m Nixi, your friendly AI receptionist. How can I help you today?</motion.p>}
      </motion.div>
    </section>

    <div className="-rotate-1 overflow-hidden border-y-2 border-night bg-lime py-3" aria-hidden>
      <div className="marquee flex w-max gap-8 whitespace-nowrap font-display text-2xl uppercase text-night md:text-3xl">
        {[...ticker, ...ticker, ...ticker, ...ticker].map((t, i) => <span key={i} className="flex items-center gap-8">{t}<span>✦</span></span>)}
      </div>
    </div>

    <section id="nixi" className="mx-auto max-w-4xl scroll-mt-20 px-5 py-24"><H kicker="Watch">Meet Nixi in Action</H>
      <p className="-mt-6 mb-8 text-center text-ink/70">Your friendly AI receptionist, always ready to help.</p><VideoDemo /></section>

    <section id="features" className="mx-auto max-w-6xl scroll-mt-20 px-5 py-24"><H kicker="Features">Meet Your New Receptionist</H>
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">{features.map(([i, t, d], n) => <motion.div key={t} {...reveal} transition={{ delay: n * .06 }} whileHover={{ y: -8 }} className="card group p-7 transition-colors hover:border-lime">
        <div className="mb-5 grid h-14 w-14 place-items-center rounded-2xl bg-blush text-3xl transition-colors group-hover:bg-lime">{i}</div>
        <h3 className="mb-2 text-xl font-extrabold text-ink">{t}</h3><p className="leading-relaxed text-ink/70">{d}</p></motion.div>)}</div></section>

    <section id="demo" className="mx-auto max-w-4xl scroll-mt-20 px-5 py-24"><H kicker="Try it">Experience Nixi in Action</H><Demo /></section>

    <section id="how" className="mx-auto max-w-6xl scroll-mt-20 px-5 py-24"><H kicker="How it works">How NIVARA Works</H>
      <ol className="grid gap-5 md:grid-cols-4">{steps.map(([i, t], n) => <motion.li key={t} {...reveal} transition={{ delay: n * .15 }} className="card relative flex flex-col items-center gap-4 p-7 text-center">
        <span className="font-display text-6xl text-deep">{n + 1}</span>
        <div className="text-4xl" aria-hidden>{i}</div><p className="font-bold text-ink">{t}</p>{n < 3 && <span aria-hidden className="absolute -right-4 top-1/2 z-10 hidden text-2xl text-deep md:block">→</span>}</motion.li>)}</ol></section>

    <section className="mx-auto max-w-6xl px-5 pb-24">
      <div className="flex flex-col items-center gap-6 rounded-[2.5rem] bg-lime px-6 py-16 text-center text-night">
        <h2 className="text-balance text-5xl md:text-7xl">Never miss a patient call again.</h2>
        <div className="flex flex-wrap justify-center gap-3">
          <a href="/join" className="rounded-full bg-night px-7 py-3.5 font-extrabold uppercase tracking-wide text-lime">JOIN HERE ♥</a>
          <a href="/nixi" className="rounded-full border-2 border-night px-7 py-3.5 font-extrabold uppercase tracking-wide text-night">Book appointments</a>
        </div>
      </div>
    </section>
  </main>
  <FloatingNixi />
  </>;
}
