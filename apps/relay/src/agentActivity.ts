// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers, effecttsgo/global-fetch -- Self-hosted relay/auth module runs directly on standard Node/Web APIs outside Effect runtime.
import * as NodeCrypto from "node:crypto";
import type {
  RelayAgentActivityAggregateRow,
  RelayAgentActivityAggregateState,
  RelayAgentActivityState,
  RelayAgentAwarenessPreferences,
  RelayDeliveryResult,
} from "@t3tools/contracts/relay";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import type { RelayDatabase, StoredMobileDevice } from "./db.ts";
import type { FcmSender } from "./fcm.ts";
import type { MobilePushAlertPayload, MobilePushHub } from "./mobilePushHub.ts";

const RUNNING_ROW_TTL_MS = 2 * 60 * 60 * 1_000;
const WAITING_ROW_TTL_MS = 24 * 60 * 60 * 1_000;
const TERMINAL_DISPLAY_TTL_MS = 15 * 60 * 1_000;
const TERMINAL_NOTIFICATION_FRESHNESS_MS = 2 * 60 * 1_000;
const MAX_SUMMARY_TEXT_LENGTH = 120;
const MAX_STATUS_TEXT_LENGTH = 40;
const MAX_DEEP_LINK_LENGTH = 512;
const MAX_ACTIVITY_ROWS = 5;

function isTerminalPhase(phase: RelayAgentActivityState["phase"]): boolean {
  return phase === "completed" || phase === "failed";
}

function isAttentionPhase(phase: string): boolean {
  return phase === "waiting_for_approval" || phase === "waiting_for_input";
}

function activityPhasePriority(phase: RelayAgentActivityState["phase"]): number {
  if (phase === "waiting_for_approval" || phase === "waiting_for_input") return 0;
  if (phase === "failed") return 1;
  if (phase === "starting" || phase === "running") return 2;
  return 3;
}

function statusForPhase(phase: RelayAgentActivityState["phase"]): string {
  switch (phase) {
    case "waiting_for_approval":
      return "Approval";
    case "waiting_for_input":
      return "Input";
    case "completed":
      return "Done";
    case "failed":
      return "Failed";
    case "starting":
      return "Connecting";
    case "running":
      return "Working";
    case "stale":
      return "Waiting";
  }
}

function truncateText(value: string, maxLength: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return (
    trimmed
      .slice(0, maxLength - 3)
      .replace(/[\uD800-\uDBFF]$/, "")
      .trimEnd() + "..."
  );
}

function sanitizeDeepLink(value: string): string {
  const trimmed = value.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return "/";
  return truncateText(trimmed, MAX_DEEP_LINK_LENGTH);
}

function agentActivityExpiresAt(
  state: Pick<RelayAgentActivityState, "phase" | "updatedAt">,
): number {
  const updatedAtMs = Date.parse(state.updatedAt);
  if (Number.isNaN(updatedAtMs)) return Number.NaN;
  const ttlMs =
    state.phase === "running" || state.phase === "starting"
      ? RUNNING_ROW_TTL_MS
      : WAITING_ROW_TTL_MS;
  return updatedAtMs + ttlMs;
}

function isExpiredState(state: RelayAgentActivityState, nowMs: number): boolean {
  const expiresAt = agentActivityExpiresAt(state);
  return !Number.isFinite(expiresAt) || nowMs > expiresAt;
}

function isRecentTerminalState(state: RelayAgentActivityState, nowMs: number): boolean {
  if (!isTerminalPhase(state.phase)) return false;
  const updatedAtMs = Date.parse(state.updatedAt);
  return Number.isFinite(updatedAtMs) && nowMs - updatedAtMs <= TERMINAL_DISPLAY_TTL_MS;
}

function isFreshTerminalNotification(updatedAt: string, nowMs: number): boolean {
  const updatedAtMs = Date.parse(updatedAt);
  return Number.isFinite(updatedAtMs) && nowMs - updatedAtMs <= TERMINAL_NOTIFICATION_FRESHNESS_MS;
}

function sanitizeRow(row: RelayAgentActivityAggregateRow): RelayAgentActivityAggregateRow {
  return {
    ...row,
    projectTitle: truncateText(row.projectTitle, MAX_SUMMARY_TEXT_LENGTH),
    threadTitle: truncateText(row.threadTitle, MAX_SUMMARY_TEXT_LENGTH),
    modelTitle: truncateText(row.modelTitle, MAX_SUMMARY_TEXT_LENGTH),
    status: truncateText(row.status, MAX_STATUS_TEXT_LENGTH),
    deepLink: sanitizeDeepLink(row.deepLink),
  };
}

