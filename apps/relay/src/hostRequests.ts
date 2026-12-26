// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Self-hosted relay/auth module runs directly on standard Node/Web APIs outside Effect runtime.
import * as NodeCrypto from "node:crypto";
import {
  type RelayHostRequest,
  RelayHostRequestActionProofPayload,
  RelayHostRequestCreateProofPayload,
  type RelayHostRequestHostView,
  RelayHostRequestReported,
  type RelayHostRequestInvalidReason,
  type RelayHostRequestStatus,
  type RelayEnvironmentLinkProofPayload,
} from "@t3tools/contracts/relay";
import { hostKeyThumbprint, hostRequestAddressDigest } from "@t3tools/shared/hostRequest";
import { RELAY_HOST_REQUEST_TYP, RELAY_LINK_PROOF_TYP } from "@t3tools/shared/relayJwt";
import * as Schema from "effect/Schema";

import { randomToken, verifyEdDsaJwtWithPem } from "./crypto.ts";
import type { RelayDatabase, StoredHostRequest } from "./db.ts";

/**
 * T4 Connect host requests (`t4 connect --for <account>`) for the self-hosted relay.
 * A machine without an account credential asks to join an account; a device signed in to that
 * account approves or rejects it. The account is addressed by its username, case-insensitively.
 */

/** Pending requests and unclaimed approvals expire after this. */
const REQUEST_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
/** Rows are deleted this long after they expire. */
const RETENTION_AFTER_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_PENDING_PER_ADDRESS = 10;
const HOST_PROOF_MAX_AGE_SECONDS = 5 * 60;
const HOST_PROOF_CLOCK_TOLERANCE_SECONDS = 60;
const LINK_CHALLENGE_LIFETIME_MS = 5 * 60 * 1000;
/** A poll reuses the stored challenge until this close to its expiry. */
const LINK_CHALLENGE_REFRESH_MARGIN_MS = 60 * 1000;
const ACTIVE: ReadonlyArray<RelayHostRequestStatus> = ["pending", "approved"];

const isCreatePayload = Schema.is(RelayHostRequestCreateProofPayload);
const isActionPayload = Schema.is(RelayHostRequestActionProofPayload);
const isReported = Schema.is(RelayHostRequestReported);

export type HostRequestResult<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly status: number; readonly body: Record<string, unknown> };

const fail = (status: number, body: Record<string, unknown>) =>
  ({ ok: false, status, body }) as const;
const succeed = <A>(value: A) => ({ ok: true, value }) as const;

const invalid = (traceId: string, reason: RelayHostRequestInvalidReason = "invalid_proof") =>
  fail(400, {
    _tag: "RelayHostRequestInvalidError",
    code: "host_request_invalid",
    reason,
    traceId,
  });
const notFound = (traceId: string) =>
  fail(404, { _tag: "RelayHostRequestNotFoundError", code: "host_request_not_found", traceId });
const conflict = (traceId: string, status: RelayHostRequestStatus) =>
  fail(409, {
    _tag: "RelayHostRequestConflictError",
    code: "host_request_conflict",
    status,
    traceId,
  });
const rateLimited = (traceId: string) =>
  fail(429, {
    _tag: "RelayHostRequestRateLimitedError",
    code: "host_request_rate_limited",
    traceId,
  });

/** Expiry is applied on read, so nothing can act on a request after its time. */
function effectiveStatus(row: StoredHostRequest, now: string): RelayHostRequestStatus {
  const active = row.status === "pending" || row.status === "approved";
  return active && row.expiresAt <= now ? "expired" : row.status;
}

function toClientRecord(row: StoredHostRequest, now: string): RelayHostRequest {
  let reported: unknown = null;
  try {
    reported = JSON.parse(row.reportedJson);
  } catch {
    reported = null;
  }
  return {
    requestId: row.requestId,
    status: effectiveStatus(row, now),
    environmentId: row.environmentId as RelayHostRequest["environmentId"],
    environmentPublicKey: row.environmentPublicKey,
    hostKeyThumbprint: row.hostKeyThumbprint,
    managedTunnelsEnabled: row.managedTunnelsEnabled,
    reported: isReported(reported)
      ? reported
      : { hostName: "unknown", platform: "unknown", arch: "unknown", version: "unknown" },
    // The self-hosted relay has no network geolocation.
    observed: null,
    createdAt: row.createdAt,
    lastSeenAt: row.lastSeenAt,
    expiresAt: row.expiresAt,
    decidedAt: row.decidedAt,
  };
}

function hostView(
  row: StoredHostRequest,
  now: string,
  challenge: string | null = null,
): RelayHostRequestHostView {
  return {
    requestId: row.requestId as RelayHostRequestHostView["requestId"],
    status: effectiveStatus(row, now),
    expiresAt: row.expiresAt,
    challenge,
  };
}

