import {
  CheckpointScopeId,
  MessageId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2RunStatus } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import type { ThreadStructure } from "./models.ts";
import { v2Projection } from "./orchestrationV2TestFixtures.ts";
import {
  deriveAvailableRevertTurnCounts,
  deriveLatestRewindTarget,
  deriveRewindTurnCountsByMessageId,
} from "./threadRewind.ts";

const providerThreadId = ProviderThreadId.make("provider-thread");
const otherProviderThreadId = ProviderThreadId.make("other-provider-thread");
const scopeId = CheckpointScopeId.make("scope");

function projection(input: {
  readonly runs: ReadonlyArray<OrchestrationV2RunStatus>;
  readonly providerSessionId?: ProviderSessionId | null;
  /** Run ordinals whose latest provider turn moved to another provider thread. */
  readonly movedRuns?: ReadonlyArray<number>;
  readonly threadStartCheckpoint?: boolean;
  /** Simulates a failed predecessor run right before an inline full-thread-summary handoff. */
  readonly failedHandoffAtOrdinal?: number;
}): ThreadStructure {
  const ordinals = input.runs.map((_, index) => index + 1);
  const failedHandoffOrdinal = input.failedHandoffAtOrdinal;
  const checkpoint = (ordinal: number | null) =>
    ordinal !== null && ordinal === failedHandoffOrdinal
      ? {
          id: `checkpoint-handoff-${ordinal}`,
          scopeId,
          runId: null,
          appRunOrdinal: null,
          ordinalWithinScope: ordinal,
          status: "ready",
          conversationOnly: true,
        }
      : {
          id: `checkpoint-${ordinal ?? 0}`,
          scopeId,
          runId: ordinal === null ? null : RunId.make(`run-${ordinal}`),
          appRunOrdinal: ordinal,
          ordinalWithinScope: ordinal ?? 0,
          status: "ready",
        };
  return {
    ...v2Projection,
    thread: { ...v2Projection.thread, activeProviderThreadId: providerThreadId },
    providerThreads: [
      {
        id: providerThreadId,
        providerInstanceId: v2Projection.thread.modelSelection.instanceId,
        providerSessionId:
          input.providerSessionId === undefined
            ? ProviderSessionId.make("session")
            : input.providerSessionId,
        firstRunOrdinal: failedHandoffOrdinal === undefined ? 1 : failedHandoffOrdinal + 1,
      },
    ],
    runs: input.runs.map((status, index) => {
      const ordinal = index + 1;
      const isMoved = input.movedRuns?.includes(ordinal) || ordinal === failedHandoffOrdinal;
      return {
        id: RunId.make(`run-${ordinal}`),
        ordinal,
        status,
        providerThreadId: isMoved ? otherProviderThreadId : providerThreadId,
        checkpointId: ordinal === failedHandoffOrdinal ? null : `checkpoint-${ordinal}`,
        userMessageId: MessageId.make(`message-${ordinal}`),
        activeAttemptId: `attempt-${ordinal}`,
      };
    }),
    attempts: ordinals.map((ordinal) => ({ id: `attempt-${ordinal}`, providerTurnId: null })),
    providerTurns: ordinals.map((ordinal) => ({
      id: `turn-${ordinal}`,
      runAttemptId: `attempt-${ordinal}`,
      ordinal: 1,
      providerThreadId:
        input.movedRuns?.includes(ordinal) || ordinal === failedHandoffOrdinal
          ? otherProviderThreadId
          : providerThreadId,
    })),
    checkpointScopes: [{ id: scopeId, repositoryPath: null }],
    checkpoints: [
      ...(input.threadStartCheckpoint === false ? [] : [checkpoint(null)]),
      ...ordinals.map(checkpoint),
    ],
    contextHandoffs:
      failedHandoffOrdinal === undefined
        ? []
        : [
            {
              id: "handoff-1",
              toProviderThreadId: providerThreadId,
              fromProviderThreadIds: [otherProviderThreadId],
              coveredRunOrdinals: { from: 1, to: failedHandoffOrdinal },
              strategy: "full_thread_summary",
              status: "ready",
              delivery: { status: "inline" },
            },
          ],
  } as unknown as ThreadStructure;
}

