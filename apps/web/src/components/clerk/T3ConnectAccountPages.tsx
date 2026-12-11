import { type ReactNode } from "react";

import { openSelfHostedAuthDialog, useSelfHostedAuth } from "../../cloud/selfHostedAuth";

export type T3ConnectAccountPageUrl = "mobile-clients" | "t3-connect" | "t3-chat";

export function useT3ConnectAccountPage(): {
  readonly open: ((page?: T3ConnectAccountPageUrl) => void) | null;
  readonly portals: ReactNode;
} {
  const { isSignedIn } = useSelfHostedAuth();

  const open = () => {
    openSelfHostedAuthDialog("devices");
  };

  return { open: isSignedIn ? open : null, portals: null };
}
