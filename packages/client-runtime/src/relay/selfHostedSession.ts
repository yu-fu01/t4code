// oxlint-disable effecttsgo/global-date -- Self-hosted relay/auth module runs directly on standard Node/Web APIs outside Effect runtime.
import type {
  SelfHostedRelayChangePasswordRequest,
  SelfHostedRelayCreateUserRequest,
  SelfHostedRelayLoginResponse,
  SelfHostedRelayRole,
  SelfHostedRelayUser,
} from "@t3tools/contracts/relay";
import { parseRelayServerUrlInput } from "@t3tools/shared/relayUrl";
import type { CloudAccountSource } from "./cloudAccountService.ts";
import {
  changeSelfHostedPassword,
  createSelfHostedUser,
  deleteSelfHostedUser,
  listSelfHostedUsers,
  loginSelfHostedRelay,
  logoutSelfHostedRelay,
  refreshSelfHostedRelayToken,
  registerSelfHostedRelay,
  SelfHostedRelayAuthError,
  type SelfHostedAuthFetchOptions,
} from "./selfHostedAuth.ts";

export interface PersistedSelfHostedSession {
  readonly serverUrl: string;
  readonly user: SelfHostedRelayUser;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly accessTokenExpiresAt: number;
}

export interface SelfHostedSessionSnapshot {
  readonly isLoaded: boolean;
  readonly isSignedIn: boolean;
  readonly serverUrl: string | null;
  readonly lastServerUrl: string;
  readonly user: SelfHostedRelayUser | null;
  /** Unique account key combining server URL + user ID so switching servers always isolates state. */
  readonly accountKey: string | null;
}

export interface SelfHostedSessionStorage {
  readonly read: () => Promise<string | null> | string | null;
  readonly write: (value: string) => Promise<void> | void;
  readonly remove: () => Promise<void> | void;
}

interface StoredPayload {
  readonly session: PersistedSelfHostedSession | null;
  readonly lastServerUrl: string;
}

const ACCESS_TOKEN_REFRESH_BUFFER_MS = 60_000;

function makeSelfHostedAccountKey(serverUrl: string, userId: string): string {
  return `${serverUrl}::${userId}`;
}

export class SelfHostedRelaySessionManager implements CloudAccountSource {
  private readonly storage: SelfHostedSessionStorage;
  private readonly fetchOptions: SelfHostedAuthFetchOptions | undefined;
  private session: PersistedSelfHostedSession | null = null;
  private lastServerUrl = "";
  private loaded = false;
  private snapshot: SelfHostedSessionSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly accountListeners = new Set<
    (resources: {
      readonly client?: { readonly id?: string | null | undefined } | null | undefined;
      readonly user?: { readonly id: string } | null | undefined;
    }) => void
  >();
  private pendingRefresh: Promise<string | null> | null = null;

  constructor(options: {
    readonly storage: SelfHostedSessionStorage;
    readonly defaultServerUrl?: string;
    readonly fetchOptions?: SelfHostedAuthFetchOptions;
  }) {
    this.storage = options.storage;
    this.fetchOptions = options.fetchOptions;
    this.lastServerUrl = options.defaultServerUrl ?? "";
    this.snapshot = this.buildSnapshot();
  }