describe("deriveAvailableRevertTurnCounts", () => {
  it("offers the thread start and runs whose latest turn is on the active provider thread", () => {
    const available = deriveAvailableRevertTurnCounts(
      projection({ runs: ["completed", "completed", "completed"], movedRuns: [2] }),
    );
    expect([...available].toSorted()).toEqual([0, 1, 3]);
  });

  it("offers nothing without a provider session to rewind", () => {
    expect(
      deriveAvailableRevertTurnCounts(projection({ runs: ["completed"], providerSessionId: null }))
        .size,
    ).toBe(0);
    expect(deriveAvailableRevertTurnCounts(null).size).toBe(0);
  });
});

describe("deriveLatestRewindTarget", () => {
  const target = (input: Parameters<typeof projection>[0], hasMoreHistory = false) =>
    deriveLatestRewindTarget({ projection: projection(input), hasMoreHistory });

  it("rewinds the latest message to the run before it", () => {
    expect(target({ runs: ["completed", "completed"] })).toEqual({
      messageId: MessageId.make("message-2"),
      turnCount: 1,
    });
  });

  it("offers a run the user stopped", () => {
    expect(target({ runs: ["completed", "interrupted"] })?.messageId).toBe("message-2");
    expect(target({ runs: ["completed", "cancelled"] })?.messageId).toBe("message-2");
  });

  it("waits for an active run to settle", () => {
    expect(target({ runs: ["completed", "running"] })).toBeNull();
    expect(target({ runs: ["completed", "waiting"] })).toBeNull();
  });

  it("skips rolled back runs when finding the latest and its predecessor", () => {
    expect(target({ runs: ["completed", "completed", "rolled_back"] })).toEqual({
      messageId: MessageId.make("message-2"),
      turnCount: 1,
    });
  });

  it("rewinds the first message to the thread start only when history is complete", () => {
    expect(target({ runs: ["completed"] })).toEqual({
      messageId: MessageId.make("message-1"),
      turnCount: 0,
    });
    expect(target({ runs: ["completed"] }, true)).toBeNull();
    expect(target({ runs: ["completed"], threadStartCheckpoint: false })).toBeNull();
  });

  it("refuses a target the provider conversation cannot return to", () => {
    expect(target({ runs: ["completed", "completed"], movedRuns: [1] })).toBeNull();
    expect(target({ runs: ["completed"], providerSessionId: null })).toBeNull();
  });

  it("rewinds the first prompt after a failed provider handoff", () => {
    expect(target({ runs: ["failed", "completed"], failedHandoffAtOrdinal: 1 })).toEqual({
      messageId: MessageId.make("message-2"),
      turnCount: 1,
    });
  });
});

describe("deriveRewindTurnCountsByMessageId", () => {
  const targets = (input: Parameters<typeof projection>[0], hasMoreHistory = false) =>
    Object.fromEntries(
      deriveRewindTurnCountsByMessageId({ projection: projection(input), hasMoreHistory }),
    );

  it("maps every settled user message on the active provider thread to its predecessor", () => {
    expect(targets({ runs: ["completed", "completed", "interrupted"] })).toEqual({
      "message-1": 0,
      "message-2": 1,
      "message-3": 2,
    });
  });

  it("keeps earlier messages rewindable when the latest run switched providers", () => {
    expect(targets({ runs: ["completed", "completed", "completed"], movedRuns: [2] })).toEqual({
      "message-1": 0,
      "message-2": 1,
    });
  });

  it("includes the first prompt after a failed inline provider handoff", () => {
    expect(targets({ runs: ["failed", "completed"], failedHandoffAtOrdinal: 1 })).toEqual({
      "message-1": 0,
      "message-2": 1,
    });
  });

  it("omits only the earliest windowed run when earlier history is unloaded", () => {
    expect(targets({ runs: ["completed", "completed", "completed"] }, true)).toEqual({
      "message-2": 1,
      "message-3": 2,
    });
  });

  it("returns empty while any run is active", () => {
    expect(targets({ runs: ["completed", "running"] })).toEqual({});
  });
});
