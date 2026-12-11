import {
  CheckpointScopeId,
  MessageId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  type OrchestrationV2RunStatus,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { ThreadStructure } from "./models.ts";
import { v2Projection } from "./orchestrationV2TestFixtures.ts";
import { deriveAvailableRevertTurnCounts, deriveLatestRewindTarget } from "./threadRewind.ts";

const providerThreadId = ProviderThreadId.make("provider-thread");
const otherProviderThreadId = ProviderThreadId.make("other-provider-thread");
const scopeId = CheckpointScopeId.make("scope");

function projection(input: {
  readonly runs: ReadonlyArray<OrchestrationV2RunStatus>;
  readonly providerSessionId?: ProviderSessionId | null;
  /** Run ordinals whose latest provider turn moved to another provider thread. */
  readonly movedRuns?: ReadonlyArray<number>;
  readonly threadStartCheckpoint?: boolean;
}): ThreadStructure {
  const ordinals = input.runs.map((_, index) => index + 1);
  const checkpoint = (ordinal: number | null) => ({
    id: `checkpoint-${ordinal ?? 0}`,
    scopeId,
    runId: ordinal === null ? null : RunId.make(`run-${ordinal}`),
    appRunOrdinal: ordinal,
    ordinalWithinScope: ordinal ?? 0,
    status: "ready",
  });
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
      },
    ],
    runs: input.runs.map((status, index) => ({
      id: RunId.make(`run-${index + 1}`),
      ordinal: index + 1,
      status,
      userMessageId: MessageId.make(`message-${index + 1}`),
      activeAttemptId: `attempt-${index + 1}`,
    })),
    attempts: ordinals.map((ordinal) => ({ id: `attempt-${ordinal}`, providerTurnId: null })),
    providerTurns: ordinals.map((ordinal) => ({
      id: `turn-${ordinal}`,
      runAttemptId: `attempt-${ordinal}`,
      ordinal: 1,
      providerThreadId: input.movedRuns?.includes(ordinal)
        ? otherProviderThreadId
        : providerThreadId,
    })),
    checkpointScopes: [{ id: scopeId, repositoryPath: null }],
    checkpoints: [
      ...(input.threadStartCheckpoint === false ? [] : [checkpoint(null)]),
      ...ordinals.map(checkpoint),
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
});
