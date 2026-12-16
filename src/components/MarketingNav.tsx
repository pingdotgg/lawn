import { Link } from "@tanstack/react-router";

export function MarketingNav() {
  return (
    <nav className="fixed top-0 z-50 flex w-full items-center justify-between border-b-2 border-[#1a1a1a] bg-[#f0f0e8] px-3 py-3 text-[#1a1a1a] transition-all duration-200 sm:px-6 sm:py-4">
      <div className="flex items-center gap-4">
        <Link to="/" className="text-lg font-black tracking-tighter sm:text-xl">
          lawn.
        </Link>
      </div>
      <div className="flex items-center gap-2 text-xs font-bold tracking-wide uppercase sm:gap-6 sm:text-sm">
        <Link to="/pricing" className="py-3 underline-offset-4 hover:underline sm:py-0">
          Pricing
        </Link>
        <Link to="/compare/frameio" className="py-3 underline-offset-4 hover:underline sm:py-0">
          Compare
        </Link>
        <Link to="/sign-in" className="py-3 underline-offset-4 hover:underline sm:py-0">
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
