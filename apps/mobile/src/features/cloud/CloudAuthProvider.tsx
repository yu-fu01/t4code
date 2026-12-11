import type { ReactNode } from "react";

import { cloudAccountService } from "./cloudAccountService";
import { mobileSelfHostedSessionManager } from "./selfHostedAuth";

cloudAccountService.attach(mobileSelfHostedSessionManager);
void mobileSelfHostedSessionManager.hydrate();

export function CloudAuthProvider(props: { readonly children: ReactNode }) {
  return props.children;
}
