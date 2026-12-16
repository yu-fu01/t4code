import type { ReactNode } from "react";

/**
 * T4 uses self-hosted relay sign-in configured in Settings rather than Clerk's
 * desktop onboarding flow, so fresh installs proceed directly to agent setup.
 */
export function DesktopSignInStep({
  children,
}: {
  readonly enabled: boolean;
  readonly children: ReactNode;
}) {
  return children;
}
