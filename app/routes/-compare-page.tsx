import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { MarketingLayout } from "@/components/MarketingLayout";

const LAWN_PRICE_FLAT = 5;

type ComparePageProps = {
  rival: string;
  pricePerUser: number;
  tagline: [string, string, string];
  intro: string;
  tableTitle: [string, string];
  rows: { feature: string; rival: string; lawn: string; note: string }[];
  pricingNote: string;
  mathIntro: string;
  savings: { teamSize: number; comment: string }[];
  adviceIntro: string;
  rivalReasons: string[];
  rivalFootnote: string;
  lawnReasons: string[];
  lawnFootnote: string;
  ctaIntro: string;
  ctaLabel: string;
  ctaFootnote: [string, string];
  /** Extra content below the savings cards. */
  children?: ReactNode;
};

export function ComparePage({
  rival,
  pricePerUser,
  tagline,
  intro,
  tableTitle,
  rows,
  pricingNote,
  mathIntro,
  savings,
  adviceIntro,
  rivalReasons,
  rivalFootnote,
  lawnReasons,
  lawnFootnote,
  ctaIntro,
  ctaLabel,
  ctaFootnote,
  children,
}: ComparePageProps) {
  return (
    <MarketingLayout>
      {/* Hero */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--background)] px-6 pt-20 pb-24 md:pt-28 md:pb-32">
        <div className="mx-auto max-w-5xl">
          <h1 className="text-[14vw] leading-[0.85] font-black tracking-tighter uppercase sm:text-[10vw] md:text-[8vw]">
            lawn vs
            <br />
            {rival}
          </h1>
          <div className="mt-10 max-w-2xl md:mt-14">
            <p className="text-2xl leading-tight font-black tracking-tight uppercase md:text-3xl">
              {tagline[0]}
              <br />
              {tagline[1]}
              <br />
              <span className="text-[var(--foreground-muted)]">{tagline[2]}</span>
            </p>
            <p className="mt-6 max-w-lg text-lg font-medium text-[var(--foreground-muted)]">
              {intro}
            </p>
          </div>
        </div>
      </section>

      {/* Side-by-side comparison table */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--surface-alt)] px-6 py-24 md:py-32">
        <div className="mx-auto max-w-5xl">
          <h2 className="mb-16 text-center text-5xl leading-none font-black tracking-tighter uppercase md:text-7xl">
            {tableTitle[0]}
            <br />
            {tableTitle[1]}
          </h2>

          <div className="border-2 border-[var(--border)] bg-[var(--background)] shadow-[8px_8px_0px_0px_var(--shadow-color)]">
            {/* Header row */}
            <div className="grid grid-cols-3 border-b-2 border-[var(--border)] bg-[var(--surface-strong)] text-[var(--foreground-inverse)]">
              <div className="p-4 text-sm font-black tracking-wider uppercase md:p-6">Feature</div>
              <div className="border-l-2 border-[var(--border)] p-4 text-sm font-black tracking-wider uppercase md:p-6">
                {rival}
              </div>
              <div className="border-l-2 border-[var(--border)] p-4 text-sm font-black tracking-wider text-[var(--accent-light)] uppercase md:p-6">
                lawn
              </div>
            </div>

            {/* Data rows */}
            {rows.map((row, i) => (
              <div
                key={row.feature}
                className={`grid grid-cols-3 ${i < rows.length - 1 ? "border-b-2 border-[var(--border)]" : ""}`}
              >
                <div className="flex flex-col justify-center p-4 md:p-6">
                  <span className="text-lg font-black tracking-tight uppercase">{row.feature}</span>
                  <span className="mt-1 hidden text-xs text-[var(--foreground-muted)] md:block">
                    {row.note}
                  </span>
                </div>
                <div className="flex items-center border-l-2 border-[var(--border)] p-4 font-medium text-[var(--foreground-muted)] md:p-6">
                  {row.rival}
                </div>
                <div className="flex items-center border-l-2 border-[var(--border)] p-4 font-bold text-[var(--accent)] md:p-6">
                  {row.lawn}
                </div>
              </div>
            ))}
          </div>

          <p className="mt-6 text-center text-sm text-[var(--foreground-muted)] md:hidden">
            {pricingNote}
          </p>
        </div>
      </section>

      {/* Cost savings calculator */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--background)] px-6 py-24 md:py-32">
        <div className="mx-auto max-w-5xl">
          <h2 className="mb-4 text-center text-5xl leading-none font-black tracking-tighter uppercase md:text-7xl">
            DO THE
            <br />
            MATH.
          </h2>
          <p className="mx-auto mb-16 max-w-lg text-center text-lg font-medium text-[var(--foreground-muted)]">
            {mathIntro}
          </p>

          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {savings.map(({ teamSize, comment }) => {
              const rivalAnnual = pricePerUser * teamSize * 12;
              const lawnAnnual = LAWN_PRICE_FLAT * 12;

              return (
                <div
                  key={teamSize}
                  className="flex flex-col border-2 border-[var(--border)] bg-[var(--background)] shadow-[6px_6px_0px_0px_var(--shadow-color)] transition-all hover:translate-x-1 hover:-translate-y-1 hover:shadow-[4px_4px_0px_0px_var(--shadow-color)]"
                >
                  <div className="border-b-2 border-[var(--border)] bg-[var(--surface-strong)] p-5 text-[var(--foreground-inverse)]">
                    <span className="text-4xl font-black">{teamSize}</span>
                    <span className="ml-2 text-sm font-bold tracking-wider text-[var(--foreground-muted)] uppercase">
                      people
                    </span>
                  </div>
                  <div className="flex flex-grow flex-col p-5">
                    <div className="mb-1 flex items-baseline justify-between">
                      <span className="text-xs font-bold tracking-wider text-[var(--foreground-muted)] uppercase">
                        {rival}
                      </span>
                      <span className="font-black text-[var(--foreground-muted)] line-through">
                        ${rivalAnnual.toLocaleString()}/yr
                      </span>
                    </div>
                    <div className="mb-4 flex items-baseline justify-between">
                      <span className="text-xs font-bold tracking-wider text-[var(--accent)] uppercase">
                        lawn
                      </span>
                      <span className="font-black text-[var(--accent)]">${lawnAnnual}/yr</span>
                    </div>
                    <div className="mt-auto border-t-2 border-[var(--border-subtle)] pt-4">
                      <div className="text-3xl font-black text-[var(--accent)]">
                        ${(rivalAnnual - lawnAnnual).toLocaleString()}
                      </div>
                      <div className="text-xs font-bold tracking-wider text-[var(--foreground-muted)] uppercase">
                        saved per year
                      </div>
                      <p className="mt-2 text-sm text-[var(--foreground-muted)] italic">
                        {comment}
                      </p>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          {children}
        </div>
      </section>

      {/* Honest "who should use what" */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--surface-alt)] px-6 py-24 md:py-32">
        <div className="mx-auto max-w-5xl">
          <h2 className="mb-4 text-center text-5xl leading-none font-black tracking-tighter uppercase md:text-7xl">
            HONEST
            <br />
            ADVICE.
          </h2>
          <p className="mx-auto mb-16 max-w-lg text-center text-lg font-medium text-[var(--foreground-muted)]">
            {adviceIntro}
          </p>

          <div className="grid grid-cols-1 gap-8 md:grid-cols-2">
            {/* Use the rival if... */}
            <div className="border-2 border-[var(--border)] bg-[var(--background)] shadow-[8px_8px_0px_0px_var(--shadow-color)]">
              <div className="border-b-2 border-[var(--border)] p-6">
                <h3 className="text-2xl font-black tracking-tighter uppercase md:text-3xl">
                  {`Use ${rival} if...`}
                </h3>
              </div>
              <div className="p-6">
                <ul className="space-y-5">
                  {rivalReasons.map((reason) => (
                    <li key={reason} className="flex items-start gap-3">
                      <span className="mt-0.5 shrink-0 text-lg font-black text-[var(--foreground-muted)]">
                        --
                      </span>
                      <span className="font-medium">{reason}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-6 border-t-2 border-[var(--border-subtle)] pt-4 text-sm text-[var(--foreground-muted)]">
                  {rivalFootnote}
                </p>
              </div>
            </div>

            {/* Use lawn if... */}
            <div className="border-2 border-[var(--border)] bg-[var(--surface-strong)] text-[var(--foreground-inverse)] shadow-[8px_8px_0px_0px_var(--shadow-accent)]">
              <div className="border-b-2 border-[var(--border)] p-6">
                <h3 className="text-2xl font-black tracking-tighter text-[var(--accent-light)] uppercase md:text-3xl">
                  Use lawn if...
                </h3>
              </div>
              <div className="p-6">
                <ul className="space-y-5">
                  {lawnReasons.map((reason) => (
                    <li key={reason} className="flex items-start gap-3">
                      <span className="mt-0.5 shrink-0 text-lg font-black text-[var(--accent-light)]">
                        --
                      </span>
                      <span className="font-medium">{reason}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-6 border-t border-[#333] pt-4 text-sm text-[var(--foreground-muted)]">
                  {lawnFootnote}
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* CTA */}
      <section className="bg-[var(--background)] px-6 py-32">
        <div className="mx-auto flex max-w-4xl flex-col items-center text-center">
          <h2 className="mb-4 text-7xl leading-[0.8] font-black tracking-tighter uppercase md:text-9xl">
            START
            <br />
            NOW.
          </h2>
          <p className="mb-12 max-w-md text-xl font-medium text-[var(--foreground-muted)] md:text-2xl">
            {ctaIntro}
          </p>
          <Link
            to="/sign-up"
            className="border-2 border-[var(--border)] bg-[var(--surface-strong)] px-12 py-6 text-2xl font-black tracking-wider text-[var(--foreground-inverse)] uppercase shadow-[12px_12px_0px_0px_var(--shadow-accent)] transition-colors hover:translate-x-[2px] hover:translate-y-[2px] hover:border-[var(--accent)] hover:bg-[var(--accent)] hover:shadow-[8px_8px_0px_0px_var(--shadow-accent)]"
          >
            {ctaLabel}
          </Link>
          <p className="mt-6 text-sm text-[var(--foreground-muted)]">
            {ctaFootnote[0]}
            <br />
            {ctaFootnote[1]}
          </p>
        </div>
      </section>
    </MarketingLayout>
  );
}
