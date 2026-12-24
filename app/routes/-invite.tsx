import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useState } from "react";
import { useUser } from "@clerk/tanstack-react-start";
import { CardContent } from "@/components/ui/card";
import { StatusCard } from "@/components/StatusCard";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { AlertCircle, Users, Mail, Check } from "lucide-react";
import { teamHomePath } from "@/lib/routes";
import { useInviteData } from "./-invite.data";

export default function InvitePage() {
  const params = useParams({ strict: false });
  const navigate = useNavigate({});
  const token = params.token as string;
  const { user, isLoaded } = useUser();

  const { invite } = useInviteData({ token });
  const acceptInvite = useMutation(api.teams.acceptInvite);

  const [isAccepting, setIsAccepting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleAccept = async () => {
    setIsAccepting(true);
    setError(null);
    try {
      const team = await acceptInvite({ token });
      if (team) {
        navigate({ to: teamHomePath(team.slug) });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to accept invite");
    } finally {
      setIsAccepting(false);
    }
  };

  if (invite === undefined || !isLoaded) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8]">
        <div className="text-[#888]">Loading...</div>
      </div>
    );
  }

  if (invite === null) {
    return (
      <StatusCard
        icon={<AlertCircle className="h-6 w-6 text-[#dc2626]" />}
        tone="error"
        title="Invalid or expired invite"
        description="This invite link is no longer valid. Please ask for a new invitation."
      >
        <CardContent>
          <Link to="/" preload="intent" className="block">
            <Button variant="outline" className="w-full">
              Go to lawn
            </Button>
          </Link>
        </CardContent>
      </StatusCard>
    );
  }

  // User not signed in
  if (!user) {
    return (
      <StatusCard
        icon={<Users className="h-6 w-6 text-[#888]" />}
        tone="neutral"
        title={<>You&apos;re invited to {invite.team?.name}</>}
        description={
          <>
            {invite.invitedBy} has invited you to join as a {invite.role}.
          </>
        }
      >
        <CardContent className="space-y-4">
          <div className="flex items-center gap-3 border-2 border-[#1a1a1a] bg-[#e8e8e0] p-3">
            <Mail className="h-5 w-5 text-[#888]" />
            <div>
              <p className="text-sm text-[#888]">Invited email</p>
              <p className="font-bold text-[#1a1a1a]">{invite.email}</p>
            </div>
          </div>
          <p className="text-center text-sm text-[#888]">
            Sign in with the email address above to accept this invite.
          </p>
          <a
            href={`/sign-in?redirect_url=${encodeURIComponent(`/invite/${token}`)}`}
            className="block"
          >
            <Button className="w-full">Sign in to accept</Button>
          </a>
        </CardContent>
      </StatusCard>
    );
  }

  // User signed in but with different email
  if (user.primaryEmailAddress?.emailAddress !== invite.email) {
    return (
      <StatusCard
        icon={<AlertCircle className="h-6 w-6 text-[#ca8a04]" />}
        tone="warning"
        title="Different email address"
        description={
          <>
            This invite was sent to {invite.email}, but you&apos;re signed in as{" "}
            {user.primaryEmailAddress?.emailAddress}.
          </>
        }
      >
        <CardContent className="space-y-4">
          <p className="text-center text-sm text-[#888]">
            Please sign in with the correct email address to accept this invite.
          </p>
          <a
            href={`/sign-in?redirect_url=${encodeURIComponent(`/invite/${token}`)}`}
            className="block"
          >
            <Button className="w-full" variant="outline">
              Sign in with different account
            </Button>
          </a>
        </CardContent>
      </StatusCard>
    );
  }

  // User signed in with correct email
  return (
    <StatusCard
      icon={<Users className="h-6 w-6 text-[#888]" />}
      tone="neutral"
      title={<>Join {invite.team?.name}</>}
      description={
        <>
          {invite.invitedBy} has invited you to join as a{" "}
          <Badge variant="secondary">{invite.role}</Badge>
        </>
      }
    >
      <CardContent className="space-y-4">
        {error && (
          <div className="border-2 border-[#dc2626] bg-[#dc2626]/10 p-3 text-sm text-[#dc2626]">
            {error}
          </div>
        )}
        <Button className="w-full" onClick={handleAccept} disabled={isAccepting}>
          {isAccepting ? (
            "Joining..."
          ) : (
            <>
              <Check className="mr-2 h-4 w-4" />
              Accept invitation
            </>
          )}
        </Button>
        <Link to="/" preload="intent" className="block">
          <Button variant="ghost" className="w-full">
            Decline
          </Button>
        </Link>
      </CardContent>
    </StatusCard>
  );
}
