const members = ["Krishna Nanda", "Kashika", "Mugdha", "Naisha", "Devanshi"];

export default function SiteFooter() {
  return (
    <footer className="border-t border-dusty bg-white">
      <div className="mx-auto grid max-w-6xl gap-10 px-5 py-14 md:grid-cols-[1.2fr_1fr] md:px-8">
        <div className="flex flex-col gap-3">
          <p className="font-display text-6xl uppercase leading-none text-deep md:text-8xl">NIVARA</p>
          <p className="text-lg font-bold text-ink">Care. Anytime.</p>
          <p className="max-w-sm leading-relaxed text-muted">
            Nixi answers calls and books appointments 24/7 in Hindi, English and Hinglish.
          </p>
        </div>

        <div className="flex flex-col gap-6">
          <div>
            <p className="text-xs font-bold uppercase tracking-widest text-muted">Built by</p>
            <p className="font-display text-3xl uppercase text-ink">Team Sirius Black</p>
          </div>
          <ul className="flex flex-wrap gap-2" aria-label="Team members">
            {members.map(name => (
              <li key={name} className="rounded-full border border-dusty px-3 py-1 text-sm font-semibold text-ink">
                {name}
              </li>
            ))}
          </ul>
          <p className="text-sm text-muted">
            Mentor: <span className="font-bold text-deep">Mehak Aggarwal</span>
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm text-muted">Built under the Startup Incubation Initiative in</span>
            <span className="flex items-center rounded-full border border-dusty bg-[#f6f6f6] px-3 py-1">
              <img src="/cs30-logo.jpeg" alt="CodeSuper30" width={1600} height={274} loading="lazy" className="h-5 w-auto" />
            </span>
          </div>
        </div>
      </div>
      <p className="border-t border-dusty px-5 py-4 text-center text-xs text-muted">
        {`© ${new Date().getFullYear()} NIVARA · A CodeSuper30 startup project`}
      </p>
    </footer>
  );
}
