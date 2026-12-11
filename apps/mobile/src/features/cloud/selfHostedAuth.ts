import {
  SelfHostedRelaySessionManager,
  type SelfHostedSessionSnapshot,
  type SelfHostedSessionStorage,
} from "@t3tools/client-runtime/relay";
import { normalizeSelfHostedRelayUrl } from "@t3tools/shared/relayUrl";
import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";

const SECURE_STORE_KEY = "t4code_self_hosted_relay_session_v1";

function createMobileStorage(): SelfHostedSessionStorage {
  return {
    read: () => SecureStore.getItemAsync(SECURE_STORE_KEY),
    write: (value: string) => SecureStore.setItemAsync(SECURE_STORE_KEY, value),
    remove: () => SecureStore.deleteItemAsync(SECURE_STORE_KEY),
  };
}

function readExtraDefaultRelayUrl(): string {
  const extra = Constants.expoConfig?.extra as
    | { readonly relay?: { readonly url?: unknown } }
    | undefined;
  const raw = typeof extra?.relay?.url === "string" ? extra.relay.url : "";
  return normalizeSelfHostedRelayUrl(raw) ?? "";
}

export const mobileSelfHostedSessionManager = new SelfHostedRelaySessionManager({
  storage: createMobileStorage(),
  defaultServerUrl: readExtraDefaultRelayUrl(),
});

export interface MobileSelfHostedAuthHookValue extends SelfHostedSessionSnapshot {
  readonly userId: string | null;
  readonly getToken: () => Promise<string | null>;
  readonly signIn: SelfHostedRelaySessionManager["signIn"];
  readonly register: SelfHostedRelaySessionManager["register"];
  readonly signOut: SelfHostedRelaySessionManager["signOut"];
  readonly changePassword: SelfHostedRelaySessionManager["changePassword"];
  readonly listUsers: SelfHostedRelaySessionManager["listUsers"];
  readonly createUser: SelfHostedRelaySessionManager["createUser"];
  readonly deleteUser: SelfHostedRelaySessionManager["deleteUser"];
}

export function useSelfHostedAuth(): MobileSelfHostedAuthHookValue {
  const snapshot = useSyncExternalStore(
    mobileSelfHostedSessionManager.subscribe,
    mobileSelfHostedSessionManager.getSnapshot,
    mobileSelfHostedSessionManager.getSnapshot,
  );
  return {
    ...snapshot,
    userId: snapshot.user?.id ?? null,
    getToken: mobileSelfHostedSessionManager.getValidAccessToken,
    signIn: (input) => mobileSelfHostedSessionManager.signIn(input),
    register: (input) => mobileSelfHostedSessionManager.register(input),
    signOut: () => mobileSelfHostedSessionManager.signOut(),
    changePassword: (input) => mobileSelfHostedSessionManager.changePassword(input),
    listUsers: () => mobileSelfHostedSessionManager.listUsers(),
    createUser: (input) => mobileSelfHostedSessionManager.createUser(input),
    deleteUser: (userId) => mobileSelfHostedSessionManager.deleteUser(userId),
  };
}