function sanitizeAggregate(
  aggregate: RelayAgentActivityAggregateState,
): RelayAgentActivityAggregateState {
  return {
    ...aggregate,
    title: truncateText(aggregate.title, MAX_SUMMARY_TEXT_LENGTH),
    subtitle: truncateText(aggregate.subtitle, MAX_SUMMARY_TEXT_LENGTH),
    activities: aggregate.activities.slice(0, MAX_ACTIVITY_ROWS).map(sanitizeRow),
  };
}

function toAggregateRow(state: RelayAgentActivityState): RelayAgentActivityAggregateRow {
  return {
    environmentId: state.environmentId,
    threadId: state.threadId,
    projectTitle: state.projectTitle,
    threadTitle: state.threadTitle,
    modelTitle: state.modelTitle,
    phase: state.phase,
    status: statusForPhase(state.phase),
    updatedAt: state.updatedAt,
    deepLink: state.deepLink,
  };
}

export function buildAgentActivityAggregate(input: {
  readonly states: ReadonlyArray<RelayAgentActivityState>;
  readonly terminalState: RelayAgentActivityState | null;
  readonly nowMs: number;
}): RelayAgentActivityAggregateState | null {
  const activeStates = input.states.filter(
    (state) => !isTerminalPhase(state.phase) && !isExpiredState(state, input.nowMs),
  );
  if (activeStates.length === 0) {
    if (input.terminalState !== null) {
      return sanitizeAggregate({
        title: "T4 Code",
        subtitle:
          input.terminalState.phase === "failed" ? "Agent work failed" : "Agent work completed",
        activeCount: 0,
        updatedAt: input.terminalState.updatedAt,
        activities: [toAggregateRow(input.terminalState)],
      });
    }
    const recentTerminal = input.states
      .filter((state) => isRecentTerminalState(state, input.nowMs))
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const newest = recentTerminal[0];
    if (!newest) return null;
    return sanitizeAggregate({
      title: "T4 Code",
      subtitle: newest.phase === "failed" ? "Agent work failed" : "Agent work completed",
      activeCount: 0,
      updatedAt: newest.updatedAt,
      activities: recentTerminal.slice(0, MAX_ACTIVITY_ROWS).map(toAggregateRow),
    });
  }

  const recentTerminal = input.states
    .filter((state) => isRecentTerminalState(state, input.nowMs))
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const displayed = [
    ...activeStates
      .toSorted((a, b) => activityPhasePriority(a.phase) - activityPhasePriority(b.phase))
      .slice(0, MAX_ACTIVITY_ROWS),
    ...recentTerminal,
  ].slice(0, MAX_ACTIVITY_ROWS);
  const updatedAt = [...activeStates, ...recentTerminal].reduce((latest, state) =>
    state.updatedAt.localeCompare(latest.updatedAt) > 0 ? state : latest,
  ).updatedAt;

  return sanitizeAggregate({
    title: "T4 Code",
    subtitle: "Agent work in progress",
    activeCount: activeStates.length,
    updatedAt,
    activities: displayed.map(toAggregateRow),
  });
}

function alertAllowedForPhase(preferences: RelayAgentAwarenessPreferences, phase: string): boolean {
  switch (phase) {
    case "waiting_for_approval":
      return preferences.notifyOnApproval;
    case "waiting_for_input":
      return preferences.notifyOnInput;
    case "completed":
      return preferences.notifyOnCompletion;
    case "failed":
      return preferences.notifyOnFailure;
    default:
      return false;
  }
}

function rowKey(row: Pick<RelayAgentActivityAggregateRow, "environmentId" | "threadId">): string {
  return JSON.stringify([row.environmentId, row.threadId]);
}

