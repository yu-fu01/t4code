import { describe, expect, it, vi } from "vite-plus/test";

import type { PreviewStreamControl } from "@t3tools/client-runtime/preview/server-browser-stream";
import { start, stop } from "./preview-stream.browser";

class FakeSocket extends EventTarget {
  static readonly OPEN = 1;
  static current: FakeSocket;
  readyState = 1;
  binaryType = "";
  readonly sent: string[] = [];
  constructor(_url: string) {
    super();
    FakeSocket.current = this;
  }
  send(value: string) {
    this.sent.push(value);
  }
  close() {
    this.readyState = 3;
  }
  message(data: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
  control(value: PreviewStreamControl) {
    this.message(JSON.stringify({ type: "control", ...value }));
  }
}

function dispatchTouch(
  target: EventTarget,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  pointerId: number,
  clientX: number,
  clientY: number,
  isPrimary = pointerId === 1,
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX,
    clientY,
  });
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    pointerType: { value: "touch" },
    isPrimary: { value: isPrimary },
  });
  target.dispatchEvent(event);
}

function parseTransform(value: string): { scale: number; translateX: number; translateY: number } {
  if (!value || value === "none") return { scale: 1, translateX: 0, translateY: 0 };
  const match = value.match(
    /^translate3d\((-?[\d.]+)px,\s*(-?[\d.]+)px,\s*0(?:px)?\)\s*scale\(([\d.]+)\)$/,
  );
  if (!match) throw new Error(`Unexpected transform: ${value}`);
  return {
    translateX: Number(match[1]),
    translateY: Number(match[2]),
    scale: Number(match[3]),
  };
}

function setupViewer(controller: PreviewStreamControl["controller"]) {
  vi.useFakeTimers();
  let nextFrame = 1;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    const id = nextFrame++;
    frames.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames.delete(id);
  });
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
      }
      observe() {
        this.callback([], this as unknown as ResizeObserver);
      }
      disconnect() {}
    },
  );
  vi.stubGlobal("ReactNativeWebView", { postMessage() {} });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage() {},
  } as unknown as CanvasRenderingContext2D);

  start({
    access: {
      httpBase: "https://environment.test/api/preview-stream",
      wsBase: "wss://environment.test/api/preview-stream",
      credentials: false,
      query: {},
    },
    threadId: "thread-1",
    tabId: "tab-1",
    interactive: true,
    background: "#000000",
    labels: {
      page: "Browser page",
      pageInput: "Browser page input",
      pictureInPictureNotReady: "Not ready",
      pictureInPictureUnavailable: "Unavailable",
    },
  });

  const container = document.body.querySelector("div")!;
  const stage = container.querySelector<HTMLElement>(".preview-stage")!;
  const canvas = stage.querySelector("canvas")!;
  const agentCursor = stage.querySelector<HTMLElement>(".agent-cursor")!;

  vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 400,
    bottom: 800,
    width: 400,
    height: 800,
    toJSON: () => ({}),
  });
  canvas.width = 800;
  canvas.height = 1600;

  // Trigger initial measure -> connect.
  vi.advanceTimersByTime(0);
  const socket = FakeSocket.current;
  socket.message(JSON.stringify({ type: "viewport", width: 400, height: 800 }));
  socket.control({ canOperate: true, controller, generation: 1, dialog: null });
  socket.sent.length = 0;

  const flushRaf = () => {
    const batch = Array.from(frames.values());
    frames.clear();
    for (const cb of batch) cb(0);
  };

  return { container, stage, canvas, agentCursor, socket, flushRaf };
}

