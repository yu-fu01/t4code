// oxlint-disable effecttsgo/node-builtin-import -- Self-hosted relay/auth module runs directly on standard Node/Web APIs outside Effect runtime.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import type {
  RelayAgentAwarenessPlatform,
  RelayAgentAwarenessPreferences,
  RelayApnsEnvironment,
  SelfHostedRelayRole,
  SelfHostedRelayUser,
} from "@t3tools/contracts/relay";

export interface StoredMobileDevice {
  readonly userId: string;
  readonly deviceId: string;
  readonly label: string;
  readonly platform: RelayAgentAwarenessPlatform;
  readonly iosMajorVersion: number | null;
  readonly androidApiLevel: number | null;
  readonly appVersion: string | null;
  readonly bundleId: string | null;
  readonly apsEnvironment: RelayApnsEnvironment | null;
  readonly pushToken: string | null;
  readonly pushToStartToken: string | null;
  readonly preferences: RelayAgentAwarenessPreferences;
  readonly lastAggregateJson: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface StoredAgentActivityRow {
  readonly environmentId: string;
  readonly threadId: string;
  readonly userId: string;
  readonly stateJson: string;
  readonly updatedAt: string;
}

export interface StoredUser extends SelfHostedRelayUser {
  readonly passwordHash: string;
}

export interface StoredSession {
  readonly id: string;
  readonly userId: string;
  readonly refreshTokenHash: string;
  readonly deviceLabel: string | null;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
  readonly createdAt: string;
}

export interface StoredEnvironment {
  readonly environmentId: string;
  readonly userId: string;
  readonly label: string;
  readonly environmentPublicKey: string;
  readonly providerKind: "manual" | "t3_relay";
  readonly httpBaseUrl: string;
  readonly wsBaseUrl: string;
  readonly relayIssuer: string;
  readonly tunnelTokenHash: string;
  readonly environmentCredentialHash: string;
  readonly notificationsEnabled: boolean;
  readonly liveActivitiesEnabled: boolean;
  readonly holdWebhooksWhileOffline: boolean;
  readonly linkedAt: string;
  readonly lastSeenAt: string | null;
}

export interface StoredLinkChallenge {
  readonly challenge: string;
  readonly userId: string;
  readonly notificationsEnabled: boolean;
  readonly liveActivitiesEnabled: boolean;
  readonly managedTunnelsEnabled: boolean;
  readonly expiresAt: string;
  readonly usedAt: string | null;
}

export type StoredHostRequestStatus =
  | "pending"
  | "approved"
  | "linked"
  | "rejected"
  | "cancelled"
  | "expired";

export interface StoredHostRequest {
  readonly requestId: string;
  readonly environmentId: string;
  readonly environmentPublicKey: string;
  readonly hostKeyThumbprint: string;
  readonly addressDigest: string;
  readonly managedTunnelsEnabled: boolean;
  readonly reportedJson: string;
  readonly status: StoredHostRequestStatus;
  readonly approverUserId: string | null;
  readonly linkChallenge: string | null;
  readonly linkChallengeExpiresAt: string | null;
  readonly createdAt: string;
  readonly lastSeenAt: string;
  readonly expiresAt: string;
  readonly decidedAt: string | null;
}

export type HostRequestCreateResult =
  | { readonly _tag: "created" | "reused"; readonly row: StoredHostRequest }
  | { readonly _tag: "rate_limited" };

export class RelayDatabase {
  private readonly db: NodeSqlite.DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      NodeFS.mkdirSync(NodePath.dirname(dbPath), { recursive: true });
    }
    this.db = new NodeSqlite.DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.migrate();
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS relay_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        disabled INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        refresh_token_hash TEXT NOT NULL UNIQUE,
        device_label TEXT,
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id);

      CREATE TABLE IF NOT EXISTS environments (
        environment_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        label TEXT NOT NULL,
        environment_public_key TEXT NOT NULL,
        provider_kind TEXT NOT NULL,
        http_base_url TEXT NOT NULL,
        ws_base_url TEXT NOT NULL,
        relay_issuer TEXT NOT NULL,
        tunnel_token_hash TEXT NOT NULL,
        environment_credential_hash TEXT NOT NULL,
        notifications_enabled INTEGER NOT NULL DEFAULT 0,
        live_activities_enabled INTEGER NOT NULL DEFAULT 0,
        hold_webhooks_while_offline INTEGER NOT NULL DEFAULT 0,
        linked_at TEXT NOT NULL,
        last_seen_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_environments_user_id ON environments(user_id);

      CREATE TABLE IF NOT EXISTS link_challenges (
        challenge TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        notifications_enabled INTEGER NOT NULL DEFAULT 0,
        live_activities_enabled INTEGER NOT NULL DEFAULT 0,
        managed_tunnels_enabled INTEGER NOT NULL DEFAULT 1,
        expires_at TEXT NOT NULL,
        used_at TEXT
      );

      CREATE TABLE IF NOT EXISTS mobile_devices (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_id TEXT NOT NULL,
        label TEXT NOT NULL,
        platform TEXT NOT NULL,
        ios_major_version INTEGER,
        android_api_level INTEGER,
        app_version TEXT,
        bundle_id TEXT,
        aps_environment TEXT,
        push_token TEXT,
        push_to_start_token TEXT,
        preferences_json TEXT NOT NULL,
        last_aggregate_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, device_id)
      );

      CREATE INDEX IF NOT EXISTS idx_mobile_devices_user_id ON mobile_devices(user_id);

      CREATE TABLE IF NOT EXISTS agent_activity_rows (
        environment_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        state_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (environment_id, thread_id)
      );

      CREATE INDEX IF NOT EXISTS idx_agent_activity_rows_user_id ON agent_activity_rows(user_id);

      CREATE TABLE IF NOT EXISTS host_requests (
        request_id TEXT PRIMARY KEY,
        environment_id TEXT NOT NULL,
        environment_public_key TEXT NOT NULL,
        host_key_thumbprint TEXT NOT NULL,
        address_digest TEXT NOT NULL,
        managed_tunnels_enabled INTEGER NOT NULL,
        reported_json TEXT NOT NULL,
        status TEXT NOT NULL,
        approver_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
        link_challenge TEXT,
        link_challenge_expires_at TEXT,
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        decided_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_host_requests_address ON host_requests(address_digest, created_at);
      CREATE INDEX IF NOT EXISTS idx_host_requests_expires ON host_requests(expires_at);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_host_requests_active_key
        ON host_requests(environment_id, host_key_thumbprint) WHERE status IN ('pending', 'approved');

      CREATE TABLE IF NOT EXISTS host_request_proofs (
        proof_key TEXT PRIMARY KEY,
        expires_at TEXT NOT NULL
      );
    `);
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM relay_meta WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare(
        "INSERT INTO relay_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value);
  }

  createUser(input: {
    readonly id: string;
    readonly username: string;
    readonly passwordHash: string;
    readonly role: SelfHostedRelayRole;
    readonly createdAt: string;
  }): StoredUser {
    this.db
      .prepare(
        "INSERT INTO users (id, username, password_hash, role, disabled, created_at) VALUES (?, ?, ?, ?, 0, ?)",
      )
      .run(input.id, input.username, input.passwordHash, input.role, input.createdAt);
    return {
      id: input.id,
      username: input.username,
      passwordHash: input.passwordHash,
      role: input.role,
      disabled: false,
      createdAt: input.createdAt,
    };
  }

  findUserByUsername(username: string): StoredUser | null {
    const row = this.db
      .prepare(
        "SELECT id, username, password_hash, role, disabled, created_at FROM users WHERE username = ? COLLATE NOCASE",
      )
      .get(username) as
      | {
          id: string;
          username: string;
          password_hash: string;
          role: SelfHostedRelayRole;
          disabled: number;
          created_at: string;
        }
      | undefined;
    return row ? this.mapUserRow(row) : null;
  }

  findUserById(id: string): StoredUser | null {
    const row = this.db
      .prepare(
        "SELECT id, username, password_hash, role, disabled, created_at FROM users WHERE id = ?",
      )
      .get(id) as
      | {
          id: string;
          username: string;
          password_hash: string;
          role: SelfHostedRelayRole;
          disabled: number;
          created_at: string;
        }
      | undefined;
    return row ? this.mapUserRow(row) : null;
  }

  listUsers(): ReadonlyArray<SelfHostedRelayUser> {
    const rows = this.db
      .prepare("SELECT id, username, role, disabled, created_at FROM users ORDER BY created_at ASC")
      .all() as Array<{
      id: string;
      username: string;
      role: SelfHostedRelayRole;
      disabled: number;
      created_at: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      username: row.username,
      role: row.role,
      disabled: row.disabled !== 0,
      createdAt: row.created_at,
    }));
  }

  countUsers(): number {
    const row = this.db.prepare("SELECT COUNT(*) as count FROM users").get() as { count: number };
    return row.count;
  }

  updateUserPassword(userId: string, passwordHash: string): boolean {
    const result = this.db
      .prepare("UPDATE users SET password_hash = ? WHERE id = ?")
      .run(passwordHash, userId);
    return Number(result.changes) > 0;
  }

  setUserDisabled(userId: string, disabled: boolean): boolean {
    const result = this.db
      .prepare("UPDATE users SET disabled = ? WHERE id = ?")
      .run(disabled ? 1 : 0, userId);
    return Number(result.changes) > 0;
  }

  updateUserRole(userId: string, role: SelfHostedRelayRole): boolean {
    const result = this.db.prepare("UPDATE users SET role = ? WHERE id = ?").run(role, userId);
    return Number(result.changes) > 0;
  }

  deleteUser(userId: string): boolean {
    const result = this.db.prepare("DELETE FROM users WHERE id = ?").run(userId);
    return Number(result.changes) > 0;
  }

  createSession(session: StoredSession): void {
    this.db
      .prepare(
        `INSERT INTO user_sessions (id, user_id, refresh_token_hash, device_label, expires_at, revoked_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        session.id,
        session.userId,
        session.refreshTokenHash,
        session.deviceLabel,
        session.expiresAt,
        session.revokedAt,
        session.createdAt,
      );
  }

  findSessionByTokenHash(tokenHash: string): StoredSession | null {
    const row = this.db
      .prepare(
        `SELECT id, user_id, refresh_token_hash, device_label, expires_at, revoked_at, created_at
         FROM user_sessions WHERE refresh_token_hash = ?`,
      )
      .get(tokenHash) as
      | {
          id: string;
          user_id: string;
          refresh_token_hash: string;
          device_label: string | null;
          expires_at: string;
          revoked_at: string | null;
          created_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      refreshTokenHash: row.refresh_token_hash,
      deviceLabel: row.device_label,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      createdAt: row.created_at,
    };
  }

  revokeSession(sessionId: string, revokedAt: string): void {
    this.db
      .prepare("UPDATE user_sessions SET revoked_at = ? WHERE id = ?")
      .run(revokedAt, sessionId);
  }

  revokeSessionsForUser(userId: string, revokedAt: string): void {
    this.db
      .prepare("UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL")
      .run(revokedAt, userId);
  }

  findSessionById(sessionId: string): StoredSession | null {
    const row = this.db
      .prepare(
        `SELECT id, user_id, refresh_token_hash, device_label, expires_at, revoked_at, created_at
         FROM user_sessions WHERE id = ?`,
      )
      .get(sessionId) as
      | {
          id: string;
          user_id: string;
          refresh_token_hash: string;
          device_label: string | null;
          expires_at: string;
          revoked_at: string | null;
          created_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      refreshTokenHash: row.refresh_token_hash,
      deviceLabel: row.device_label,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      createdAt: row.created_at,
    };
  }

  listActiveSessions(nowIso: string): ReadonlyArray<StoredSession> {
    const rows = this.db
      .prepare(
        `SELECT id, user_id, refresh_token_hash, device_label, expires_at, revoked_at, created_at
         FROM user_sessions
         WHERE revoked_at IS NULL AND expires_at > ?
         ORDER BY created_at DESC`,
      )
      .all(nowIso) as Array<{
      id: string;
      user_id: string;
      refresh_token_hash: string;
      device_label: string | null;
      expires_at: string;
      revoked_at: string | null;
      created_at: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      refreshTokenHash: row.refresh_token_hash,
      deviceLabel: row.device_label,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      createdAt: row.created_at,
    }));
  }

  listActiveSessionsForUser(userId: string, nowIso: string): ReadonlyArray<StoredSession> {
    const rows = this.db
      .prepare(
        `SELECT id, user_id, refresh_token_hash, device_label, expires_at, revoked_at, created_at
         FROM user_sessions
         WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
         ORDER BY created_at DESC`,
      )
      .all(userId, nowIso) as Array<{
      id: string;
      user_id: string;
      refresh_token_hash: string;
      device_label: string | null;
      expires_at: string;
      revoked_at: string | null;
      created_at: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      refreshTokenHash: row.refresh_token_hash,
      deviceLabel: row.device_label,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      createdAt: row.created_at,
    }));
  }

  createLinkChallenge(challenge: StoredLinkChallenge): void {
    this.db
      .prepare(
        `INSERT INTO link_challenges
         (challenge, user_id, notifications_enabled, live_activities_enabled, managed_tunnels_enabled, expires_at, used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        challenge.challenge,
        challenge.userId,
        challenge.notificationsEnabled ? 1 : 0,
        challenge.liveActivitiesEnabled ? 1 : 0,
        challenge.managedTunnelsEnabled ? 1 : 0,
        challenge.expiresAt,
        challenge.usedAt,
      );
  }

  consumeLinkChallenge(
    challenge: string,
    userId: string,
    nowIso: string,
  ): StoredLinkChallenge | null {
    const row = this.db
      .prepare(
        `SELECT challenge, user_id, notifications_enabled, live_activities_enabled, managed_tunnels_enabled, expires_at, used_at
         FROM link_challenges WHERE challenge = ? AND user_id = ?`,
      )
      .get(challenge, userId) as
      | {
          challenge: string;
          user_id: string;
          notifications_enabled: number;
          live_activities_enabled: number;
          managed_tunnels_enabled: number;
          expires_at: string;
          used_at: string | null;
        }
      | undefined;
    if (!row || row.used_at !== null || row.expires_at <= nowIso) {
      return null;
    }
    const updated = this.db
      .prepare("UPDATE link_challenges SET used_at = ? WHERE challenge = ? AND used_at IS NULL")
      .run(nowIso, challenge);
    if (Number(updated.changes) === 0) {
      return null;
    }
    return {
      challenge: row.challenge,
      userId: row.user_id,
      notificationsEnabled: row.notifications_enabled !== 0,
      liveActivitiesEnabled: row.live_activities_enabled !== 0,
      managedTunnelsEnabled: row.managed_tunnels_enabled !== 0,
      expiresAt: row.expires_at,
      usedAt: nowIso,
    };
  }

  upsertEnvironment(env: StoredEnvironment): void {
    this.db
      .prepare(
        `INSERT INTO environments (
           environment_id, user_id, label, environment_public_key, provider_kind,
           http_base_url, ws_base_url, relay_issuer, tunnel_token_hash, environment_credential_hash,
           notifications_enabled, live_activities_enabled, hold_webhooks_while_offline, linked_at, last_seen_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(environment_id) DO UPDATE SET
           user_id = excluded.user_id,
           label = excluded.label,
           environment_public_key = excluded.environment_public_key,
           provider_kind = excluded.provider_kind,
           http_base_url = excluded.http_base_url,
           ws_base_url = excluded.ws_base_url,
           relay_issuer = excluded.relay_issuer,
           tunnel_token_hash = excluded.tunnel_token_hash,
           environment_credential_hash = excluded.environment_credential_hash,
           notifications_enabled = excluded.notifications_enabled,
           live_activities_enabled = excluded.live_activities_enabled,
           hold_webhooks_while_offline = excluded.hold_webhooks_while_offline,
           linked_at = excluded.linked_at`,
      )
      .run(
        env.environmentId,
        env.userId,
        env.label,
        env.environmentPublicKey,
        env.providerKind,
        env.httpBaseUrl,
        env.wsBaseUrl,
        env.relayIssuer,
        env.tunnelTokenHash,
        env.environmentCredentialHash,
        env.notificationsEnabled ? 1 : 0,
        env.liveActivitiesEnabled ? 1 : 0,
        env.holdWebhooksWhileOffline ? 1 : 0,
        env.linkedAt,
        env.lastSeenAt,
      );
  }

  findEnvironmentById(environmentId: string): StoredEnvironment | null {
    const row = this.db
      .prepare("SELECT * FROM environments WHERE environment_id = ?")
      .get(environmentId) as Record<string, unknown> | undefined;
    return row ? this.mapEnvironmentRow(row) : null;
  }

  listEnvironmentsForUser(userId: string): ReadonlyArray<StoredEnvironment> {
    const rows = this.db
      .prepare("SELECT * FROM environments WHERE user_id = ? ORDER BY linked_at DESC")
      .all(userId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapEnvironmentRow(row));
  }

  listAllEnvironments(): ReadonlyArray<StoredEnvironment> {
    const rows = this.db
      .prepare("SELECT * FROM environments ORDER BY linked_at DESC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapEnvironmentRow(row));
  }

  updateEnvironmentLastSeen(environmentId: string, lastSeenAt: string): void {
    this.db
      .prepare("UPDATE environments SET last_seen_at = ? WHERE environment_id = ?")
      .run(lastSeenAt, environmentId);
  }

  updateEnvironmentPreferences(
    environmentId: string,
    patch: {
      readonly holdWebhooksWhileOffline?: boolean;
      readonly liveActivitiesEnabled?: boolean;
    },
  ): void {
    if (patch.holdWebhooksWhileOffline !== undefined) {
      this.db
        .prepare("UPDATE environments SET hold_webhooks_while_offline = ? WHERE environment_id = ?")
        .run(patch.holdWebhooksWhileOffline ? 1 : 0, environmentId);
    }
    if (patch.liveActivitiesEnabled !== undefined) {
      this.db
        .prepare("UPDATE environments SET live_activities_enabled = ? WHERE environment_id = ?")
        .run(patch.liveActivitiesEnabled ? 1 : 0, environmentId);
    }
  }

  deleteEnvironment(environmentId: string, userId: string): boolean {
    this.deleteAgentActivityRowsByEnvironment(environmentId);
    const result = this.db
      .prepare("DELETE FROM environments WHERE environment_id = ? AND user_id = ?")
      .run(environmentId, userId);
    return Number(result.changes) > 0;
  }

  deleteEnvironmentById(environmentId: string): boolean {
    this.deleteAgentActivityRowsByEnvironment(environmentId);
    const result = this.db
      .prepare("DELETE FROM environments WHERE environment_id = ?")
      .run(environmentId);
    return Number(result.changes) > 0;
  }

  upsertMobileDevice(input: {
    readonly userId: string;
    readonly deviceId: string;
    readonly label: string;
    readonly platform: RelayAgentAwarenessPlatform;
    readonly iosMajorVersion: number | null;
    readonly androidApiLevel: number | null;
    readonly appVersion: string | null;
    readonly bundleId: string | null;
    readonly apsEnvironment: RelayApnsEnvironment | null;
    readonly pushToken: string | null;
    readonly pushToStartToken: string | null;
    readonly preferences: RelayAgentAwarenessPreferences;
    readonly nowIso: string;
  }): StoredMobileDevice {
    const existing = this.getMobileDevice(input.userId, input.deviceId);
    const createdAt = existing?.createdAt ?? input.nowIso;
    const effectivePushToken = input.pushToken ?? existing?.pushToken ?? null;
    const effectivePushToStartToken = input.pushToStartToken ?? existing?.pushToStartToken ?? null;
    this.db
      .prepare(
        `INSERT INTO mobile_devices (
          user_id, device_id, label, platform, ios_major_version, android_api_level,
          app_version, bundle_id, aps_environment, push_token, push_to_start_token,
          preferences_json, last_aggregate_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, device_id) DO UPDATE SET
          label = excluded.label,
          platform = excluded.platform,
          ios_major_version = excluded.ios_major_version,
          android_api_level = excluded.android_api_level,
          app_version = excluded.app_version,
          bundle_id = excluded.bundle_id,
          aps_environment = excluded.aps_environment,
          push_token = excluded.push_token,
          push_to_start_token = excluded.push_to_start_token,
          preferences_json = excluded.preferences_json,
          updated_at = excluded.updated_at`,
      )
      .run(
        input.userId,
        input.deviceId,
        input.label,
        input.platform,
        input.iosMajorVersion,
        input.androidApiLevel,
        input.appVersion,
        input.bundleId,
        input.apsEnvironment,
        effectivePushToken,
        effectivePushToStartToken,
        JSON.stringify(input.preferences),
        existing?.lastAggregateJson ?? null,
        createdAt,
        input.nowIso,
      );
    return {
      userId: input.userId,
      deviceId: input.deviceId,
      label: input.label,
      platform: input.platform,
      iosMajorVersion: input.iosMajorVersion,
      androidApiLevel: input.androidApiLevel,
      appVersion: input.appVersion,
      bundleId: input.bundleId,
      apsEnvironment: input.apsEnvironment,
      pushToken: effectivePushToken,
      pushToStartToken: effectivePushToStartToken,
      preferences: input.preferences,
      lastAggregateJson: existing?.lastAggregateJson ?? null,
      createdAt,
      updatedAt: input.nowIso,
    };
  }

  getMobileDevice(userId: string, deviceId: string): StoredMobileDevice | null {
    const row = this.db
      .prepare("SELECT * FROM mobile_devices WHERE user_id = ? AND device_id = ?")
      .get(userId, deviceId) as Record<string, unknown> | undefined;
    return row ? this.mapMobileDeviceRow(row) : null;
  }

  listMobileDevicesByUser(userId: string): ReadonlyArray<StoredMobileDevice> {
    const rows = this.db
      .prepare("SELECT * FROM mobile_devices WHERE user_id = ? ORDER BY updated_at DESC")
      .all(userId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapMobileDeviceRow(row));
  }

  deleteMobileDevice(userId: string, deviceId: string): boolean {
    const result = this.db
      .prepare("DELETE FROM mobile_devices WHERE user_id = ? AND device_id = ?")
      .run(userId, deviceId);
    return Number(result.changes) > 0;
  }

  updateMobileDeviceLastAggregate(
    userId: string,
    deviceId: string,
    aggregateJson: string | null,
  ): void {
    this.db
      .prepare(
        "UPDATE mobile_devices SET last_aggregate_json = ? WHERE user_id = ? AND device_id = ?",
      )
      .run(aggregateJson, userId, deviceId);
  }

  clearMobileDevicePushToken(userId: string, deviceId: string): void {
    this.db
      .prepare("UPDATE mobile_devices SET push_token = NULL WHERE user_id = ? AND device_id = ?")
      .run(userId, deviceId);
  }

  upsertAgentActivityRow(row: StoredAgentActivityRow): void {
    this.db
      .prepare(
        `INSERT INTO agent_activity_rows (environment_id, thread_id, user_id, state_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(environment_id, thread_id) DO UPDATE SET
           user_id = excluded.user_id,
           state_json = excluded.state_json,
           updated_at = excluded.updated_at`,
      )
      .run(row.environmentId, row.threadId, row.userId, row.stateJson, row.updatedAt);
  }

  deleteAgentActivityRow(environmentId: string, threadId: string): void {
    this.db
      .prepare("DELETE FROM agent_activity_rows WHERE environment_id = ? AND thread_id = ?")
      .run(environmentId, threadId);
  }

  deleteAgentActivityRowsByEnvironment(environmentId: string): void {
    this.db.prepare("DELETE FROM agent_activity_rows WHERE environment_id = ?").run(environmentId);
  }

  listAgentActivityRowsByUser(userId: string): ReadonlyArray<StoredAgentActivityRow> {
    const rows = this.db
      .prepare(
        "SELECT environment_id, thread_id, user_id, state_json, updated_at FROM agent_activity_rows WHERE user_id = ? ORDER BY updated_at DESC",
      )
      .all(userId) as Array<{
      environment_id: string;
      thread_id: string;
      user_id: string;
      state_json: string;
      updated_at: string;
    }>;
    return rows.map((row) => ({
      environmentId: row.environment_id,
      threadId: row.thread_id,
      userId: row.user_id,
      stateJson: row.state_json,
      updatedAt: row.updated_at,
    }));
  }

  /**
   * Reuses this key's identical live request. Otherwise cancels the key's other active requests
   * and inserts `row`, unless the address already has `maxPendingPerAddress` other pending ones.
   */
  createHostRequest(input: {
    readonly row: StoredHostRequest;
    readonly now: string;
    readonly maxPendingPerAddress: number;
  }): HostRequestCreateResult {
    const { row, now } = input;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      // Frees the active-key unique index from rows that expired without being touched.
      this.db
        .prepare(
          `UPDATE host_requests SET status = 'expired'
           WHERE environment_id = ? AND host_key_thumbprint = ?
             AND status IN ('pending', 'approved') AND expires_at <= ?`,
        )
        .run(row.environmentId, row.hostKeyThumbprint, now);
      const current = this.db
        .prepare(
          `SELECT * FROM host_requests
           WHERE environment_id = ? AND host_key_thumbprint = ? AND status IN ('pending', 'approved')
           LIMIT 1`,
        )
        .get(row.environmentId, row.hostKeyThumbprint) as Record<string, unknown> | undefined;
      if (
        current !== undefined &&
        current.address_digest === row.addressDigest &&
        (Number(current.managed_tunnels_enabled) !== 0) === row.managedTunnelsEnabled
      ) {
        this.db
          .prepare("UPDATE host_requests SET last_seen_at = ? WHERE request_id = ?")
          .run(now, String(current.request_id));
        this.db.exec("COMMIT");
        return { _tag: "reused", row: this.mapHostRequestRow({ ...current, last_seen_at: now }) };
      }
      const pending = this.db
        .prepare(
          `SELECT count(*) AS count FROM host_requests
           WHERE address_digest = ? AND status = 'pending' AND expires_at > ?
             AND NOT (environment_id = ? AND host_key_thumbprint = ?)`,
        )
        .get(row.addressDigest, now, row.environmentId, row.hostKeyThumbprint) as {
        count: number;
      };
      if (Number(pending.count) >= input.maxPendingPerAddress) {
        this.db.exec("COMMIT");
        return { _tag: "rate_limited" };
      }
      this.db
        .prepare(
          `UPDATE host_requests SET status = 'cancelled', decided_at = ?
           WHERE environment_id = ? AND host_key_thumbprint = ? AND status IN ('pending', 'approved')`,
        )
        .run(now, row.environmentId, row.hostKeyThumbprint);
      this.db
        .prepare(
          `INSERT INTO host_requests (
             request_id, environment_id, environment_public_key, host_key_thumbprint, address_digest,
             managed_tunnels_enabled, reported_json, status, approver_user_id, link_challenge,
             link_challenge_expires_at, created_at, last_seen_at, expires_at, decided_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          row.requestId,
          row.environmentId,
          row.environmentPublicKey,
          row.hostKeyThumbprint,
          row.addressDigest,
          row.managedTunnelsEnabled ? 1 : 0,
          row.reportedJson,
          row.status,
          row.approverUserId,
          row.linkChallenge,
          row.linkChallengeExpiresAt,
          row.createdAt,
          row.lastSeenAt,
          row.expiresAt,
          row.decidedAt,
        );
      this.db.exec("COMMIT");
      return { _tag: "created", row };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  getHostRequest(requestId: string): StoredHostRequest | null {
    const row = this.db
      .prepare("SELECT * FROM host_requests WHERE request_id = ?")
      .get(requestId) as Record<string, unknown> | undefined;
    return row ? this.mapHostRequestRow(row) : null;
  }

  /** Live pending and approved requests for this address, newest first. */
  listActiveHostRequests(addressDigest: string, now: string): ReadonlyArray<StoredHostRequest> {
    const rows = this.db
      .prepare(
        `SELECT * FROM host_requests
         WHERE address_digest = ? AND status IN ('pending', 'approved') AND expires_at > ?
         ORDER BY created_at DESC LIMIT 100`,
      )
      .all(addressDigest, now) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapHostRequestRow(row));
  }

  /**
   * Moves an unexpired row whose status is in `from` (and matches `match`) to `to`.
   * Returns the updated row, or `null` when nothing moved.
   */
  transitionHostRequest(input: {
    readonly requestId: string;
    readonly from: ReadonlyArray<StoredHostRequestStatus>;
    readonly to: StoredHostRequestStatus;
    readonly now: string;
    readonly match?: {
      readonly approverUserId?: string;
      readonly hostKeyThumbprint?: string;
    };
    readonly set?: {
      readonly approverUserId?: string;
      readonly decidedAt?: string;
      readonly expiresAt?: string;
    };
  }): StoredHostRequest | null {
    const assignments = ["status = ?"];
    const values: Array<string> = [input.to];
    if (input.set?.approverUserId !== undefined) {
      assignments.push("approver_user_id = ?");
      values.push(input.set.approverUserId);
    }
    if (input.set?.decidedAt !== undefined) {
      assignments.push("decided_at = ?");
      values.push(input.set.decidedAt);
    }
    if (input.set?.expiresAt !== undefined) {
      assignments.push("expires_at = ?");
      values.push(input.set.expiresAt);
    }
    if (input.to !== "approved") {
      assignments.push("link_challenge = NULL", "link_challenge_expires_at = NULL");
    }
    const conditions = [
      "request_id = ?",
      `status IN (${input.from.map(() => "?").join(", ")})`,
      "expires_at > ?",
    ];
    const conditionValues: Array<string> = [input.requestId, ...input.from, input.now];
    if (input.match?.approverUserId !== undefined) {
      conditions.push("approver_user_id = ?");
      conditionValues.push(input.match.approverUserId);
    }
    if (input.match?.hostKeyThumbprint !== undefined) {
      conditions.push("host_key_thumbprint = ?");
      conditionValues.push(input.match.hostKeyThumbprint);
    }
    const result = this.db
      .prepare(
        `UPDATE host_requests SET ${assignments.join(", ")} WHERE ${conditions.join(" AND ")}`,
      )
      .run(...values, ...conditionValues);
    return Number(result.changes) === 0 ? null : this.getHostRequest(input.requestId);
  }

  touchHostRequest(requestId: string, lastSeenAt: string): void {
    this.db
      .prepare("UPDATE host_requests SET last_seen_at = ? WHERE request_id = ?")
      .run(lastSeenAt, requestId);
  }

  setHostRequestLinkChallenge(requestId: string, challenge: string, expiresAt: string): void {
    this.db
      .prepare(
        `UPDATE host_requests SET link_challenge = ?, link_challenge_expires_at = ?
         WHERE request_id = ? AND status = 'approved'`,
      )
      .run(challenge, expiresAt, requestId);
  }

  /** Records a host proof once. `false` when this key was already spent. */
  consumeHostRequestProof(proofKey: string, expiresAt: string, now: string): boolean {
    this.db.prepare("DELETE FROM host_request_proofs WHERE expires_at <= ?").run(now);
    const result = this.db
      .prepare(
        "INSERT INTO host_request_proofs (proof_key, expires_at) VALUES (?, ?) ON CONFLICT DO NOTHING",
      )
      .run(proofKey, expiresAt);
    return Number(result.changes) > 0;
  }

  /** Deletes host requests that expired before `cutoff`, and link challenges past their expiry. */
  pruneHostRequests(cutoff: string, now: string): void {
    this.db.prepare("DELETE FROM host_requests WHERE expires_at < ?").run(cutoff);
    this.db.prepare("DELETE FROM link_challenges WHERE expires_at <= ?").run(now);
  }

  private mapHostRequestRow(row: Record<string, unknown>): StoredHostRequest {
    const optional = (value: unknown) =>
      value === null || value === undefined ? null : String(value);
    return {
      requestId: String(row.request_id),
      environmentId: String(row.environment_id),
      environmentPublicKey: String(row.environment_public_key),
      hostKeyThumbprint: String(row.host_key_thumbprint),
      addressDigest: String(row.address_digest),
      managedTunnelsEnabled: Number(row.managed_tunnels_enabled) !== 0,
      reportedJson: String(row.reported_json),
      status: String(row.status) as StoredHostRequestStatus,
      approverUserId: optional(row.approver_user_id),
      linkChallenge: optional(row.link_challenge),
      linkChallengeExpiresAt: optional(row.link_challenge_expires_at),
      createdAt: String(row.created_at),
      lastSeenAt: String(row.last_seen_at),
      expiresAt: String(row.expires_at),
      decidedAt: optional(row.decided_at),
    };
  }

  private mapMobileDeviceRow(row: Record<string, unknown>): StoredMobileDevice {
    const defaultPrefs: RelayAgentAwarenessPreferences = {
      liveActivitiesEnabled: true,
      notificationsEnabled: true,
      notifyOnApproval: true,
      notifyOnInput: true,
      notifyOnCompletion: true,
      notifyOnFailure: true,
    };
    let preferences = defaultPrefs;
    if (typeof row.preferences_json === "string") {
      try {
        preferences = {
          ...defaultPrefs,
          ...(JSON.parse(row.preferences_json) as Partial<RelayAgentAwarenessPreferences>),
        };
      } catch {
        preferences = defaultPrefs;
      }
    }
    return {
      userId: String(row.user_id),
      deviceId: String(row.device_id),
      label: String(row.label),
      platform: row.platform === "ios" ? "ios" : "android",
      iosMajorVersion:
        row.ios_major_version === null || row.ios_major_version === undefined
          ? null
          : Number(row.ios_major_version),
      androidApiLevel:
        row.android_api_level === null || row.android_api_level === undefined
          ? null
          : Number(row.android_api_level),
      appVersion:
        row.app_version === null || row.app_version === undefined ? null : String(row.app_version),
      bundleId:
        row.bundle_id === null || row.bundle_id === undefined ? null : String(row.bundle_id),
      apsEnvironment:
        row.aps_environment === "sandbox" || row.aps_environment === "production"
          ? row.aps_environment
          : null,
      pushToken:
        row.push_token === null || row.push_token === undefined ? null : String(row.push_token),
      pushToStartToken:
        row.push_to_start_token === null || row.push_to_start_token === undefined
          ? null
          : String(row.push_to_start_token),
      preferences,
      lastAggregateJson:
        row.last_aggregate_json === null || row.last_aggregate_json === undefined
          ? null
          : String(row.last_aggregate_json),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private mapUserRow(row: {
    id: string;
    username: string;
    password_hash: string;
    role: SelfHostedRelayRole;
    disabled: number;
    created_at: string;
  }): StoredUser {
    return {
      id: row.id,
      username: row.username,
      passwordHash: row.password_hash,
      role: row.role,
      disabled: row.disabled !== 0,
      createdAt: row.created_at,
    };
  }

  private mapEnvironmentRow(row: Record<string, unknown>): StoredEnvironment {
    return {
      environmentId: String(row.environment_id),
      userId: String(row.user_id),
      label: String(row.label),
      environmentPublicKey: String(row.environment_public_key),
      providerKind: row.provider_kind === "manual" ? "manual" : "t3_relay",
      httpBaseUrl: String(row.http_base_url),
      wsBaseUrl: String(row.ws_base_url),
      relayIssuer: String(row.relay_issuer),
      tunnelTokenHash: String(row.tunnel_token_hash),
      environmentCredentialHash: String(row.environment_credential_hash),
      notificationsEnabled: Number(row.notifications_enabled) !== 0,
      liveActivitiesEnabled: Number(row.live_activities_enabled) !== 0,
      holdWebhooksWhileOffline: Number(row.hold_webhooks_while_offline) !== 0,
      linkedAt: String(row.linked_at),
      lastSeenAt:
        row.last_seen_at === null || row.last_seen_at === undefined
          ? null
          : String(row.last_seen_at),
    };
  }
}
