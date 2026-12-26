import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  findRevertCheckpoint,
  waitForThreadRewind,
} from "@t3tools/client-runtime/state/thread-rewind";
import { CommandId, type MessageId } from "@t3tools/contracts/baseSchemas";
import {
  type ChatAttachment,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
} from "@t3tools/contracts/chatAttachment";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";
import { getMessages, msg } from "gt-react-native";

import { importSentMessageContent } from "../lib/composerContextClipboard";
import { removePersistedComposerAttachmentFile } from "../lib/composerImages";
import { scopedThreadKey } from "../lib/scopedEntities";
import { uuidv4 } from "../lib/uuid";
import { appAtomRegistry } from "./atom-registry";
import { environmentThreadDetails } from "./threads";
import {
  getComposerDraftSnapshot,
  mergeComposerDraftContent,
  waitForComposerDraftsLoaded,
} from "./use-composer-drafts";

export interface RewindableMessage {
  readonly id: MessageId;
  readonly text: string;
  readonly context?: OrchestrationMessageContext;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
}

/**
 * Rewinds the thread to `turnCount` and returns `message` to the thread's composer draft.
 * Attachments download first, so a failed download leaves the conversation untouched.
 * Resolves with the repositories the server could not restore.
 */
export async function rewindThreadToMessage(input: {
  readonly threadRef: ScopedThreadRef;
  readonly turnCount: number;
  readonly restoreFiles: boolean;
  readonly message: RewindableMessage;
  readonly revertCheckpoint: (value: {
    readonly environmentId: ScopedThreadRef["environmentId"];
    readonly input: {
      readonly commandId: CommandId;
      readonly threadId: ScopedThreadRef["threadId"];
      readonly turnCount: number;
      readonly restoreFiles: boolean;
      readonly checkpointId?: string;
      readonly scopeId?: string;
    };
  }) => Promise<AtomCommandResult<unknown, unknown>>;
}): Promise<ReadonlyArray<string>> {
  const m = await getMessages();
  const { threadRef, turnCount, message } = input;
  const draftKey = scopedThreadKey(threadRef.environmentId, threadRef.threadId);
  const attachments = message.attachments ?? [];
  await waitForComposerDraftsLoaded();
  if (
    getComposerDraftSnapshot(draftKey).attachments.length + attachments.length >
    PROVIDER_SEND_TURN_MAX_ATTACHMENTS
  ) {
    throw new Error(
      m(msg("Make room for this message's attachments in the composer before rewinding.")),
    );
  }
  const content = await importSentMessageContent({
    text: message.text,
    context: message.context,
    attachments,
    environmentId: threadRef.environmentId,
    signal: new AbortController().signal,
  });
  const threadAtom = environmentThreadDetails.stateAtom(threadRef);
  const read = () => Option.getOrNull(appAtomRegistry.get(threadAtom).data);
  const checkpoint = findRevertCheckpoint(read(), turnCount);
  const commandId = CommandId.make(uuidv4());
  let unrestored: ReadonlyArray<string>;
  try {
    unrestored = await waitForThreadRewind({
      read,
      subscribe: (listener) => appAtomRegistry.subscribe(threadAtom, listener),
      turnCount,
      requestId: commandId,
      resolve: m,
      revert: async () => {
        const result = await input.revertCheckpoint({
          environmentId: threadRef.environmentId,
          input: {
            commandId,
            threadId: threadRef.threadId,
            turnCount,
            restoreFiles: input.restoreFiles,
            ...(checkpoint === undefined
              ? {}
              : { checkpointId: checkpoint.id, scopeId: checkpoint.scopeId }),
          },
        });
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      },
    });
  } catch (error) {
    await Promise.all(
      content.attachments.map((attachment) =>
        attachment.fileUri
          ? removePersistedComposerAttachmentFile(attachment.fileUri)
          : Promise.resolve(),
      ),
    );
    throw error;
  }
  await mergeComposerDraftContent(draftKey, content);
  return unrestored;
}
