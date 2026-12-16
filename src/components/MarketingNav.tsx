import { Link } from "@tanstack/react-router";

export function MarketingNav() {
  return (
    <nav className="fixed top-0 z-50 flex w-full items-center justify-between border-b-2 border-[#1a1a1a] bg-[#f0f0e8] px-3 py-2.5 text-[#1a1a1a] transition-all duration-200 sm:px-6 sm:py-4">
      <div className="flex items-center gap-4">
        <Link
          to="/"
          className="text-lg font-black tracking-tighter max-sm:flex max-sm:min-h-11 max-sm:min-w-11 max-sm:items-center sm:text-xl"
        >
          lawn.
        </Link>
      </div>
      <div className="flex items-center gap-2 text-xs font-bold tracking-wide uppercase max-[360px]:gap-1 max-[360px]:tracking-normal max-sm:whitespace-nowrap max-sm:*:flex max-sm:*:min-h-11 max-sm:*:min-w-11 max-sm:*:items-center max-sm:*:justify-center sm:gap-6 sm:text-sm">
        <Link to="/pricing" className="underline-offset-4 hover:underline">
          Pricing
        </Link>
        <Link to="/compare/frameio" className="underline-offset-4 hover:underline">
          Compare
        </Link>
        <Link to="/sign-in" className="underline-offset-4 hover:underline">
          Log in
        </Link>
        <Link
          to="/sign-up"
          className="border-2 border-[#1a1a1a] px-2 py-2 transition-colors hover:bg-[#1a1a1a] hover:text-[#f0f0e8] sm:px-4"
        >
          Start
        </Link>
      </div>
    </nav>
  );
}