function computeTransitionAlert(input: {
  readonly previousAggregate: RelayAgentActivityAggregateState | null;
  readonly nextAggregate: RelayAgentActivityAggregateState | null;
  readonly publishedState: RelayAgentActivityState | null;
  readonly preferences: RelayAgentAwarenessPreferences;
  readonly nowMs: number;
  readonly replay: boolean;
}): MobilePushAlertPayload | null {
  if (input.replay || !input.preferences.notificationsEnabled) {
    return null;
  }

  if (input.previousAggregate !== null && input.nextAggregate !== null) {
    const previousPhases = new Map(
      input.previousAggregate.activities.map((row) => [rowKey(row), row.phase]),
    );
    const attention = input.nextAggregate.activities.filter(
      (row) =>
        isAttentionPhase(row.phase) &&
        !isAttentionPhase(previousPhases.get(rowKey(row)) ?? "") &&
        alertAllowedForPhase(input.preferences, row.phase),
    );
    const terminal =
      attention.length > 0
        ? []
        : input.nextAggregate.activities.filter((row) => {
            if (!isTerminalPhase(row.phase)) return false;
            const prev = previousPhases.get(rowKey(row));
            return (
              prev !== "completed" &&
              prev !== "failed" &&
              alertAllowedForPhase(input.preferences, row.phase) &&
              isFreshTerminalNotification(row.updatedAt, input.nowMs)
            );
          });
    const rows = attention.length > 0 ? attention : terminal;
    const first = rows[0];
    if (first) {
      if (rows.length === 1) {
        return {
          id: JSON.stringify([first.environmentId, first.threadId, first.phase, first.updatedAt]),
          group: JSON.stringify([first.environmentId, first.threadId]),
          title: first.threadTitle,
          body: `${first.status}: ${first.projectTitle}`,
          path: first.deepLink,
        };
      }
      return {
        id: JSON.stringify(
          rows
            .map((row) => [row.environmentId, row.threadId, row.phase, row.updatedAt])
            .toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
        ),
        title: `${rows.length} agents ${isAttentionPhase(first.phase) ? "need attention" : "finished"}`,
        body: rows.map((row) => row.threadTitle).join(", "),
        path: "/",
      };
    }
  }

  const state = input.publishedState;
  if (
    state &&
    alertAllowedForPhase(input.preferences, state.phase) &&
    (!isTerminalPhase(state.phase) || isFreshTerminalNotification(state.updatedAt, input.nowMs))
  ) {
    const row = sanitizeRow(toAggregateRow(state));
    return {
      id: JSON.stringify([row.environmentId, row.threadId, row.phase, row.updatedAt]),
      group: JSON.stringify([row.environmentId, row.threadId]),
      title: row.threadTitle,
      body: `${row.status}: ${row.projectTitle}`,
      path: row.deepLink,
    };
  }

  return null;
}

function hashUserDevice(userId: string, deviceId: string): string {
  return NodeCrypto.createHash("sha256").update(`${userId}:${deviceId}`).digest("hex");
}

function fitFcmData(input: Readonly<Record<string, string>>): Record<string, string> {
  const data: Record<string, string> = { ...input };
  const textKeys = Object.keys(data).filter(
    (key) => key.endsWith("_body") || key.endsWith("_title") || key.startsWith("activity_line_"),
  );
  while (Buffer.byteLength(JSON.stringify(data), "utf8") > 3800) {
    const key = textKeys.toSorted(
      (a, b) => Buffer.byteLength(data[b]!, "utf8") - Buffer.byteLength(data[a]!, "utf8"),
    )[0];
    if (!key) break;
    if (data[key]!.length <= 8) {
      textKeys.splice(textKeys.indexOf(key), 1);
      continue;
    }
    const parts = key.startsWith("activity_line_") ? data[key]!.split("\t") : [data[key]!];
    const part = parts.length === 3 ? (parts[1]!.length > parts[2]!.length ? 1 : 2) : 0;
    const chars = Array.from(parts[part]!);
    if (chars.length <= 5) {
      textKeys.splice(textKeys.indexOf(key), 1);
      continue;
    }
    parts[part] = `${chars
      .slice(0, Math.floor(chars.length * 0.8))
      .join("")
      .trimEnd()}…`;
    data[key] = parts.join("\t");
  }
  return data;
}