  private buildSnapshot(): SelfHostedSessionSnapshot {
    const serverUrl = this.session?.serverUrl ?? null;
    const user = this.session?.user ?? null;
    return {
      isLoaded: this.loaded,
      isSignedIn: this.session !== null,
      serverUrl,
      lastServerUrl: this.lastServerUrl,
      user,
      accountKey: serverUrl && user ? makeSelfHostedAccountKey(serverUrl, user.id) : null,
    };
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) {
      listener();
    }
    const accountPayload = {
      client: { id: "self-hosted" },
      user: this.loaded
        ? this.snapshot.accountKey
          ? { id: this.snapshot.accountKey }
          : null
        : undefined,
    };
    for (const listener of this.accountListeners) {
      listener(accountPayload);
    }
  }

  private async persist(): Promise<void> {
    const payload: StoredPayload = {
      session: this.session,
      lastServerUrl: this.lastServerUrl,
    };
    await this.storage.write(JSON.stringify(payload));
  }

  private applyLoginResponse(serverUrl: string, response: SelfHostedRelayLoginResponse): void {
    this.session = {
      serverUrl,
      user: response.user,
      accessToken: response.accessToken,
      refreshToken: response.refreshToken,
      accessTokenExpiresAt: Date.now() + response.expiresIn * 1_000,
    };
    this.lastServerUrl = serverUrl;
    this.loaded = true;
    this.emit();
  }

  /** Loads any persisted session from storage. Safe to call multiple times. */
  async hydrate(): Promise<void> {
    if (this.loaded) return;
    try {
      const raw = await this.storage.read();
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<StoredPayload>;
        if (typeof parsed.lastServerUrl === "string" && parsed.lastServerUrl.length > 0) {
          this.lastServerUrl = parsed.lastServerUrl;
        }
        if (
          parsed.session &&
          typeof parsed.session.serverUrl === "string" &&
          typeof parsed.session.accessToken === "string" &&
          typeof parsed.session.refreshToken === "string" &&
          parsed.session.user &&
          typeof parsed.session.user.id === "string"
        ) {
          this.session = parsed.session;
          this.lastServerUrl = parsed.session.serverUrl;
        }
      }
    } catch {
      this.session = null;
    } finally {
      this.loaded = true;
      this.emit();
    }
  }

  /** Synchronously hydrates if storage.read() returns a synchronous value (e.g. localStorage). */
  hydrateSync(): void {
    if (this.loaded) return;
    try {
      const maybe = this.storage.read();
      if (typeof maybe === "string") {
        const parsed = JSON.parse(maybe) as Partial<StoredPayload>;
        if (typeof parsed.lastServerUrl === "string" && parsed.lastServerUrl.length > 0) {
          this.lastServerUrl = parsed.lastServerUrl;
        }
        if (
          parsed.session &&
          typeof parsed.session.serverUrl === "string" &&
          typeof parsed.session.accessToken === "string" &&
          typeof parsed.session.refreshToken === "string" &&
          parsed.session.user &&
          typeof parsed.session.user.id === "string"
        ) {
          this.session = parsed.session;
          this.lastServerUrl = parsed.session.serverUrl;
        }
        this.loaded = true;
        this.emit();
        return;
      }
      if (maybe === null) {
        this.loaded = true;
        this.emit();
        return;
      }
    } catch {
      this.loaded = true;
      this.emit();
      return;
    }
    void this.hydrate();
  }

  getSnapshot = (): SelfHostedSessionSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  addListener(
    listener: (resources: {
      readonly client?: { readonly id?: string | null | undefined } | null | undefined;
      readonly user?: { readonly id: string } | null | undefined;
    }) => void,
  ): () => void {
    this.accountListeners.add(listener);
    listener({
      client: { id: "self-hosted" },
      user: this.loaded
        ? this.snapshot.accountKey
          ? { id: this.snapshot.accountKey }
          : null
        : undefined,
    });
    return () => {
      this.accountListeners.delete(listener);
    };
  }

  getActiveServerUrl(): string | null {
    return this.session?.serverUrl ?? null;
  }

  getValidAccessToken = async (): Promise<string | null> => {
    const current = this.session;
    if (!current) return null;
    if (current.accessTokenExpiresAt > Date.now() + ACCESS_TOKEN_REFRESH_BUFFER_MS) {
      return current.accessToken;
    }
    if (this.pendingRefresh) {
      return await this.pendingRefresh;
    }
    let refreshOp: Promise<string | null> | null = null;
    refreshOp = (async (): Promise<string | null> => {
      try {
        const refreshed = await refreshSelfHostedRelayToken(
          current.serverUrl,
          current.refreshToken,
          this.fetchOptions,
        );
        // Only apply if the user hasn't signed out or switched accounts mid-refresh.
        if (this.session?.refreshToken !== current.refreshToken) {
          return this.session?.accessToken ?? null;
        }
        this.applyLoginResponse(current.serverUrl, refreshed);
        await this.persist();
        return refreshed.accessToken;
      } catch (error) {
        if (error instanceof SelfHostedRelayAuthError && error.status === 401) {
          if (this.session?.refreshToken === current.refreshToken) {
            this.session = null;
            this.emit();
            await this.persist();
          }
          return null;
        }
        // On transient network errors, return the existing token if not yet completely expired.
        return current.accessTokenExpiresAt > Date.now() ? current.accessToken : null;
      } finally {
        if (this.pendingRefresh === refreshOp) {
          this.pendingRefresh = null;
        }
      }
    })();
    this.pendingRefresh = refreshOp;
    return await refreshOp;
  };

  async signIn(input: {
    readonly serverUrl: string;
    readonly username: string;
    readonly password: string;
    readonly deviceLabel?: string;
  }): Promise<SelfHostedRelayUser> {
    const normalized = parseRelayServerUrlInput(input.serverUrl);
    if (!normalized) {
      throw new SelfHostedRelayAuthError(
        "Enter a valid server domain or IP address.",
        0,
        "invalid_url",
      );
    }
    const response = await loginSelfHostedRelay(
      normalized,
      {
        username: input.username.trim(),
        password: input.password,
        ...(input.deviceLabel ? { deviceLabel: input.deviceLabel } : {}),
      },
      this.fetchOptions,
    );
    this.applyLoginResponse(normalized, response);
    await this.persist();
    return response.user;
  }

  async register(input: {
    readonly serverUrl: string;
    readonly username: string;
    readonly password: string;
    readonly deviceLabel?: string;
  }): Promise<SelfHostedRelayUser> {
    const normalized = parseRelayServerUrlInput(input.serverUrl);
    if (!normalized) {
      throw new SelfHostedRelayAuthError(
        "Enter a valid server domain or IP address.",
        0,
        "invalid_url",
      );
    }
    const response = await registerSelfHostedRelay(
      normalized,
      {
        username: input.username.trim(),
        password: input.password,
        ...(input.deviceLabel ? { deviceLabel: input.deviceLabel } : {}),
      },
      this.fetchOptions,
    );
    this.applyLoginResponse(normalized, response);
    await this.persist();
    return response.user;
  }

  async signOut(): Promise<void> {
    const previous = this.session;
    this.session = null;
    this.loaded = true;
    this.emit();
    await this.persist();
    if (previous) {
      try {
        await logoutSelfHostedRelay(previous.serverUrl, previous.refreshToken, this.fetchOptions);
      } catch {
        // Best-effort server-side revocation; local session is already cleared.
      }
    }
  }

  async changePassword(input: SelfHostedRelayChangePasswordRequest): Promise<void> {
    const current = this.session;
    const token = await this.getValidAccessToken();
    if (!current || !token) {
      throw new SelfHostedRelayAuthError("Sign in first.", 401, "not_signed_in");
    }
    await changeSelfHostedPassword(current.serverUrl, token, input, this.fetchOptions);
    // Re-login transparently with the new password so this device stays signed in cleanly.
    const relogged = await loginSelfHostedRelay(
      current.serverUrl,
      { username: current.user.username, password: input.newPassword },
      this.fetchOptions,
    );
    this.applyLoginResponse(current.serverUrl, relogged);
    await this.persist();
  }

  async listUsers(): Promise<ReadonlyArray<SelfHostedRelayUser>> {
    const current = this.session;
    const token = await this.getValidAccessToken();
    if (!current || !token) {
      throw new SelfHostedRelayAuthError("Sign in first.", 401, "not_signed_in");
    }
    const res = await listSelfHostedUsers(current.serverUrl, token, this.fetchOptions);
    return res.users;
  }

  async createUser(input: {
    readonly username: string;
    readonly password: string;
    readonly role?: SelfHostedRelayRole;
  }): Promise<SelfHostedRelayUser> {
    const current = this.session;
    const token = await this.getValidAccessToken();
    if (!current || !token) {
      throw new SelfHostedRelayAuthError("Sign in first.", 401, "not_signed_in");
    }
    const payload: SelfHostedRelayCreateUserRequest = {
      username: input.username.trim(),
      password: input.password,
      ...(input.role ? { role: input.role } : {}),
    };
    const res = await createSelfHostedUser(current.serverUrl, token, payload, this.fetchOptions);
    return res.user;
  }

  async deleteUser(userId: string): Promise<void> {
    const current = this.session;
    const token = await this.getValidAccessToken();
    if (!current || !token) {
      throw new SelfHostedRelayAuthError("Sign in first.", 401, "not_signed_in");
    }
    await deleteSelfHostedUser(current.serverUrl, token, userId, this.fetchOptions);
  }
}
