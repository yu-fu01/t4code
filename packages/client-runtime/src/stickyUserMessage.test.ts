import { describe, expect, it } from "vite-plus/test";
import {
  formatStickyUserMessagePreview,
  resolveStickyUserMessage,
  type StickyUserMessageAnchor,
} from "./stickyUserMessage.ts";

describe("resolveStickyUserMessage", () => {
  const anchors: ReadonlyArray<StickyUserMessageAnchor> = [
    { id: "u1", rowIndex: 0 },
    { id: "u2", rowIndex: 4 },
    { id: "u3", rowIndex: 9 },
  ];
  const positions = new Map<number, number>([
    [0, 0],
    [4, 900],
    [9, 2000],
  ]);
  const sizes = new Map<number, number>([
    [0, 60],
    [4, 80],
    [9, 100],
  ]);

  const resolveAt = (scroll: number) =>
    resolveStickyUserMessage({
      anchors,
      scroll,
      positionAtIndex: (index) => positions.get(index),
      sizeAtIndex: (index) => sizes.get(index),
    });

  it("stays hidden at the top and while the first user message straddles the top edge", () => {
    expect(resolveAt(-24)).toBeNull();
    expect(resolveAt(0)).toBeNull();
    expect(resolveAt(30)).toBeNull();
    expect(resolveAt(47)).toBeNull();
  });

  it("pins the scrolled-off user message while reading its turn", () => {
    expect(resolveAt(50)).toEqual({ id: "u1", rowIndex: 0 });
    expect(resolveAt(500)).toEqual({ id: "u1", rowIndex: 0 });
  });

  it("hides before overlapping the next user message, then switches once it scrolls off", () => {
    expect(resolveAt(851)).toEqual({ id: "u1", rowIndex: 0 });
    expect(resolveAt(852)).toBeNull();
    expect(resolveAt(920)).toBeNull();
    expect(resolveAt(967)).toBeNull();
    expect(resolveAt(968)).toEqual({ id: "u2", rowIndex: 4 });
  });

  it("pins the latest user message at the bottom of a long conversation", () => {
    expect(resolveAt(2500)).toEqual({ id: "u3", rowIndex: 9 });
  });
});

describe("formatStickyUserMessagePreview", () => {
  it("normalizes whitespace for preview while preserving multiline full text", () => {
    const preview = formatStickyUserMessagePreview({
      id: "m1",
      role: "user",
      text: "  First line\r\n\r\nSecond   line  ",
    });
    expect(preview).toEqual({
      previewText: "First line Second line",
      fullText: "First line\n\nSecond   line",
      attachmentCount: 0,
    });
  });

  it("falls back to attachment labels for attachment-only user messages", () => {
    expect(
      formatStickyUserMessagePreview({
        id: "m2",
        role: "user",
        text: "",
        attachments: [{ name: "mockup.png" }],
      }),
    ).toEqual({
      previewText: "mockup.png",
      fullText: "mockup.png",
      attachmentCount: 1,
    });

    expect(
      formatStickyUserMessagePreview({
        id: "m3",
        role: "user",
        text: "",
        attachments: [{ name: "a.png" }, { name: "b.png" }],
      }),
    ).toEqual({
      previewText: "2 attachments",
      fullText: "2 attachments",
      attachmentCount: 2,
    });
  });

  it("skips non-user messages and thread-move dividers", () => {
    expect(
      formatStickyUserMessagePreview({
        id: "m4",
        role: "assistant",
        text: "Hello",
      }),
    ).toBeNull();

    expect(
      formatStickyUserMessagePreview({
        id: "thread:import:deadbeef:continue",
        role: "user",
        text: "Continue here",
        linkedSender: { environmentId: "env-1" },
      }),
    ).toBeNull();
  });
});