export function buildAndroidActivityData(input: {
  readonly userId: string;
  readonly deviceId: string;
  readonly appVersion: string | null;
  readonly aggregate: RelayAgentActivityAggregateState | null;
  readonly alert: MobilePushAlertPayload | null;
  readonly nowMs: number;
}): Record<string, string> {
  const readsHash =
    input.appVersion !== null &&
    parseSemver(input.appVersion) !== null &&
    compareSemverVersions(input.appVersion, "2.4.0") >= 0;

  const rows = [...(input.aggregate?.activities ?? [])].toSorted(
    (a, b) => activityPhasePriority(a.phase) - activityPhasePriority(b.phase),
  );
  const activeCount = input.aggregate?.activeCount ?? 0;
  const attentionCount = rows.filter((row) => activityPhasePriority(row.phase) === 0).length;
  const failed = rows.some((row) => row.phase === "failed");
  const clean = (value: string) => value.replace(/\s+/gu, " ").trim();
  const lines = rows.map((row) =>
    [row.status, clean(row.threadTitle), clean(row.projectTitle)].join("\t"),
  );
  const hero = rows[0];
  const title =
    activeCount > 0
      ? `${activeCount} active agent${activeCount === 1 ? "" : "s"}${attentionCount ? ` · ${attentionCount} need${attentionCount === 1 ? "s" : ""} attention` : ""}`
      : failed
        ? "Agent work failed"
        : "Agent work completed";
  const expiresAt = Math.max(
    0,
    ...rows.map((row) =>
      isTerminalPhase(row.phase)
        ? Date.parse(row.updatedAt) + TERMINAL_DISPLAY_TTL_MS
        : agentActivityExpiresAt(row),
    ),
  );

  return fitFcmData({
    t3_kind: "agent_activity",
    device_id: input.deviceId,
    user_hash: hashUserDevice(input.userId, input.deviceId),
    ...(readsHash ? {} : { user_id: input.userId }),
    updated_at: String(input.nowMs),
    active: String(activeCount > 0),
    activity_chip: activeCount > 0 ? (attentionCount > 0 ? "Review" : "Active") : "",
    activity_title: title,
    activity_phase: hero?.phase ?? "",
    activity_active_count: String(activeCount),
    activity_attention_count: String(attentionCount),
    activity_body: hero
      ? `${hero.status}: ${clean(hero.threadTitle)} · ${clean(hero.projectTitle)}`
      : "",
    ...Object.fromEntries(lines.map((line, index) => [`activity_line_${index}`, line])),
    activity_path: rows[0]?.deepLink ?? "/",
    activity_expires_at: String(expiresAt),
    ...(input.alert
      ? {
          alert_id: input.alert.id,
          ...(input.alert.group ? { alert_group: input.alert.group } : {}),
          alert_title: input.alert.title,
          alert_body: input.alert.body,
          alert_path: input.alert.path,
        }
      : {}),
  });
}

function parseJsonSafe<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function readUserAgentActivityAggregate(
  db: RelayDatabase,
  userId: string,
  nowMs = Date.now(),
  terminalState: RelayAgentActivityState | null = null,
): RelayAgentActivityAggregateState | null {
  const rows = db.listAgentActivityRowsByUser(userId);
  const states: Array<RelayAgentActivityState> = [];
  for (const row of rows) {
    const parsed = parseJsonSafe<RelayAgentActivityState>(row.stateJson);
    if (parsed) states.push(parsed);
  }
  return buildAgentActivityAggregate({
    states,
    terminalState,
    nowMs,
  });
}

async function forwardWebhookAlert(input: {
  readonly webhookUrl: string;
  readonly webhookSecret: string | null;
  readonly userId: string;
  readonly alert: MobilePushAlertPayload;
  readonly state: RelayAgentActivityState | null;
  readonly aggregate: RelayAgentActivityAggregateState | null;
}): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    await fetch(input.webhookUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(input.webhookSecret ? { authorization: `Bearer ${input.webhookSecret}` } : {}),
      },
      body: JSON.stringify({
        event: "agent_activity_alert",
        userId: input.userId,
        alert: input.alert,
        state: input.state,
        aggregate: input.aggregate,
        timestamp: new Date().toISOString(),
      }),
      signal: controller.signal,
    });
  } catch {
    // Best-effort webhook forwarding must never break activity publication.
  } finally {
    clearTimeout(timer);
  }
}

