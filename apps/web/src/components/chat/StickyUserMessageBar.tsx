import {
  formatStickyUserMessagePreview,
  type StickyUserMessageInput,
} from "@t3tools/client-runtime/sticky-user-message";
import { useGT, useMessages } from "gt-react";
import { ArrowUpIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { useState } from "react";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

interface StickyUserMessageBarProps {
  readonly messageKey: string;
  readonly message: StickyUserMessageInput;
  readonly onJump: () => void;
  readonly onWheel: (event: WheelEvent) => void;
}

export function StickyUserMessageBar({
  messageKey,
  message,
  onJump,
  onWheel,
}: StickyUserMessageBarProps) {
  const gt = useGT();
  const messages = useMessages();
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [truncatedKey, setTruncatedKey] = useState<string | null>(null);

  const preview = formatStickyUserMessagePreview(message, messages);
  if (preview === null) {
    return null;
  }

  const expanded = expandedKey === messageKey;
  const hasMultiline = preview.fullText.includes("\n");
  const canExpand = expanded || hasMultiline || truncatedKey === messageKey;
  const direction = textDirection(preview.previewText);

  const attachWheelForwarder = (node: HTMLDivElement | null) => {
    if (!node || expanded) return;
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  };

  const observeCollapsedOverflow = (node: HTMLSpanElement | null) => {
    if (!node) return;
    const measure = () => {
      const overflows = node.scrollHeight > node.clientHeight + 1;
      setTruncatedKey((current) =>
        overflows ? messageKey : current === messageKey ? null : current,
      );
    };
    measure();
    return observeResize(node, measure);
  };

  const toggleExpanded = () => {
    setExpandedKey((current) => (current === messageKey ? null : messageKey));
  };

  const jumpLabel = gt`Jump to message`;
  const expandLabel = expanded ? gt`Collapse message` : gt`Expand message`;

  return (
    <div
      className="chat-composer-lane pointer-events-none absolute inset-x-0 top-0 z-20 pt-2"
      data-sticky-user-message="true"
    >
      <div className="chat-content-lane">
        <div
          ref={attachWheelForwarder}
          className={cn(
            "group/sticky dropdown-glass pointer-events-auto flex items-start gap-2 rounded-xl px-3 py-1.5 text-popover-foreground shadow-sm shadow-black/5 transition-opacity duration-150 starting:opacity-0 motion-reduce:transition-none dark:shadow-black/25",
          )}
        >
          <span
            aria-hidden="true"
            className="mt-1 h-3 w-0.5 shrink-0 rounded-full bg-popover-foreground/30 transition-colors group-hover/sticky:bg-popover-foreground/55"
          />

          {expanded ? (
            <div
              dir={direction}
              className="max-h-48 min-w-0 flex-1 select-text overflow-y-auto py-0.5 text-sm leading-5 whitespace-pre-wrap break-words text-popover-foreground/90"
            >
              {preview.guestName ? (
                <span className="me-1.5 font-medium text-muted-foreground">
                  {preview.guestName}:
                </span>
              ) : null}
              {preview.fullText}
            </div>
          ) : (
            <button
              type="button"
              onClick={onJump}
              aria-label={gt`Jump to message: ${{ text: preview.previewText }}`}
              dir={direction}
              className="min-w-0 flex-1 cursor-pointer rounded-md py-0.5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
            >
              <span
                ref={observeCollapsedOverflow}
                className="line-clamp-2 break-words text-sm leading-5 text-popover-foreground/90"
              >
                {preview.guestName ? (
                  <span className="me-1.5 font-medium text-muted-foreground">
                    {preview.guestName}:
                  </span>
                ) : null}
                {preview.previewText}
              </span>
            </button>
          )}

          <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
            {canExpand ? (
              <SharedTooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-expanded={expanded}
                    aria-label={expandLabel}
                    onClick={toggleExpanded}
                  />
                }
                label={expandLabel}
              >
                {expanded ? (
                  <ChevronUpIcon className="size-3.5" aria-hidden="true" />
                ) : (
                  <ChevronDownIcon className="size-3.5" aria-hidden="true" />
                )}
              </SharedTooltipTrigger>
            ) : null}
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={jumpLabel}
                  onClick={onJump}
                />
              }
              label={jumpLabel}
            >
              <ArrowUpIcon className="size-3.5" aria-hidden="true" />
            </SharedTooltipTrigger>
          </div>
        </div>
      </div>
    </div>
  );
}