describe("preview stream mobile pinch-zoom and pan", () => {
  it("pinch-zooms and single-finger pans while the agent has control without sending remote input", () => {
    try {
      const { container, stage, agentCursor, socket, flushRaf } = setupViewer("agent");

      // Agent moves cursor to page (200, 400) -> centered in 400x800 stage.
      socket.message(
        JSON.stringify({ type: "pointer", phase: "move", x: 200, y: 400, sequence: 1 }),
      );
      expect(agentCursor.parentElement).toBe(stage);
      expect(agentCursor.style.transform).toBe("translate3d(200px, 400px, 0)");

      // Single-finger drag at 1x while agent controls sends no remote input.
      dispatchTouch(container, "pointerdown", 1, 200, 400);
      dispatchTouch(container, "pointermove", 1, 200, 320);
      dispatchTouch(container, "pointerup", 1, 200, 320);
      flushRaf();
      expect(socket.sent).toEqual([]);
      expect(parseTransform(stage.style.transform)).toEqual({
        scale: 1,
        translateX: 0,
        translateY: 0,
      });

      // Two-finger pinch zoom-in anchored at (200, 400): distance 100 -> 200 = 2x.
      dispatchTouch(container, "pointerdown", 1, 150, 400, true);
      dispatchTouch(container, "pointerdown", 2, 250, 400, false);
      dispatchTouch(container, "pointermove", 1, 100, 400, true);
      dispatchTouch(container, "pointermove", 2, 300, 400, false);
      dispatchTouch(container, "pointerup", 2, 300, 400, false);
      dispatchTouch(container, "pointerup", 1, 100, 400, true);

      const zoomed = parseTransform(stage.style.transform);
      expect(zoomed.scale).toBeCloseTo(2, 5);
      expect(zoomed.translateX).toBeCloseTo(-200, 5);
      expect(zoomed.translateY).toBeCloseTo(-400, 5);

      // Single-finger drag while zoomed pans the stage smoothly, still sending zero remote input.
      dispatchTouch(container, "pointerdown", 3, 200, 400, true);
      dispatchTouch(container, "pointermove", 3, 260, 480, true);
      dispatchTouch(container, "pointerup", 3, 260, 480, true);
      flushRaf();

      const panned = parseTransform(stage.style.transform);
      expect(panned.scale).toBeCloseTo(2, 5);
      expect(panned.translateX).toBeCloseTo(-140, 5);
      expect(panned.translateY).toBeCloseTo(-320, 5);
      expect(socket.sent).toEqual([]);

      // Two-finger pinch zoom-out back to 1x resets translation cleanly.
      dispatchTouch(container, "pointerdown", 4, 100, 400, true);
      dispatchTouch(container, "pointerdown", 5, 300, 400, false);
      dispatchTouch(container, "pointermove", 4, 160, 400, true);
      dispatchTouch(container, "pointermove", 5, 240, 400, false);
      dispatchTouch(container, "pointerup", 5, 240, 400, false);
      dispatchTouch(container, "pointerup", 4, 160, 400, true);
      expect(stage.style.transform).toBe("none");
      expect(socket.sent).toEqual([]);
    } finally {
      stop();
      vi.useRealTimers();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  it("maps taps accurately when zoomed, pans without scrolling, and does not click after pinch", () => {
    try {
      const { container, stage, socket, flushRaf } = setupViewer("you");

      // At 1x zoom, single-finger drag still scrolls the remote page via wheel.
      dispatchTouch(container, "pointerdown", 1, 200, 400, true);
      dispatchTouch(container, "pointermove", 1, 200, 340, true);
      dispatchTouch(container, "pointerup", 1, 200, 340, true);
      flushRaf();
      const firstBatch = socket.sent.map(
        (entry) => JSON.parse(entry) as { type: string; deltaY?: number },
      );
      expect(firstBatch.some((msg) => msg.type === "wheel" && (msg.deltaY ?? 0) > 0)).toBe(true);
      socket.sent.length = 0;

      // Start touch (queues probe), then add second finger for pinch -> cancels tap/probe and zooms 2x at (200, 400).
      dispatchTouch(container, "pointerdown", 10, 150, 400, true);
      dispatchTouch(container, "pointerdown", 11, 250, 400, false);
      dispatchTouch(container, "pointermove", 10, 100, 400, true);
      dispatchTouch(container, "pointermove", 11, 300, 400, false);
      // Lift one finger and drag the remaining finger -> pans smoothly, sends NO click and NO wheel!
      dispatchTouch(container, "pointerup", 11, 300, 400, false);
      dispatchTouch(container, "pointermove", 10, 140, 460, true);
      dispatchTouch(container, "pointerup", 10, 140, 460, true);
      flushRaf();

      const pinchMessages = socket.sent.map((entry) => JSON.parse(entry) as { type: string });
      expect(pinchMessages.some((msg) => msg.type === "mouse" || msg.type === "wheel")).toBe(false);
      const afterPan = parseTransform(stage.style.transform);
      expect(afterPan.scale).toBeCloseTo(2, 5);
      expect(afterPan.translateX).toBeCloseTo(-160, 5);
      expect(afterPan.translateY).toBeCloseTo(-340, 5);

      // Single-finger drag while zoomed pans locally without sending remote wheel events.
      socket.sent.length = 0;
      dispatchTouch(container, "pointerdown", 12, 200, 400, true);
      dispatchTouch(container, "pointermove", 12, 180, 360, true);
      dispatchTouch(container, "pointerup", 12, 180, 360, true);
      flushRaf();
      expect(
        socket.sent
          .map((entry) => JSON.parse(entry) as { type: string })
          .some((msg) => msg.type === "mouse" || msg.type === "wheel"),
      ).toBe(false);
      const pannedAgain = parseTransform(stage.style.transform);
      expect(pannedAgain.translateX).toBeCloseTo(-180, 5);
      expect(pannedAgain.translateY).toBeCloseTo(-380, 5);

      // Tapping at client (220, 420) maps through scale=2, translate=(-180, -380) to page ((220+180)/2, (420+380)/2) = (200, 400).
      socket.sent.length = 0;
      dispatchTouch(container, "pointerdown", 13, 220, 420, true);
      dispatchTouch(container, "pointerup", 13, 220, 420, true);
      const clickEvents = socket.sent
        .map(
          (entry) => JSON.parse(entry) as { type: string; action?: string; x?: number; y?: number },
        )
        .filter((msg) => msg.type === "mouse");
      expect(clickEvents).toHaveLength(3);
      expect(clickEvents[1]).toMatchObject({ action: "down", x: 200, y: 400 });
      expect(clickEvents[2]).toMatchObject({ action: "up", x: 200, y: 400 });

      // Handing control back to agent preserves the user's current zoom & pan state.
      socket.control({ canOperate: true, controller: "agent", generation: 2, dialog: null });
      expect(parseTransform(stage.style.transform)).toEqual(pannedAgain);
    } finally {
      stop();
      vi.useRealTimers();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });
});
