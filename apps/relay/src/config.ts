// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off globalConsole:off extendsNativeError:off globalFetch:off
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import type { SelfHostedRelayRegistrationMode } from "@t3tools/contracts/relay";
import { normalizeSelfHostedRelayUrl } from "@t3tools/shared/relayUrl";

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
  };
}
