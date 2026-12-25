import { ComparePage } from "./-compare-page";

export default function CompareFrameio() {
  return (
    <ComparePage
      rival="Frame.io"
      pricePerUser={19}
      tagline={["We're not better.", "We're cheaper and faster.", "That might be better."]}
      intro="Frame.io is a great product built for enterprise teams with enterprise budgets. lawn is a scrappy little tool that does the important stuff for $5/month flat. No per-seat math. No PhD in procurement required."
      tableTitle={["FEATURE", "FIGHT."]}
      rows={[
        {
          feature: "Price",
          rival: "$19/user/month",
          lawn: "$5/month. Total.",
          note: "Math is hard, but not that hard.",
        },
        {
          feature: "Seats",
          rival: "Limited by plan tier",
          lawn: "Unlimited",
          note: "Your intern deserves access too.",
        },
        {
          feature: "Speed",
          rival: "It's... fine",
          lawn: "Actually fast",
          note: "We obsess over this so you don't wait.",
        },
        {
          feature: "Open source",
          rival: "No",
          lawn: "Yes",
          note: "Read our code. Judge us.",
        },
        {
          feature: "Sharing",
          rival: "Account required",
          lawn: "Just a link",
          note: "Your clients don't want another login.",
        },
        {
          feature: "Setup",
          rival: "Call sales for enterprise",
          lawn: "Sign up and upload",
          note: "Under 60 seconds or your money back.",
        },
      ]}
      pricingNote="* Frame.io pricing based on their Team plan at $19/user/month."
      mathIntro="Frame.io charges $19 per user per month. lawn charges $5 per month. Not per user. Just $5. Here's what that means annually."
      savings={[
        { teamSize: 3, comment: "That's a lot of burritos." },
        { teamSize: 5, comment: "A nice weekend trip for the team." },
        { teamSize: 10, comment: "A used car. A really used car." },
        { teamSize: 20, comment: "You could hire another freelancer with that." },
      ]}
      adviceIntro="We could trash-talk Frame.io but that would be dishonest and also they have way more employees than us. Here's the real deal."
      rivalReasons={[
        "You need enterprise compliance docs (SOC 2, etc.) for your procurement team to approve anything",
        "You're deeply embedded in Adobe Premiere and After Effects and need native panel integration",
        "You have 100+ people with complex multi-stage approval workflows and version trees",
        "Budget isn't a concern and you want every feature imaginable, even the ones you'll never use",
      ]}
      rivalFootnote="Genuinely, Frame.io is solid software. If this is you, go use it. We won't be offended. (Okay maybe a little.)"
      lawnReasons={[
        "You're a small-to-mid team that just needs to share cuts and collect feedback without a NASA control panel",
        "You're an agency tired of doing per-seat multiplication every time you onboard a client",
        "You're a freelancer who just needs to show a cut to a client without making them create yet another account",
        "You value speed and simplicity over a feature checklist that makes the marketing site look impressive",
      ]}
      lawnFootnote={`We do less than Frame.io. Proudly. Turns out "upload, share, comment" is 90% of what anyone actually needs.`}
      ctaIntro="$5/month. Unlimited seats. No sales call required. No credit card to start."
      ctaLabel="TRY LAWN FREE"
      ctaFootnote={["Or keep paying $19/user/month. We don't judge.", "(We judge a little.)"]}
    />
  );
}
