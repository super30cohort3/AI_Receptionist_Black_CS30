export default function SiteTopBar() {
  return (
    <div className="border-b border-dusty bg-white">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-center gap-x-3 gap-y-1 px-5 py-2 text-center text-xs font-semibold text-muted sm:justify-between">
        <a
          href="https://codesuper30.com"
          target="_blank"
          rel="noreferrer"
          className="flex items-center rounded-full border border-dusty bg-[#f6f6f6] px-3 py-1 transition hover:scale-[1.03]"
        >
          <img src="/cs30-logo.jpeg" alt="CodeSuper30" width={1600} height={274} className="h-5 w-auto sm:h-6" />
        </a>
        <p className="text-pretty">
          Built by <span className="text-deep">Team Sirius Black</span> · Startup Incubation Initiative
        </p>
      </div>
    </div>
  );
}
