// oxlint-disable effecttsgo/extends-native-error, effecttsgo/global-timers -- Self-hosted relay/auth module runs directly on standard Node/Web APIs outside Effect runtime.
import type {
  SelfHostedRelayChangePasswordRequest,
  SelfHostedRelayCreateUserRequest,
  SelfHostedRelayCreateUserResponse,
  SelfHostedRelayListUsersResponse,
  SelfHostedRelayLoginRequest,
  SelfHostedRelayLoginResponse,
  SelfHostedRelayRefreshResponse,
  SelfHostedRelayRegisterRequest,
} from "@t3tools/contracts/relay";
import { normalizeSelfHostedRelayUrl } from "@t3tools/shared/relayUrl";

export class SelfHostedRelayAuthError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code = "request_failed") {
    super(message);
    this.name = "SelfHostedRelayAuthError";
    this.status = status;
    this.code = code;
  }
}

export interface SelfHostedAuthFetchOptions {
  readonly fetchImpl?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 12_000;

async function relayJsonRequest<T>(
  serverUrl: string,
  path: string,
  init: {
    readonly method?: string;
    readonly body?: unknown;
    readonly accessToken?: string;
  },
  options?: SelfHostedAuthFetchOptions,
): Promise<T> {
  const normalized = normalizeSelfHostedRelayUrl(serverUrl);
  if (!normalized) {
    throw new SelfHostedRelayAuthError("Invalid relay server URL.", 0, "invalid_url");
  }
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  try {
    const headers: Record<string, string> = {};
    if (init.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    if (init.accessToken) {
      headers.authorization = `Bearer ${init.accessToken}`;
    }
    const response = await fetchFn(`${normalized}${path}`, {
      method: init.method ?? "GET",
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: controller.signal,
    });
    const text = await response.text();
    let parsed: Record<string, unknown> | null = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = null;
      }
    }
    if (!response.ok) {
      const message =
        (typeof parsed?.message === "string" && parsed.message) ||
        `Server returned HTTP ${response.status}.`;
      const code = (typeof parsed?.code === "string" && parsed.code) || `http_${response.status}`;
      throw new SelfHostedRelayAuthError(message, response.status, code);
    }
    return parsed as T;
  } catch (error) {
    if (error instanceof SelfHostedRelayAuthError) {
      throw error;
    }
    if (error instanceof Error && error.name === "AbortError") {
      throw new SelfHostedRelayAuthError("Timed out connecting to the relay server.", 0, "timeout");
    }
    throw new SelfHostedRelayAuthError(
      error instanceof Error ? error.message : "Could not reach the relay server.",
      0,
      "network_error",
    );
  } finally {
    clearTimeout(timer);
  }
}

export function loginSelfHostedRelay(
  serverUrl: string,
  payload: SelfHostedRelayLoginRequest,
  options?: SelfHostedAuthFetchOptions,
): Promise<SelfHostedRelayLoginResponse> {
  return relayJsonRequest<SelfHostedRelayLoginResponse>(
    serverUrl,
    "/v1/auth/login",
    { method: "POST", body: payload },
    options,
  );
}

export function registerSelfHostedRelay(
  serverUrl: string,
  payload: SelfHostedRelayRegisterRequest,
  options?: SelfHostedAuthFetchOptions,
): Promise<SelfHostedRelayLoginResponse> {
  return relayJsonRequest<SelfHostedRelayLoginResponse>(
    serverUrl,
    "/v1/auth/register",
    { method: "POST", body: payload },
    options,
  );
}

export function refreshSelfHostedRelayToken(
  serverUrl: string,
  refreshToken: string,
  options?: SelfHostedAuthFetchOptions,
): Promise<SelfHostedRelayRefreshResponse> {
  return relayJsonRequest<SelfHostedRelayRefreshResponse>(
    serverUrl,
    "/v1/auth/refresh",
    { method: "POST", body: { refreshToken } },
    options,
  );
}

export function logoutSelfHostedRelay(
  serverUrl: string,
  refreshToken: string | undefined,
  options?: SelfHostedAuthFetchOptions,
): Promise<{ readonly ok: boolean }> {
  return relayJsonRequest<{ readonly ok: boolean }>(
    serverUrl,
    "/v1/auth/logout",
    { method: "POST", body: refreshToken ? { refreshToken } : {} },
    options,
  );
}

export function changeSelfHostedPassword(
  serverUrl: string,
  accessToken: string,
  payload: SelfHostedRelayChangePasswordRequest,
  options?: SelfHostedAuthFetchOptions,
): Promise<{ readonly ok: boolean }> {
  return relayJsonRequest<{ readonly ok: boolean }>(
    serverUrl,
    "/v1/auth/password",
    { method: "POST", accessToken, body: payload },
    options,
  );
}

export function listSelfHostedUsers(
  serverUrl: string,
  accessToken: string,
  options?: SelfHostedAuthFetchOptions,
): Promise<SelfHostedRelayListUsersResponse> {
  return relayJsonRequest<SelfHostedRelayListUsersResponse>(
    serverUrl,
    "/v1/admin/users",
    { method: "GET", accessToken },
    options,
  );
}

export function createSelfHostedUser(
  serverUrl: string,
  accessToken: string,
  payload: SelfHostedRelayCreateUserRequest,
  options?: SelfHostedAuthFetchOptions,
): Promise<SelfHostedRelayCreateUserResponse> {
  return relayJsonRequest<SelfHostedRelayCreateUserResponse>(
    serverUrl,
    "/v1/admin/users",
    { method: "POST", accessToken, body: payload },
    options,
  );
}

export function deleteSelfHostedUser(
  serverUrl: string,
  accessToken: string,
  userId: string,
  options?: SelfHostedAuthFetchOptions,
): Promise<{ readonly ok: boolean }> {
  return relayJsonRequest<{ readonly ok: boolean }>(
    serverUrl,
    `/v1/admin/users/${encodeURIComponent(userId)}`,
    { method: "DELETE", accessToken },
    options,
  );
}