function decodeUnverifiedPayload(token: string): unknown {
  const segment = token.split(".")[1];
  if (!segment) return null;
  try {
    return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

function hostOf(value: string): string | null {
  try {
    return new URL(value).host.toLowerCase();
  } catch {
    return null;
  }
}

export interface HostRequestLinkOutcome {
  readonly status: number;
  readonly body: unknown;
}

export interface HostRequestService {
  readonly create: (input: {
    readonly proof: unknown;
    readonly audienceHosts: ReadonlyArray<string>;
    readonly traceId: string;
  }) => HostRequestResult<RelayHostRequestHostView>;
  readonly poll: (input: {
    readonly requestId: string;
    readonly proof: unknown;
    readonly audienceHosts: ReadonlyArray<string>;
    readonly traceId: string;
  }) => HostRequestResult<RelayHostRequestHostView>;
  readonly cancel: (input: {
    readonly requestId: string;
    readonly proof: unknown;
    readonly audienceHosts: ReadonlyArray<string>;
    readonly traceId: string;
  }) => HostRequestResult<RelayHostRequestHostView>;
  /**
   * Spends the approval, then links once through the ordinary link flow as the approving account.
   * A failure after the claim never reopens the request; the host asks for approval again.
   */
  readonly link: (input: {
    readonly requestId: string;
    readonly proof: unknown;
    readonly baseUrl: string;
    readonly traceId: string;
  }) => HostRequestResult<HostRequestLinkOutcome>;
  readonly list: (user: {
    readonly id: string;
    readonly username: string;
  }) => ReadonlyArray<RelayHostRequest>;
  readonly approve: (input: {
    readonly user: { readonly id: string; readonly username: string };
    readonly requestId: string;
    readonly hostKeyThumbprint: unknown;
    readonly traceId: string;
  }) => HostRequestResult<RelayHostRequest>;
  readonly reject: (input: {
    readonly user: { readonly id: string; readonly username: string };
    readonly requestId: string;
    readonly traceId: string;
  }) => HostRequestResult<RelayHostRequest>;
}

export function createHostRequestService(deps: {
  readonly db: RelayDatabase;
  /** The ordinary environment link, run as `userId` with the host's link proof. */
  readonly linkEnvironment: (input: {
    readonly userId: string;
    readonly proof: string;
    readonly notificationsEnabled: boolean;
    readonly liveActivitiesEnabled: boolean;
    readonly managedTunnelsEnabled: boolean;
    readonly baseUrl: string;
    readonly traceId: string;
  }) => HostRequestLinkOutcome;
  readonly now?: () => Date;
}): HostRequestService {
  const { db } = deps;
  const nowDate = deps.now ?? (() => new Date());
  const nowIso = () => nowDate().toISOString();

  /** Verifies a host proof signed by `publicKey` for `environmentId` and spends it once. */
  const verifyHostProof = (
    token: string,
    publicKey: string,
    environmentId: string,
    audienceHosts: ReadonlyArray<string>,
  ): Record<string, unknown> | null => {
    const thumbprint = hostKeyThumbprint(publicKey);
    if (thumbprint === null) return null;
    const verified = verifyEdDsaJwtWithPem<{
      iss?: unknown;
      aud?: unknown;
      sub?: unknown;
      jti?: unknown;
      iat?: number;
      exp?: number;
      environmentId?: unknown;
    }>(publicKey, token, RELAY_HOST_REQUEST_TYP);
    if (verified === null) return null;
    const nowSeconds = Math.floor(nowDate().getTime() / 1000);
    if (
      typeof verified.iat !== "number" ||
      typeof verified.exp !== "number" ||
      typeof verified.jti !== "string" ||
      typeof verified.aud !== "string" ||
      verified.iss !== `t3-env:${environmentId}` ||
      verified.sub !== environmentId ||
      verified.environmentId !== environmentId ||
      nowSeconds - verified.iat > HOST_PROOF_MAX_AGE_SECONDS + HOST_PROOF_CLOCK_TOLERANCE_SECONDS
    ) {
      return null;
    }
    // Binds the proof to this relay, whatever path prefix a reverse proxy adds.
    const audienceHost = hostOf(verified.aud);
    if (audienceHost === null || !audienceHosts.includes(audienceHost)) return null;
    const replayUntilSeconds =
      Math.min(verified.exp, verified.iat + HOST_PROOF_MAX_AGE_SECONDS) +
      HOST_PROOF_CLOCK_TOLERANCE_SECONDS +
      1;
    const consumed = db.consumeHostRequestProof(
      `${thumbprint}:${verified.jti}`,
      new Date(replayUntilSeconds * 1000).toISOString(),
      nowIso(),
    );
    return consumed ? (verified as Record<string, unknown>) : null;
  };

  const authorizeHostAction = (
    input: {
      readonly requestId: string;
      readonly proof: unknown;
      readonly audienceHosts: ReadonlyArray<string>;
      readonly traceId: string;
    },
    action: "poll" | "cancel",
  ): HostRequestResult<StoredHostRequest> => {
    const row = db.getHostRequest(input.requestId);
    if (row === null) return notFound(input.traceId);
    if (typeof input.proof !== "string") return invalid(input.traceId);
    const payload = verifyHostProof(
      input.proof,
      row.environmentPublicKey,
      row.environmentId,
      input.audienceHosts,
    );
    if (
      payload === null ||
      !isActionPayload(payload) ||
      payload.action !== action ||
      payload.requestId !== input.requestId
    ) {
      return invalid(input.traceId);
    }
    return succeed(row);
  };

  /** Rows addressed to this account. Everything else reads as not found. */
  const getOwned = (
    user: { readonly username: string },
    requestId: string,
    traceId: string,
  ): HostRequestResult<StoredHostRequest> => {
    const row = db.getHostRequest(requestId);
    if (row === null || row.addressDigest !== hostRequestAddressDigest(user.username)) {
      return notFound(traceId);
    }
    return succeed(row);
  };

  const conflictFor = (requestId: string, traceId: string) => {
    const current = db.getHostRequest(requestId);
    return current === null
      ? notFound(traceId)
      : conflict(traceId, effectiveStatus(current, nowIso()));
  };

  /** Hands out the approval's link challenge, reusing it until shortly before it expires. */
  const challengeFor = (row: StoredHostRequest): string => {
    const now = nowDate();
    if (
      row.linkChallenge !== null &&
      row.linkChallengeExpiresAt !== null &&
      new Date(row.linkChallengeExpiresAt).getTime() - now.getTime() >
        LINK_CHALLENGE_REFRESH_MARGIN_MS
    ) {
      return row.linkChallenge;
    }
    const challenge = randomToken(24);
    const expiresAt = new Date(now.getTime() + LINK_CHALLENGE_LIFETIME_MS).toISOString();
    db.createLinkChallenge({
      challenge,
      userId: row.approverUserId!,
      notificationsEnabled: true,
      liveActivitiesEnabled: true,
      managedTunnelsEnabled: row.managedTunnelsEnabled,
      expiresAt,
      usedAt: null,
    });
    db.setHostRequestLinkChallenge(row.requestId, challenge, expiresAt);
    return challenge;
  };

  return {
    create: (input) => {
      if (typeof input.proof !== "string") return invalid(input.traceId);
      const unverified = decodeUnverifiedPayload(input.proof);
      if (!isCreatePayload(unverified)) return invalid(input.traceId);
      const payload = verifyHostProof(
        input.proof,
        unverified.environmentPublicKey,
        unverified.environmentId,
        input.audienceHosts,
      );
      if (payload === null || !isCreatePayload(payload)) return invalid(input.traceId);
      const address = payload.address.trim();
      if (address.length === 0 || /\s/u.test(address)) {
        return invalid(input.traceId, "invalid_address");
      }
      const thumbprint = hostKeyThumbprint(payload.environmentPublicKey);
      if (thumbprint === null) return invalid(input.traceId);

      const created = nowDate();
      const now = created.toISOString();
      db.pruneHostRequests(
        new Date(created.getTime() - RETENTION_AFTER_EXPIRY_MS).toISOString(),
        now,
      );
      const outcome = db.createHostRequest({
        row: {
          requestId: `hr_${NodeCrypto.randomBytes(16).toString("base64url")}`,
          environmentId: payload.environmentId,
          environmentPublicKey: payload.environmentPublicKey,
          hostKeyThumbprint: thumbprint,
          addressDigest: hostRequestAddressDigest(address),
          managedTunnelsEnabled: payload.managedTunnelsEnabled,
          reportedJson: JSON.stringify(payload.reported),
          status: "pending",
          approverUserId: null,
          linkChallenge: null,
          linkChallengeExpiresAt: null,
          createdAt: now,
          lastSeenAt: now,
          expiresAt: new Date(created.getTime() + REQUEST_LIFETIME_MS).toISOString(),
          decidedAt: null,
        },
        now,
        maxPendingPerAddress: MAX_PENDING_PER_ADDRESS,
      });
      if (outcome._tag === "rate_limited") return rateLimited(input.traceId);
      return succeed(hostView(outcome.row, now));
    },

    poll: (input) => {
      const authorized = authorizeHostAction(input, "poll");
      if (!authorized.ok) return authorized;
      const row = authorized.value;
      const now = nowIso();
      db.touchHostRequest(row.requestId, now);
      // Only a live, unclaimed approval yields a challenge. `linked` never does.
      const challenge =
        effectiveStatus(row, now) === "approved" && row.approverUserId !== null
          ? challengeFor(row)
          : null;
      return succeed(hostView(row, now, challenge));
    },

    cancel: (input) => {
      const authorized = authorizeHostAction(input, "cancel");
      if (!authorized.ok) return authorized;
      const now = nowIso();
      const cancelled = db.transitionHostRequest({
        requestId: authorized.value.requestId,
        from: ACTIVE,
        to: "cancelled",
        now,
        set: { decidedAt: now },
      });
      return succeed(
        hostView(
          cancelled ?? db.getHostRequest(authorized.value.requestId) ?? authorized.value,
          now,
        ),
      );
    },

    link: (input) => {
      const row = db.getHostRequest(input.requestId);
      if (row === null) return notFound(input.traceId);
      const now = nowIso();
      const approverUserId = row.approverUserId;
      if (effectiveStatus(row, now) !== "approved" || approverUserId === null) {
        return conflict(input.traceId, effectiveStatus(row, now));
      }
      if (typeof input.proof !== "string") return invalid(input.traceId);
      // Check everything the claim depends on before spending it, so a stranger who knows the
      // request id, or a stale challenge, cannot burn the approval. The link flow checks again.
      const claimed = decodeUnverifiedPayload(input.proof) as Partial<
        Record<keyof RelayEnvironmentLinkProofPayload, unknown>
      > | null;
      if (
        claimed === null ||
        claimed.environmentId !== row.environmentId ||
        typeof claimed.environmentPublicKey !== "string" ||
        hostKeyThumbprint(claimed.environmentPublicKey) !== row.hostKeyThumbprint
      ) {
        return invalid(input.traceId, "key_mismatch");
      }
      const verified = verifyEdDsaJwtWithPem<{ challenge?: unknown; exp?: number; iat?: number }>(
        row.environmentPublicKey,
        input.proof,
        RELAY_LINK_PROOF_TYP,
      );
      if (
        verified === null ||
        typeof verified.challenge !== "string" ||
        verified.challenge !== row.linkChallenge ||
        row.linkChallengeExpiresAt === null ||
        row.linkChallengeExpiresAt <= now
      ) {
        return invalid(input.traceId);
      }

      const spent = db.transitionHostRequest({
        requestId: row.requestId,
        from: ["approved"],
        to: "linked",
        now,
        match: { approverUserId, hostKeyThumbprint: row.hostKeyThumbprint },
      });
      if (spent === null) return conflictFor(row.requestId, input.traceId);

      return succeed(
        deps.linkEnvironment({
          userId: approverUserId,
          proof: input.proof,
          notificationsEnabled: true,
          liveActivitiesEnabled: true,
          managedTunnelsEnabled: row.managedTunnelsEnabled,
          baseUrl: input.baseUrl,
          traceId: input.traceId,
        }),
      );
    },

    list: (user) => {
      const now = nowIso();
      return db
        .listActiveHostRequests(hostRequestAddressDigest(user.username), now)
        .map((row) => toClientRecord(row, now));
    },

    approve: (input) => {
      const owned = getOwned(input.user, input.requestId, input.traceId);
      if (!owned.ok) return owned;
      if (
        typeof input.hostKeyThumbprint !== "string" ||
        owned.value.hostKeyThumbprint !== input.hostKeyThumbprint
      ) {
        return invalid(input.traceId, "key_mismatch");
      }
      const now = nowDate();
      const nowText = now.toISOString();
      // An approval gets a full lifetime of its own, so a host that is offline for a while still links.
      const approved = db.transitionHostRequest({
        requestId: owned.value.requestId,
        from: ["pending"],
        to: "approved",
        now: nowText,
        match: { hostKeyThumbprint: input.hostKeyThumbprint },
        set: {
          approverUserId: input.user.id,
          decidedAt: nowText,
          expiresAt: new Date(now.getTime() + REQUEST_LIFETIME_MS).toISOString(),
        },
      });
      if (approved === null) return conflictFor(owned.value.requestId, input.traceId);
      return succeed(toClientRecord(approved, nowText));
    },

    reject: (input) => {
      const owned = getOwned(input.user, input.requestId, input.traceId);
      if (!owned.ok) return owned;
      const now = nowIso();
      // Rejecting an approval that has not been claimed yet takes it back.
      const rejected = db.transitionHostRequest({
        requestId: owned.value.requestId,
        from: ACTIVE,
        to: "rejected",
        now,
        set: { decidedAt: now },
      });
      if (rejected === null) return conflictFor(owned.value.requestId, input.traceId);
      return succeed(toClientRecord(rejected, now));
    },
  };
}
