import { ComparePage } from "./-compare-page";

export default function CompareWipster() {
  return (
    <ComparePage
      rival="Wipster"
      pricePerUser={15}
      tagline={[
        "Two video review tools",
        "walk into a bar.",
        "One costs less. That's the whole joke.",
      ]}
      intro="Wipster is a solid tool with real approval workflows and a proper feature set. lawn is smaller, cheaper, and open source. We do less for less money, and that's the whole pitch."
      tableTitle={["SIDE BY", "SIDE."]}
      rows={[
        {
          feature: "Pricing",
          rival: "Per-user/month",
          lawn: "$5/month. Total.",
          note: "Your accountant will love you.",
        },
        {
          feature: "Open source",
          rival: "No",
          lawn: "Yes",
          note: "You can literally read our code.",
        },
        {
          feature: "Speed",
          rival: "Solid, no complaints",
          lawn: "Instant Mux playback",
          note: "We're unreasonably competitive about this.",
        },
        {
          feature: "Sharing",
          rival: "Invite to workspace",
          lawn: "Just a link",
          note: "Your clients don't want another login.",
        },
        {
          feature: "Simplicity",
          rival: "Full-featured platform",
          lawn: "Fewer features (on purpose)",
          note: "We call this a feature, not a bug.",
        },
        {
          feature: "Approvals",
          rival: "Built-in workflows",
          lawn: "Comments + thumbs up",
          note: "If that's not enough, we respect that.",
        },
      ]}
      pricingNote="* Wipster pricing based on their per-user model. Actual pricing may vary by plan."
      mathIntro="Wipster charges per user. lawn charges $5 per month total. Not per user. Just $5. The math gets increasingly silly as your team grows."
      savings={[
        { teamSize: 3, comment: "A very nice dinner for the team." },
        { teamSize: 5, comment: "That's a new camera lens." },
        { teamSize: 10, comment: "A weekend at a cabin to celebrate shipping." },
        { teamSize: 25, comment: "Genuinely, that's a lot of money." },
      ]}
      adviceIntro="Wipster is genuinely good software built by people who care about video review. We just think there's room for something simpler. Here are the facts."
      rivalReasons={[
        "You need built-in approval workflows with multiple review stages, status tracking, and the whole production pipeline",
        "You're an established media team that's already invested in a full review ecosystem and switching costs are real",
        "You want deep review stages with version comparisons, granular permissions, and structured feedback rounds",
        "Per-user pricing is fine because your budget is already approved and nobody's counting",
      ]}
      rivalFootnote="Seriously, Wipster is good. If this is you, go use it. We'll be here if you change your mind later."
      lawnReasons={[
        "You're a small team or agency that just needs to share cuts and collect feedback without a 45-minute onboarding",
        "You hate per-seat pricing with a passion that concerns your friends and family",
        'You want clients to review with just a link, no account creation, no "please check your email" nonsense',
        "You value open source and want to know exactly what software you're trusting with your work",
      ]}
      lawnFootnote="We do less than Wipster. Proudly. Upload, share, comment. Go home. That's 90% of what anyone actually needs."
      ctaIntro="$5/month. Unlimited seats. Open source. No per-user nonsense."
      ctaLabel="START FREE TRIAL"
      ctaFootnote={[
        "No credit card required. No per-seat gotchas.",
        "Just video review that doesn't require a spreadsheet to budget.",
      ]}
    >
      {/* Open source callout */}
      <div className="mt-16 border-2 border-[var(--accent)] bg-[var(--accent)] p-8 text-[var(--foreground-inverse)] shadow-[8px_8px_0px_0px_var(--shadow-color)]">
        <p className="mb-3 text-sm font-bold tracking-widest text-[var(--accent-light)] uppercase">
          THE OPEN SOURCE THING
        </p>
        <p className="mb-3 text-xl leading-tight font-black tracking-tight uppercase md:text-2xl">
          You can literally read our code.
        </p>
        <p className="max-w-2xl text-base font-medium opacity-90">
          lawn is fully open source. Every line. The elegant parts and the parts where we left a
          TODO from three months ago. No black box. No trust required. Just code you can read, fork,
          and judge silently.
        </p>
        <a
          href="https://github.com/pingdotgg/lawn"
          target="_blank"
          rel="noopener noreferrer"
          className="mt-4 inline-block text-sm font-black tracking-wider uppercase underline underline-offset-4 transition-colors hover:text-[var(--accent-light)]"
        >
          View on GitHub
        </a>
      </div>
    </ComparePage>
  );
}