export async function deliverAgentActivityToDevice(input: {
  readonly db: RelayDatabase;
  readonly pushHub: MobilePushHub;
  readonly fcmSender: FcmSender;
  readonly device: StoredMobileDevice;
  readonly aggregate: RelayAgentActivityAggregateState | null;
  readonly publishedState: RelayAgentActivityState | null;
  readonly replay: boolean;
  readonly nowMs: number;
}): Promise<{
  readonly result: RelayDeliveryResult;
  readonly alert: MobilePushAlertPayload | null;
}> {
  const { db, pushHub, fcmSender, device, aggregate, publishedState, replay, nowMs } = input;
  const previousAggregate = parseJsonSafe<RelayAgentActivityAggregateState>(
    device.lastAggregateJson,
  );
  const alert = computeTransitionAlert({
    previousAggregate,
    nextAggregate: aggregate,
    publishedState,
    preferences: device.preferences,
    nowMs,
    replay,
  });

  if (aggregate !== null) {
    db.updateMobileDeviceLastAggregate(device.userId, device.deviceId, JSON.stringify(aggregate));
  }

  const data = buildAndroidActivityData({
    userId: device.userId,
    deviceId: device.deviceId,
    appVersion: device.appVersion,
    aggregate,
    alert,
    nowMs,
  });

  // Channel A: Real-time WebSocket delivery (works with zero Firebase/APNs setup).
  const deliveredViaWs = pushHub.deliverToDevice(device.userId, device.deviceId, {
    type: "agent_activity",
    deviceId: device.deviceId,
    data,
    alert,
    aggregate,
  });

  // Channel B: Optional native FCM HTTP v1 push (wakes killed Android apps when configured).
  let deliveredViaFcm = false;
  let fcmStatus: number | null = null;
  let fcmReason: string | null = null;
  if (device.platform === "android" && device.pushToken && fcmSender.enabled) {
    const fcmResult = await fcmSender.send({
      token: device.pushToken,
      packageName: device.bundleId,
      data,
      alert: alert !== null,
    });
    deliveredViaFcm = fcmResult.ok;
    fcmStatus = fcmResult.status;
    fcmReason = fcmResult.reason;
    if (fcmResult.unregistered) {
      db.clearMobileDevicePushToken(device.userId, device.deviceId);
    }
  }

  return {
    alert,
    result: {
      deviceId: device.deviceId,
      kind: "push_notification",
      ok: deliveredViaWs || deliveredViaFcm,
      apnsStatus: fcmStatus,
      apnsReason: deliveredViaWs || deliveredViaFcm ? null : (fcmReason ?? "no_active_channel"),
      apnsId: null,
    },
  };
}

export async function publishAndDispatchAgentActivity(input: {
  readonly db: RelayDatabase;
  readonly pushHub: MobilePushHub;
  readonly fcmSender: FcmSender;
  readonly webhookUrl: string | null;
  readonly webhookSecret: string | null;
  readonly userId: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly state: RelayAgentActivityState | null;
  readonly nowMs?: number;
}): Promise<ReadonlyArray<RelayDeliveryResult>> {
  const nowMs = input.nowMs ?? Date.now();
  if (input.state === null) {
    input.db.deleteAgentActivityRow(input.environmentId, input.threadId);
  } else {
    input.db.upsertAgentActivityRow({
      environmentId: input.environmentId,
      threadId: input.threadId,
      userId: input.userId,
      stateJson: JSON.stringify(input.state),
      updatedAt: input.state.updatedAt,
    });
  }

  const terminalState =
    input.state !== null && isTerminalPhase(input.state.phase) ? input.state : null;
  const aggregate = readUserAgentActivityAggregate(input.db, input.userId, nowMs, terminalState);
  const devices = input.db.listMobileDevicesByUser(input.userId);
  const deliveries: Array<RelayDeliveryResult> = [];
  let webhookAlert: MobilePushAlertPayload | null = null;

  for (const device of devices) {
    const outcome = await deliverAgentActivityToDevice({
      db: input.db,
      pushHub: input.pushHub,
      fcmSender: input.fcmSender,
      device,
      aggregate,
      publishedState: input.state,
      replay: false,
      nowMs,
    });
    deliveries.push(outcome.result);
    if (!webhookAlert && outcome.alert) {
      webhookAlert = outcome.alert;
    }
  }

  if (input.webhookUrl) {
    const fallbackAlert =
      webhookAlert ??
      (input.state && (isAttentionPhase(input.state.phase) || isTerminalPhase(input.state.phase))
        ? {
            id: JSON.stringify([
              input.state.environmentId,
              input.state.threadId,
              input.state.phase,
              input.state.updatedAt,
            ]),
            group: JSON.stringify([input.state.environmentId, input.state.threadId]),
            title: truncateText(input.state.threadTitle, MAX_SUMMARY_TEXT_LENGTH),
            body: `${statusForPhase(input.state.phase)}: ${truncateText(input.state.projectTitle, MAX_SUMMARY_TEXT_LENGTH)}`,
            path: sanitizeDeepLink(input.state.deepLink),
          }
        : null);
    if (fallbackAlert) {
      void forwardWebhookAlert({
        webhookUrl: input.webhookUrl,
        webhookSecret: input.webhookSecret,
        userId: input.userId,
        alert: fallbackAlert,
        state: input.state,
        aggregate,
      });
    }
  }

  return deliveries;
}
