import {
  SelfHostedRelaySessionManager,
  type SelfHostedSessionSnapshot,
  type SelfHostedSessionStorage,
} from "@t3tools/client-runtime/relay";
import { normalizeSelfHostedRelayUrl } from "@t3tools/shared/relayUrl";
import { useSyncExternalStore } from "react";

const STORAGE_KEY = "t4code:self-hosted-relay-session:v1";

function createWebStorage(): SelfHostedSessionStorage {
  return {
    read: () => {
      if (typeof window === "undefined") return null;
      try {
        return window.localStorage.getItem(STORAGE_KEY);
      } catch {
        return null;
      }
    },
    write: (value: string) => {
      if (typeof window === "undefined") return;
      try {
        window.localStorage.setItem(STORAGE_KEY, value);
      } catch {
        // Ignore storage quota / private mode failures.
      }
    },
    remove: () => {
      if (typeof window === "undefined") return;
      try {
        window.localStorage.removeItem(STORAGE_KEY);
      } catch {
        // Ignore storage errors.
      }
    },
  };
}

const buildTimeDefaultServerUrl =
  normalizeSelfHostedRelayUrl(
    (import.meta.env.VITE_T3CODE_RELAY_URL as string | undefined) ?? "",
  ) ?? "";

export const selfHostedSessionManager = new SelfHostedRelaySessionManager({
  storage: createWebStorage(),
  defaultServerUrl: buildTimeDefaultServerUrl,
});
selfHostedSessionManager.hydrateSync();

export type SelfHostedAuthDialogTab = "devices" | "security" | "users";

export interface SelfHostedAuthDialogState {
  readonly open: boolean;
  readonly tab: SelfHostedAuthDialogTab;
}

let dialogState: SelfHostedAuthDialogState = { open: false, tab: "devices" };
const dialogListeners = new Set<() => void>();

function emitDialogState(): void {
  for (const listener of dialogListeners) {
    listener();
  }
}

export function openSelfHostedAuthDialog(tab: SelfHostedAuthDialogTab = "devices"): void {
  dialogState = { open: true, tab };
  emitDialogState();
}

export function closeSelfHostedAuthDialog(): void {
  if (!dialogState.open) return;
  dialogState = { ...dialogState, open: false };
  emitDialogState();
}

export function setSelfHostedAuthDialogTab(tab: SelfHostedAuthDialogTab): void {
  if (dialogState.tab === tab) return;
  dialogState = { ...dialogState, tab };
  emitDialogState();
}

export function useSelfHostedAuthDialogState(): SelfHostedAuthDialogState {
  return useSyncExternalStore(
    (listener) => {
      dialogListeners.add(listener);
      return () => {
        dialogListeners.delete(listener);
      };
    },
    () => dialogState,
    () => dialogState,
  );
}

export interface SelfHostedAuthHookValue extends SelfHostedSessionSnapshot {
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

export function useSelfHostedAuth(): SelfHostedAuthHookValue {
  const snapshot = useSyncExternalStore(
    selfHostedSessionManager.subscribe,
    selfHostedSessionManager.getSnapshot,
    selfHostedSessionManager.getSnapshot,
  );
  return {
    ...snapshot,
    userId: snapshot.user?.id ?? null,
    getToken: selfHostedSessionManager.getValidAccessToken,
    signIn: (input) => selfHostedSessionManager.signIn(input),
    register: (input) => selfHostedSessionManager.register(input),
    signOut: () => selfHostedSessionManager.signOut(),
    changePassword: (input) => selfHostedSessionManager.changePassword(input),
    listUsers: () => selfHostedSessionManager.listUsers(),
    createUser: (input) => selfHostedSessionManager.createUser(input),
    deleteUser: (userId) => selfHostedSessionManager.deleteUser(userId),
  };
}
