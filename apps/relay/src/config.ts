// oxlint-disable effecttsgo/node-builtin-import -- Self-hosted relay/auth module runs directly on standard Node/Web APIs outside Effect runtime.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import type { SelfHostedRelayRegistrationMode } from "@t3tools/contracts/relay";
import { normalizeSelfHostedRelayUrl } from "@t3tools/shared/relayUrl";

export interface FcmServiceAccountConfig {
  readonly projectId: string;
  readonly clientEmail: string;
  readonly privateKey: string;
}

export interface RelayServerConfig {
  readonly host: string;
  readonly port: number;
  readonly dataDir: string;
  readonly dbPath: string;
  readonly publicUrl: string | null;
  readonly registrationMode: SelfHostedRelayRegistrationMode;
  readonly adminUsername: string | null;
  readonly adminPassword: string | null;
  readonly accessTokenTtlSeconds: number;
  readonly refreshTokenTtlSeconds: number;
  readonly dpopTokenTtlSeconds: number;
  readonly corsOrigin: string;
  readonly version: string;
  readonly fcmServiceAccount: FcmServiceAccountConfig | null;
  readonly notificationWebhookUrl: string | null;
  readonly notificationWebhookSecret: string | null;
}

function parseFcmServiceAccount(raw: string): FcmServiceAccountConfig {
  const parsed = JSON.parse(raw) as {
    project_id?: unknown;
    client_email?: unknown;
    private_key?: unknown;
  };
  if (
    typeof parsed.project_id !== "string" ||
    !parsed.project_id.trim() ||
    typeof parsed.client_email !== "string" ||
    !parsed.client_email.trim() ||
    typeof parsed.private_key !== "string" ||
    !parsed.private_key.trim()
  ) {
    throw new Error(
      "Invalid FCM service account JSON: project_id, client_email, and private_key are required.",
    );
  }
  return {
    projectId: parsed.project_id.trim(),
    clientEmail: parsed.client_email.trim(),
    privateKey: parsed.private_key,
  };
}

function loadFcmServiceAccount(
  env: Readonly<Record<string, string | undefined>>,
): FcmServiceAccountConfig | null {
  const inlineJson = env.T4_RELAY_FCM_SERVICE_ACCOUNT_JSON?.trim();
  if (inlineJson) {
    return parseFcmServiceAccount(inlineJson);
  }
  const filePath = env.T4_RELAY_FCM_SERVICE_ACCOUNT_FILE?.trim();
  if (filePath) {
    return parseFcmServiceAccount(NodeFS.readFileSync(filePath, "utf8"));
  }
  return null;
}

export function loadRelayServerConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): RelayServerConfig {
  const host = env.T4_RELAY_HOST?.trim() || "0.0.0.0";
  const rawPort = Number.parseInt(env.T4_RELAY_PORT?.trim() || "8787", 10);
  const port = Number.isFinite(rawPort) && rawPort >= 0 && rawPort <= 65535 ? rawPort : 8787;
  const dataDir = env.T4_RELAY_DATA_DIR?.trim() || NodePath.join(NodeOS.homedir(), ".t4-relay");
  const dbPath = env.T4_RELAY_DB_PATH?.trim() || NodePath.join(dataDir, "relay.sqlite");
  const rawPublicUrl = env.T4_RELAY_PUBLIC_URL?.trim();
  const publicUrl = rawPublicUrl ? normalizeSelfHostedRelayUrl(rawPublicUrl) : null;
  if (rawPublicUrl && !publicUrl) {
    throw new Error(`Invalid T4_RELAY_PUBLIC_URL: ${rawPublicUrl}`);
  }
  const rawReg = env.T4_RELAY_REGISTRATION_MODE?.trim().toLowerCase();
  const registrationMode: SelfHostedRelayRegistrationMode = rawReg === "open" ? "open" : "closed";
  const adminUsername = env.T4_RELAY_ADMIN_USER?.trim() || null;
  const adminPassword = env.T4_RELAY_ADMIN_PASSWORD || null;
  const corsOrigin = env.T4_RELAY_CORS_ORIGIN?.trim() || "*";
  const fcmServiceAccount = loadFcmServiceAccount(env);
  const rawWebhookUrl = env.T4_RELAY_NOTIFICATION_WEBHOOK_URL?.trim() || null;
  const notificationWebhookUrl = rawWebhookUrl ? normalizeSelfHostedRelayUrl(rawWebhookUrl) : null;
  if (rawWebhookUrl && !notificationWebhookUrl) {
    throw new Error(`Invalid T4_RELAY_NOTIFICATION_WEBHOOK_URL: ${rawWebhookUrl}`);
  }
  const notificationWebhookSecret = env.T4_RELAY_NOTIFICATION_WEBHOOK_SECRET?.trim() || null;

  return {
    host,
    port,
    dataDir,
    dbPath,
    publicUrl,
    registrationMode,
    adminUsername,
    adminPassword,
    accessTokenTtlSeconds: 15 * 60,
    refreshTokenTtlSeconds: 30 * 24 * 60 * 60,
    dpopTokenTtlSeconds: 10 * 60,
    corsOrigin,
    version: "0.1.0",
    fcmServiceAccount,
    notificationWebhookUrl,
    notificationWebhookSecret,
  };
}
