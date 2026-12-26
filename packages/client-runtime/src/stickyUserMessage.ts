import type { ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { GuestMessageAttribution } from "@t3tools/contracts/composerContext";
import type {
  OrchestrationV2Actor,
  OrchestrationV2CreationSource,
} from "@t3tools/contracts/orchestrationV2";
import { isThreadMoveMessage } from "@t3tools/contracts/orchestratorMcp";
import { assistantCitationsToPlainText } from "@t3tools/shared/assistantCitations";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { composerFileLinksToPlainText } from "@t3tools/shared/composerInlineTokens";
import { mSource, msg, part, plural, type M } from "gt-i18n";
import { resolveUserMessagePresentation } from "./userMessage.ts";

export interface StickyUserMessageAnchor {
  readonly id: string;
  readonly rowIndex: number;
}

export interface StickyUserMessageViewport {
  readonly anchors: ReadonlyArray<StickyUserMessageAnchor>;
  /** Current visible top edge in the same coordinate space as `positionAtIndex`. */
  readonly scroll: number;
  readonly positionAtIndex: (index: number) => number | undefined;
  readonly sizeAtIndex: (index: number) => number | undefined;
  /** Extra pixels below `scroll` treated as scrolled off (row trailing padding or top fade). */
  readonly topThreshold?: number;
  /** Hide the sticky bar once the next user message approaches this top clearance zone. */
  readonly nextAnchorClearance?: number;
  /** Fallback row height when `sizeAtIndex` is unmeasured. */
  readonly fallbackItemSize?: number;
}

export interface StickyUserMessageInput {
  readonly id: string;
  readonly role: string;
  readonly text: string;
  readonly attachments?: ReadonlyArray<Pick<ChatAttachment, "name">> | undefined;
  readonly createdBy?: OrchestrationV2Actor | undefined;
  readonly creationSource?: OrchestrationV2CreationSource | undefined;
  readonly scheduledTaskId?: ScheduledTaskId | undefined;
  readonly linkedSender?: unknown;
  readonly context?: { readonly guest?: GuestMessageAttribution | undefined } | undefined;
}

export interface StickyUserMessagePreview {
  readonly previewText: string;
  readonly fullText: string;
  readonly guestName?: string;
  readonly attachmentCount: number;
}

const DEFAULT_TOP_THRESHOLD = 12;
const DEFAULT_NEXT_ANCHOR_CLEARANCE = 48;
const DEFAULT_FALLBACK_ITEM_SIZE = 72;

export function isEligibleStickyUserMessage(message: StickyUserMessageInput): boolean {
  return message.role === "user" && !isThreadMoveMessage(message);
}

/**
 * Picks the user message belonging to the turn currently scrolled under the top of the viewport.
 * Returns null while the active user message is still visible or the next user message is entering
 * the top clearance zone so the sticky bar never duplicates or covers a real user bubble.
 */
export function resolveStickyUserMessage(
  viewport: StickyUserMessageViewport,
): StickyUserMessageAnchor | null {
  const { anchors, scroll, positionAtIndex, sizeAtIndex } = viewport;
  if (anchors.length === 0 || !Number.isFinite(scroll) || scroll <= 0) {
    return null;
  }

  const topThreshold = viewport.topThreshold ?? DEFAULT_TOP_THRESHOLD;
  const nextAnchorClearance = viewport.nextAnchorClearance ?? DEFAULT_NEXT_ANCHOR_CLEARANCE;
  const fallbackItemSize = viewport.fallbackItemSize ?? DEFAULT_FALLBACK_ITEM_SIZE;
  const scrolledOffEdge = scroll + topThreshold;

  let candidateIndex = -1;
  for (let index = 0; index < anchors.length; index += 1) {
    const anchor = anchors[index]!;
    const top = positionAtIndex(anchor.rowIndex);
    if (top === undefined || !Number.isFinite(top)) {
      continue;
    }
    if (top >= scroll) {
      break;
    }
    const measuredSize = sizeAtIndex(anchor.rowIndex);
    const height =
      measuredSize !== undefined && Number.isFinite(measuredSize) && measuredSize > 0
        ? measuredSize
        : fallbackItemSize;
    if (top + height <= scrolledOffEdge) {
      candidateIndex = index;
    } else {
      return null;
    }
  }

  if (candidateIndex < 0) {
    return null;
  }

  const nextAnchor = anchors[candidateIndex + 1];
  if (nextAnchor !== undefined) {
    const nextTop = positionAtIndex(nextAnchor.rowIndex);
    if (
      nextTop !== undefined &&
      Number.isFinite(nextTop) &&
      nextTop <= scroll + nextAnchorClearance
    ) {
      return null;
    }
  }

  return anchors[candidateIndex] ?? null;
}

export function formatStickyUserMessagePreview(
  message: StickyUserMessageInput,
  resolve: M = mSource,
): StickyUserMessagePreview | null {
  if (!isEligibleStickyUserMessage(message)) {
    return null;
  }

  const presentation = resolveUserMessagePresentation({
    id: message.id,
    role: message.role,
    text: message.text,
    ...(message.createdBy !== undefined ? { createdBy: message.createdBy } : {}),
    ...(message.creationSource !== undefined ? { creationSource: message.creationSource } : {}),
    scheduledTaskId: message.scheduledTaskId,
    context: message.context,
  });
  const cleaned = composerFileLinksToPlainText(
    assistantCitationsToPlainText(
      replaceComposerContextReferences(presentation.text, (reference) => reference.label),
    ),
  )
    .replace(/\r\n?/g, "\n")
    .trim();

  const attachmentCount = message.attachments?.length ?? 0;
  if (cleaned.length > 0) {
    return {
      previewText: cleaned.replace(/\s+/g, " ").trim(),
      fullText: cleaned,
      ...(presentation.guestName ? { guestName: presentation.guestName } : {}),
      attachmentCount,
    };
  }

  if (attachmentCount === 0) {
    return null;
  }

  const singleAttachmentName =
    attachmentCount === 1 ? message.attachments?.[0]?.name.trim() : undefined;
  const fallbackLabel =
    singleAttachmentName && singleAttachmentName.length > 0
      ? singleAttachmentName
      : resolve(
          msg`${plural(
            { count: attachmentCount },
            {
              one: part`${{ count: attachmentCount }} attachment`,
              other: part`${{ count: attachmentCount }} attachments`,
            },
          )}`,
        );

  return {
    previewText: fallbackLabel,
    fullText: fallbackLabel,
    ...(presentation.guestName ? { guestName: presentation.guestName } : {}),
    attachmentCount,
  };
}
