import { Link } from "@tanstack/react-router";

/** Shadows use --shadow-color, so render this only where the light mode colors are forced. */
export function PricingCards({ proStorage }: { proStorage: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-8 md:flex-row">
      {/* $5 Plan */}
      <div className="flex w-full max-w-md flex-col border-2 border-[#1a1a1a] bg-[#f0f0e8] p-8 shadow-[8px_8px_0px_0px_var(--shadow-color)] transition-all hover:translate-x-2 hover:-translate-y-2 hover:shadow-[4px_4px_0px_0px_var(--shadow-color)]">
        <div className="mb-2 text-xl font-bold tracking-widest text-[#888] uppercase">Basic</div>
        <div className="mb-4 text-6xl font-black tracking-tighter">
          $5<span className="text-2xl text-[#888]">/mo</span>
        </div>
        <p className="mb-8 text-lg font-medium text-[#1a1a1a]">
          Unlimited everything, except storage.
        </p>

        <ul className="mb-8 flex-grow space-y-4 text-lg font-bold">
          <li className="flex items-center gap-3">
            <span className="text-2xl text-[#2d5a2d]">✓</span> Unlimited seats
          </li>
          <li className="flex items-center gap-3">
            <span className="text-2xl text-[#2d5a2d]">✓</span> Unlimited projects
          </li>
          <li className="flex items-center gap-3">
            <span className="text-2xl text-[#2d5a2d]">✓</span> Unlimited clients
          </li>
          <li className="flex items-center gap-3">
            <span className="text-2xl text-[#2d5a2d]">✓</span> 100GB Storage
          </li>
        </ul>

        <Link
          to="/sign-up"
          className="border-2 border-[#1a1a1a] bg-[#1a1a1a] py-4 text-center font-black text-[#f0f0e8] uppercase transition-colors hover:bg-[#2d5a2d]"
        >
          Get Basic
        </Link>
      </div>

      {/* $25 Plan */}
      <div className="flex w-full max-w-md transform flex-col border-2 border-[#1a1a1a] bg-[#1a1a1a] p-8 text-[#f0f0e8] shadow-[8px_8px_0px_0px_var(--shadow-color)] transition-all hover:translate-x-2 hover:-translate-y-6 hover:shadow-[4px_4px_0px_0px_var(--shadow-color)] md:-translate-y-4">
        <div className="mb-2 flex items-start justify-between">
          <div className="text-xl font-bold tracking-widest text-[#7cb87c] uppercase">Pro</div>
          <div className="-rotate-3 bg-[#2d5a2d] px-2 py-1 text-xs font-black tracking-wider uppercase">
            Big files
          </div>
        </div>
        <div className="mb-4 text-6xl font-black tracking-tighter">
          $25<span className="text-2xl text-[#888]">/mo</span>
        </div>
        <p className="mb-8 text-lg font-medium">Literally the exact same thing but more space.</p>

        <ul className="mb-8 flex-grow space-y-4 text-lg font-bold">
          <li className="flex items-center gap-3">
            <span className="text-2xl text-[#7cb87c]">✓</span> Unlimited seats
          </li>
          <li className="flex items-center gap-3">
            <span className="text-2xl text-[#7cb87c]">✓</span> Unlimited projects
          </li>
          <li className="flex items-center gap-3">
            <span className="text-2xl text-[#7cb87c]">✓</span> Unlimited clients
          </li>
          <li className="flex items-center gap-3">
            <span className="text-2xl text-[#7cb87c]">✓</span> {proStorage}
          </li>
        </ul>

        <Link
          to="/sign-up"
          className="border-2 border-[#f0f0e8] bg-[#f0f0e8] py-4 text-center font-black text-[#1a1a1a] uppercase transition-colors hover:bg-[#d8d8d0]"
        >
          Get Pro
        </Link>
      </div>
    </div>
  );
}
