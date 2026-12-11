import {
  createCloudAccountService,
  ManagedRelay,
  type SelfHostedRelaySessionManager,
  setManagedRelaySession,
} from "@t3tools/client-runtime/relay";
import {
  reportAtomCommandResult,
  runAtomCommand,
  settleAsyncResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import { useEffect, type ReactNode } from "react";

import { environmentCatalog } from "../connection/catalog";
import { runtime } from "../lib/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { relayEnvironmentDiscovery } from "../state/relay";
import { selfHostedSessionManager, useSelfHostedAuth } from "./selfHostedAuth";

export function deactivateManagedRelayAuthentication(): void {
  setManagedRelaySession(appAtomRegistry, null);
}

export function activateManagedRelayAuthentication(
  accountId: string,
  readClerkToken: () => Promise<string | null>,
): void {
  setManagedRelaySession(appAtomRegistry, {
    accountId,
    readClerkToken,
  });
}

// A failed route removal fails the switch, so the next account never activates over the old routes.
async function cleanUpManagedRelayAccount(): Promise<void> {
  const [removal, tokenReset] = await Promise.all([
    runAtomCommand(appAtomRegistry, environmentCatalog.removeRelayEnvironments, undefined, {
      reportFailure: false,
      reportDefect: false,
    }),
    settleAsyncResult(() =>
      runtime.runPromiseExit(
        ManagedRelay.ManagedRelayClient.pipe(Effect.flatMap((client) => client.resetTokenCache)),
      ),
    ),
  ]);
  reportAtomCommandResult(tokenReset, { label: "cloud account cleanup" });
  if (removal._tag !== "Success") throw squashAtomCommandFailure(removal);
}

const managedRelayAccountService = createCloudAccountService<SelfHostedRelaySessionManager>({
  deactivate: deactivateManagedRelayAuthentication,
  detach: deactivateManagedRelayAuthentication,
  cleanUp: cleanUpManagedRelayAccount,
  activate: ({ source, accountId }) =>
    activateManagedRelayAuthentication(accountId, source.getValidAccessToken),
});

function SelfHostedPresenceSubscription() {
  const { accountKey, isSignedIn, serverUrl } = useSelfHostedAuth();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the self-hosted relay SSE stream so newly online/offline devices refresh automatically
  useEffect(() => {
    if (!accountKey || !isSignedIn || !serverUrl || typeof EventSource === "undefined") {
      return;
    }
    let closed = false;
    let source: EventSource | null = null;

    const triggerRefresh = () => {
      void runAtomCommand(appAtomRegistry, relayEnvironmentDiscovery.refresh, undefined, {
        reportFailure: false,
        reportDefect: false,
      });
    };

    void selfHostedSessionManager.getValidAccessToken().then((token) => {
      if (closed || !token) return;
      const url = `${serverUrl}/v1/events?token=${encodeURIComponent(token)}`;
      source = new EventSource(url);
      source.addEventListener("environment_online", triggerRefresh);
      source.addEventListener("environment_offline", triggerRefresh);
      source.addEventListener("environment_linked", triggerRefresh);
      source.addEventListener("environment_unlinked", triggerRefresh);
    });

    return () => {
      closed = true;
      source?.close();
    };
  }, [accountKey, isSignedIn, serverUrl]);

  return null;
}

export function ManagedRelayAuthProvider({ children }: { readonly children: ReactNode }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches the self-hosted relay session manager to the managed relay account service
  useEffect(() => managedRelayAccountService.attach(selfHostedSessionManager), []);
  return (
    <>
      <SelfHostedPresenceSubscription />
      {children}
    </>
  );
}
