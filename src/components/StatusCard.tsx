import type { ReactNode } from "react";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const ICON_BOX_CLASS = {
  plain: "border-[#1a1a1a]",
  neutral: "border-[#1a1a1a] bg-[#e8e8e0]",
  error: "border-[#dc2626] bg-[#dc2626]/10",
  warning: "border-[#ca8a04] bg-[#ca8a04]/10",
};

/** Full-page card for states like an expired link. Pass any CardContent as children. */
export function StatusCard({
  icon,
  tone,
  title,
  description,
  children,
}: {
  icon: ReactNode;
  tone: keyof typeof ICON_BOX_CLASS;
  title: ReactNode;
  description: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8] p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <div
            className={`mx-auto mb-4 flex h-12 w-12 items-center justify-center border-2 ${ICON_BOX_CLASS[tone]}`}
          >
            {icon}
          </div>
          <CardTitle>{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        {children}
      </Card>
    </div>
  );
}
