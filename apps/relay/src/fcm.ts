// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- Self-hosted relay/auth module runs directly on standard Node/Web APIs outside Effect runtime.
import * as NodeCrypto from "node:crypto";
import type { FcmServiceAccountConfig } from "./config.ts";

const GOOGLE_OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const ACCESS_TOKEN_TTL_MS = 50 * 60 * 1000;
const HTTP_TIMEOUT_MS = 10_000;

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function signGoogleJwtAssertion(account: FcmServiceAccountConfig, nowSeconds: number): string {
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: account.clientEmail,
      scope: FCM_SCOPE,
      aud: GOOGLE_OAUTH_TOKEN_URL,
      iat: nowSeconds,
      exp: nowSeconds + 3600,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const signature = NodeCrypto.sign("RSA-SHA256", Buffer.from(signingInput, "utf8"), {
    key: account.privateKey,
  });
  return `${signingInput}.${base64UrlEncode(signature)}`;
}

export interface FcmSendResult {
  readonly ok: boolean;
  readonly unregistered: boolean;
  readonly status: number | null;
  readonly reason: string | null;
}

export interface FcmSender {
  readonly enabled: boolean;
  readonly send: (input: {
    readonly token: string;
    readonly packageName: string | null;
    readonly data: Readonly<Record<string, string>>;
    readonly alert: boolean;
  }) => Promise<FcmSendResult>;
}

function isUnregisteredFcmError(status: number, body: unknown): boolean {
  if (status === 404) return true;
  if (typeof body !== "object" || body === null) return false;
  const error = (body as { error?: { status?: unknown; details?: unknown } }).error;
  if (!error) return false;
  if (error.status === "NOT_FOUND") return true;
  if (Array.isArray(error.details)) {
    return error.details.some(
      (detail) =>
        typeof detail === "object" &&
        detail !== null &&
        (detail as { errorCode?: unknown }).errorCode === "UNREGISTERED",
    );
  }
  return false;
}

export function createFcmSender(
  account: FcmServiceAccountConfig | null,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): FcmSender {
  if (!account) {
    return {
      enabled: false,
      send: async () => ({
        ok: false,
        unregistered: false,
        status: null,
        reason: "fcm_not_configured",
      }),
    };
  }

  let cachedToken: { readonly token: string; readonly expiresAtMs: number } | null = null;

  async function getAccessToken(): Promise<string> {
    const now = Date.now();
    if (cachedToken && cachedToken.expiresAtMs > now) {
      return cachedToken.token;
    }
    const assertion = signGoogleJwtAssertion(account!, Math.floor(now / 1000));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
    try {
      const res = await fetchImpl(GOOGLE_OAUTH_TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion,
        }).toString(),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Google OAuth token exchange failed (${res.status})`);
      }
      const body = (await res.json()) as { access_token?: unknown };
      if (typeof body.access_token !== "string" || !body.access_token.trim()) {
        throw new Error("Google OAuth response missing access_token");
      }
      cachedToken = {
        token: body.access_token,
        expiresAtMs: now + ACCESS_TOKEN_TTL_MS,
      };
      return cachedToken.token;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    enabled: true,
    send: async (input) => {
      if (Buffer.byteLength(JSON.stringify(input.data), "utf8") > 4096) {
        return { ok: false, unregistered: false, status: null, reason: "payload_too_large" };
      }
      try {
        const accessToken = await getAccessToken();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
        try {
          const res = await fetchImpl(
            `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.projectId)}/messages:send`,
            {
              method: "POST",
              headers: {
                authorization: `Bearer ${accessToken}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({
                message: {
                  token: input.token,
                  data: input.data,
                  android: {
                    priority: "HIGH",
                    ttl: "300s",
                    ...(!input.alert ? { collapse_key: "t3-agent-activity" } : {}),
                    ...(input.packageName ? { restricted_package_name: input.packageName } : {}),
                  },
                },
              }),
              signal: controller.signal,
            },
          );
          if (res.ok) {
            return { ok: true, unregistered: false, status: res.status, reason: null };
          }
          if (res.status === 401) {
            cachedToken = null;
          }
          const body = await res.json().catch(() => null);
          const unregistered = isUnregisteredFcmError(res.status, body);
          return {
            ok: false,
            unregistered,
            status: res.status,
            reason: unregistered ? "unregistered" : `fcm_http_${res.status}`,
          };
        } finally {
          clearTimeout(timer);
        }
      } catch (error) {
        return {
          ok: false,
          unregistered: false,
          status: null,
          reason: error instanceof Error ? error.message : "fcm_send_failed",
        };
      }
    },
  };
}
