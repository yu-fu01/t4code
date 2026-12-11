// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off globalConsole:off extendsNativeError:off globalFetch:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import type { SelfHostedRelayRole, SelfHostedRelayUser } from "@t3tools/contracts/relay";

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
    const result = this.db
      .prepare("DELETE FROM environments WHERE environment_id = ? AND user_id = ?")
      .run(environmentId, userId);
    return Number(result.changes) > 0;
  }

  deleteEnvironmentById(environmentId: string): boolean {
    const result = this.db
      .prepare("DELETE FROM environments WHERE environment_id = ?")
      .run(environmentId);
    return Number(result.changes) > 0;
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
