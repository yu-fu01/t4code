// @effect-diagnostics globalTimers:off - Promise-based wait used from React handlers, outside an Effect runtime.
import type {
  CommandId,
  MessageId,
  OrchestrationV2Checkpoint,
  OrchestrationV2ProviderTurn,
  OrchestrationV2RunStatus,
  RunAttemptId,
} from "@t3tools/contracts";
import { msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import type { ThreadStructure } from "./models.ts";
import { findRevertCheckpoint } from "./threadCheckpoints.ts";

export { findRevertCheckpoint };

const SETTLED_RUN_STATUSES: ReadonlySet<OrchestrationV2RunStatus> = new Set([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
]);

// A missing or failed snapshot (no git, a side chat, a capture error) still pins a
// conversation position; only restoring files needs a ready one.
export function isRewindableCheckpoint(checkpoint: Pick<OrchestrationV2Checkpoint, "status">) {
  return checkpoint.status !== "stale";
}

/**
 * Run ordinals the conversation can be reverted to: those whose provider turn belongs to the
 * active provider thread, plus 0 for the thread start. Empty without a live provider session
 * on the thread's selected instance.
 */
export function deriveAvailableRevertTurnCounts(projection: ThreadStructure | null) {
  const available = new Set<number>();
  const providerThread = projection?.providerThreads.find(
    (candidate) => candidate.id === projection.thread.activeProviderThreadId,
  );
  if (
    !providerThread?.providerSessionId ||
    providerThread.providerInstanceId !== projection?.thread.modelSelection.instanceId
  )
    return available;
  available.add(0);
  const attemptsById = new Map(projection.attempts.map((attempt) => [attempt.id, attempt]));
  const providerTurnsById = new Map<
    OrchestrationV2ProviderTurn["id"],
    OrchestrationV2ProviderTurn
  >();
  const latestTurnByAttempt = new Map<RunAttemptId, OrchestrationV2ProviderTurn>();
  for (const turn of projection.providerTurns) {
    providerTurnsById.set(turn.id, turn);
    if (turn.runAttemptId === null) continue;
    const latest = latestTurnByAttempt.get(turn.runAttemptId);
    if (latest === undefined || turn.ordinal > latest.ordinal) {
      latestTurnByAttempt.set(turn.runAttemptId, turn);
    }
  }
  for (const run of projection.runs) {
    if (run.activeAttemptId === null) continue;
    const attempt = attemptsById.get(run.activeAttemptId);
    const providerTurn =
      latestTurnByAttempt.get(run.activeAttemptId) ??
      (attempt?.providerTurnId == null ? undefined : providerTurnsById.get(attempt.providerTurnId));
    // A ready file checkpoint alone cannot restore the provider conversation.
    if (providerTurn?.providerThreadId === providerThread.id) available.add(run.ordinal);
  }
  return available;
}

export interface LatestRewindTarget {
  /** The user message that started the latest run; it returns to the composer. */
  readonly messageId: MessageId;
  /** The run ordinal to revert to: the run before the latest one, or 0 for the thread start. */
  readonly turnCount: number;
}

/**
 * Where "edit the latest message" rewinds to. The latest run must have settled, which includes a
 * run the user stopped. Null while a run is still active, when the provider conversation cannot
 * be restored there, or when a paged window hides the latest run's predecessor.
 */
export function deriveLatestRewindTarget(input: {
  readonly projection: ThreadStructure | null;
  readonly hasMoreHistory: boolean;
}): LatestRewindTarget | null {
  const { projection } = input;
  if (projection === null) return null;
  let latest: ThreadStructure["runs"][number] | undefined;
  let previous: ThreadStructure["runs"][number] | undefined;
  for (const run of projection.runs) {
    if (run.status === "rolled_back") continue;
    if (latest === undefined || run.ordinal > latest.ordinal) {
      previous = latest;
      latest = run;
    } else if (previous === undefined || run.ordinal > previous.ordinal) {
      previous = run;
    }
  }
  if (latest === undefined || latest.userMessageId === null) return null;
  if (!SETTLED_RUN_STATUSES.has(latest.status)) return null;
  let turnCount: number;
  if (previous === undefined) {
    if (input.hasMoreHistory || findRevertCheckpoint(projection, 0) === undefined) return null;
    turnCount = 0;
  } else {
    const previousRunId = previous.id;
    const pinned = projection.checkpoints.some(
      (checkpoint) =>
        checkpoint.runId === previousRunId &&
        checkpoint.appRunOrdinal !== null &&
        isRewindableCheckpoint(checkpoint),
    );
    if (!pinned) return null;
    turnCount = previous.ordinal;
  }
  if (!deriveAvailableRevertTurnCounts(projection).has(turnCount)) return null;
  return { messageId: latest.userMessageId, turnCount };
}

type RewindProjection = Pick<ThreadStructure, "thread" | "runs" | "providerThreads">;

/**
 * Runs `revert` and resolves once the projection shows the rollback applied, with the
 * repositories the server could not restore. Rejects with the server's rollback failure.
 */
export function waitForThreadRewind(input: {
  readonly read: () => RewindProjection | null;
  readonly subscribe: (listener: () => void) => () => void;
  readonly turnCount: number;
  readonly requestId: CommandId;
  readonly revert: () => Promise<void>;
  readonly resolve: MFunctionType;
  readonly timeoutMs?: number;
}): Promise<ReadonlyArray<string>> {
  const { read, turnCount, requestId, resolve: m } = input;
  const initial = read();
  const providerThreadId = initial?.thread.activeProviderThreadId;
  const initialProviderThread = initial?.providerThreads.find(
    (providerThread) => providerThread.id === providerThreadId,
  );
  const initialProviderThreadIds = new Set(initial?.providerThreads.map((thread) => thread.id));
  // Paging can omit the source run. Rollback commits the entire settled suffix atomically.
  const witness = initial?.runs.reduce<(typeof initial.runs)[number] | undefined>((latest, run) => {
    if (run.ordinal <= turnCount || !SETTLED_RUN_STATUSES.has(run.status)) return latest;
    return latest === undefined || run.ordinal > latest.ordinal ? run : latest;
  }, undefined);
  if (witness === undefined) {
    return Promise.reject(
      new Error(m(msg("The thread has changed. Select a message to rewind again."))),
    );
  }
  return new Promise<ReadonlyArray<string>>((resolvePromise, reject) => {
    let settled = false;
    let accepted = false;
    let unsubscribe = () => {};
    let timeout: ReturnType<typeof globalThis.setTimeout> | undefined;
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      if (timeout !== undefined) globalThis.clearTimeout(timeout);
      unsubscribe();
      if (error !== undefined) return reject(error);
      const unrestored = read()?.thread.rollbackUnrestored;
      resolvePromise(unrestored?.requestId === requestId ? unrestored.repositories : []);
    };
    const inspect = () => {
      const thread = read();
      if (!thread) return;
      const failure = thread.thread.rollbackFailure;
      if (failure?.requestId === requestId) {
        finish(new Error(failure.message));
        return;
      }
      if (
        accepted &&
        thread.providerThreads.some(
          (providerThread) =>
            (providerThread.id === providerThreadId ||
              // Claude resets to a fresh root session when rewinding to thread start.
              (turnCount === 0 &&
                providerThread.ownerNodeId === null &&
                providerThread.appThreadId === initial?.thread.id &&
                providerThread.providerInstanceId === initialProviderThread?.providerInstanceId &&
                !initialProviderThreadIds.has(providerThread.id))) &&
            providerThread.lastRunOrdinal === (turnCount === 0 ? null : turnCount),
        ) &&
        thread.runs.some((run) => run.id === witness.id && run.status === "rolled_back")
      )
        finish();
    };
    unsubscribe = input.subscribe(inspect);
    timeout = globalThis.setTimeout(() => {
      finish(new Error(m(msg("Timed out waiting for the thread to rewind."))));
    }, input.timeoutMs ?? 120_000);
    Promise.resolve()
      .then(input.revert)
      .then(() => {
        accepted = true;
        inspect();
      }, finish);
  });
}
