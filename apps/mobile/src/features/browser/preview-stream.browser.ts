import {
  applyPreviewPan,
  applyPreviewPinch,
  clampPreviewTransform,
  IDENTITY_PREVIEW_TRANSFORM,
  mapClientPointToPreviewPage,
  mapPreviewPagePointToStage,
  MIN_PREVIEW_ZOOM,
  previewTransformCss,
  settlePreviewTransform,
  type PreviewTouchPoint,
  type PreviewViewportTransform,
} from "@t3tools/client-runtime/preview/preview-viewport-zoom";
import {
  createPreviewFramePainter,
  createPreviewStreamClient,
  previewStreamModifiers,
  type PreviewStreamClient,
  type PreviewStreamControl,
  type PreviewStreamInput,
  type PreviewStreamPointer,
  type PreviewStreamViewport,
} from "@t3tools/client-runtime/preview/server-browser-stream";

import type { PreviewStreamConfiguration, PreviewStreamMessage } from "./preview-stream-document";

declare global {
  interface Window {
    ReactNativeWebView: { postMessage: (message: string) => void };
  }
}

interface PresentationVideo extends HTMLVideoElement {
  webkitSetPresentationMode?: (mode: "inline" | "picture-in-picture") => void;
  webkitPresentationMode?: string;
}

type WheelInput = Extract<PreviewStreamInput, { type: "wheel" }>;
type MouseInput = Extract<PreviewStreamInput, { type: "mouse" }>;
const mouseButton = (button: number): MouseInput["button"] =>
  button === 0 ? "left" : button === 1 ? "middle" : button === 2 ? "right" : "none";

const RESIZE_DEBOUNCE_MS = 150;
const TAP_SLOP_PX = 8;
const MULTI_CLICK_MS = 500;
const MULTI_CLICK_SLOP_PX = 4;
const WHEEL_LINE_PX = 16;
const SCROLL_REPORT_PX = 24;
const MAX_PIXEL_RATIO = 2;
// Reuse nearby probe answers so a repeat tap opens the keyboard without waiting on the server.
const PROBE_REUSE_PX = 24;
const PROBE_REUSE_MS = 10_000;
// A sentinel makes backspace fire input; Gboard keydown supplies only keyCode 229.
const SENTINEL = "\u200b";
const AGENT_CURSOR_ACTIVE_MS = 700;
const AGENT_CURSOR_SVG =
  '<svg width="20" height="20" viewBox="0 0 24 24" fill="#fff" stroke="#3b82f6" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z"/></svg>';

interface Viewer {
  readonly stop: () => void;
  readonly command: (input: PreviewStreamInput) => void;
  readonly togglePictureInPicture: () => void;
}

let activeViewer: Viewer | null = null;

export function stop() {
  activeViewer?.stop();
  activeViewer = null;
}

export function command(input: PreviewStreamInput) {
  activeViewer?.command(input);
}

export function pictureInPicture() {
  activeViewer?.togglePictureInPicture();
}

export function start(configuration: PreviewStreamConfiguration) {
  stop();
  const post = (message: PreviewStreamMessage) => {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- The native WebView bridge takes one string.
    window.ReactNativeWebView.postMessage(JSON.stringify(message));
  };
  const { interactive } = configuration;
  document.body.style.background = configuration.background;
  const container = document.createElement("div");
  const stage = document.createElement("div");
  stage.className = "preview-stage";
  const canvas = document.createElement("canvas");
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", configuration.labels.page);
  const agentCursor = document.createElement("div");
  agentCursor.className = "agent-cursor";
  agentCursor.setAttribute("aria-hidden", "true");
  agentCursor.innerHTML = AGENT_CURSOR_SVG;
  stage.append(canvas, agentCursor);
  container.append(stage);
  const input = document.createElement("textarea");
  input.setAttribute("aria-label", configuration.labels.pageInput);
  input.autocapitalize = "off";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("autocorrect", "off");
  input.disabled = true;
  document.body.replaceChildren(container, ...(interactive ? [input] : []));

  let stopped = false;
  let streaming = false;
  let viewport: PreviewStreamViewport | null = null;
  let size: { width: number; height: number } | null = null;
  let cap: { width: number; height: number } | null = null;
  let client: PreviewStreamClient | null = null;
  let control: PreviewStreamControl | null = null;
  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  let wheelFrame: number | null = null;
  let pendingWheel: WheelInput | null = null;
  let mouseFrame: number | null = null;
  let pendingMouse: MouseInput | null = null;
  let mouseButtons = 0;
  const mouseClicks = { left: 1, middle: 1, right: 1, none: 1 };
  let probe: {
    readonly x: number;
    readonly y: number;
    readonly clientX: number;
    readonly clientY: number;
    editable: boolean | null;
    end: "touching" | "acted" | "late" | "panned";
  } | null = null;
  let probeCache: {
    readonly clientX: number;
    readonly clientY: number;
    readonly editable: boolean;
    readonly time: number;
  } | null = null;
  let keySent = false;
  let transform: PreviewViewportTransform = IDENTITY_PREVIEW_TRANSFORM;
  let paintedFrame: { readonly width: number; readonly height: number } | null = null;
  const activeTouches = new Map<number, PreviewTouchPoint>();
  let pinch: {
    idA: number;
    idB: number;
    prevA: PreviewTouchPoint;
    prevB: PreviewTouchPoint;
  } | null = null;
  let touch: {
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    mode: "pending" | "pan" | "scroll";
    startedWithControl: boolean;
    readonly startedInPage: boolean;
  } | null = null;
  let lastTap: {
    time: number;
    x: number;
    y: number;
    count: number;
    button: MouseInput["button"];
  } | null = null;

  const currentFrameSize = () =>
    canvas.width > 0 && canvas.height > 0 ? { width: canvas.width, height: canvas.height } : null;
  const applyTransform = (next: PreviewViewportTransform) => {
    if (
      transform.scale === next.scale &&
      transform.translateX === next.translateX &&
      transform.translateY === next.translateY
    ) {
      return;
    }
    transform = next;
    stage.style.transform = previewTransformCss(next);
  };
  const reclampTransform = () => {
    if (transform.scale <= MIN_PREVIEW_ZOOM) return;
    applyTransform(
      clampPreviewTransform(transform, container.getBoundingClientRect(), currentFrameSize()),
    );
  };

  const reportStatus = (status: "connecting" | "streaming") => {
    streaming = status === "streaming";
    post({ type: "status", status });
  };
  const painter = createPreviewFramePainter(canvas, () => {
    if (!streaming && !stopped) reportStatus("streaming");
    if (
      canvas.width > 0 &&
      canvas.height > 0 &&
      (paintedFrame?.width !== canvas.width || paintedFrame.height !== canvas.height)
    ) {
      paintedFrame = { width: canvas.width, height: canvas.height };
      reclampTransform();
    }
    sendPictureInPictureFrame();
  });
  const send = (message: PreviewStreamInput) => client?.send(message) ?? false;
  const clearInput = () => {
    if (wheelFrame !== null) cancelAnimationFrame(wheelFrame);
    if (mouseFrame !== null) cancelAnimationFrame(mouseFrame);
    wheelFrame = mouseFrame = null;
    pendingWheel = pendingMouse = null;
    mouseButtons = 0;
    Object.assign(mouseClicks, { left: 1, middle: 1, right: 1, none: 1 });
    probe = probeCache = lastTap = null;
    if (touch?.mode === "scroll") touch.mode = "pan";
    keySent = false;
    input.value = SENTINEL;
    input.disabled = true;
    input.blur();
  };

  const connect = () => {
    if (client) reportStatus("connecting");
    client?.stop();
    control = null;
    clearInput();
    if (!cap || stopped) return;
    const next = createPreviewStreamClient(
      {
        access: configuration.access,
        threadId: configuration.threadId,
        tabId: configuration.tabId,
        maxWidth: cap.width,
        maxHeight: cap.height,
        interactive,
      },
      {
        onFrame: (jpeg) => painter.paint(jpeg),
        onPointer: showAgentCursor,
        onClipboard: (text) => post({ type: "clipboard", text }),
        onDownload: (download) => post({ type: "download", ...download }),
        onFileChooser: (chooser) => post({ type: "fileChooser", chooser }),
        onSelectMenu: (menu) => post({ type: "selectMenu", menu }),
        onViewport: (page) => {
          if (viewport?.width === page.width && viewport.height === page.height) return;
          viewport = page;
          post({ type: "viewport", width: page.width, height: page.height });
        },
        onProbe: (result) => {
          if (control?.controller !== "you") return;
          const current = probe;
          if (!current || current.x !== result.x || current.y !== result.y) return;
          probeCache = {
            clientX: current.clientX,
            clientY: current.clientY,
            editable: result.editable,
            time: performance.now(),
          };
          if (current.end === "touching") {
            current.editable = result.editable;
            return;
          }
          probe = null;
          if (current.end === "panned") return;
          if (current.end === "acted" && current.editable === result.editable) return;
          if (result.editable) input.focus({ preventScroll: true });
          else input.blur();
        },
        onControl: (nextControl) => {
          const previous = control;
          control = nextControl;
          // An HTTP challenge can pause the page before it draws the first frame.
          if (nextControl.dialog?.type === "auth" && !streaming && !stopped)
            reportStatus("streaming");
          post({ type: "control", ...nextControl });
          if (nextControl.controller === "you") agentCursor.style.opacity = "0";
          if (nextControl.controller !== "you") clearInput();
          else {
            input.disabled = !interactive;
            if (interactive && size && previous?.controller !== "you")
              next.send({ type: "resize", ...size });
          }
        },
        onConnectedChange: (connected) => {
          if (!connected) {
            control = null;
            clearInput();
            if (streaming) reportStatus("connecting");
            return;
          }
        },
        onUnauthorized: () => post({ type: "unauthorized" }),
        onGone: () => post({ type: "gone" }),
        onHostSetup: (setup) => post({ type: "hostSetup", ...setup }),
        onUnavailable: (reason) => post({ type: "status", status: "error", detail: reason }),
      },
    );
    client = next;
  };

  const measure = () => {
    resizeTimer = null;
    const rect = container.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    const next = { width: Math.round(rect.width), height: Math.round(rect.height) };
    if (size?.width === next.width && size.height === next.height) return;
    size = next;
    if (interactive) send({ type: "resize", ...next });
    const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
    const side = Math.max(next.width, next.height);
    const width = Math.round((interactive ? next.width : side) * ratio);
    const height = Math.round((interactive ? next.height : side) * ratio);
    if (cap && cap.width >= width && cap.height >= height) return;
    cap = { width: Math.max(width, cap?.width ?? 0), height: Math.max(height, cap?.height ?? 0) };
    // Reconnecting makes this a new viewer and drops the control it holds; older servers need it.
    if (!client?.setFrameCap(cap.width, cap.height)) connect();
  };
  const observer = new ResizeObserver(() => {
    reclampTransform();
    if (resizeTimer !== null) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(measure, size === null ? 0 : RESIZE_DEBOUNCE_MS);
  });
  observer.observe(container);

  // iOS keeps its layout viewport under the keyboard; resize to the visual viewport.
  const visualViewport = window.visualViewport;
  const followVisualViewport = () => {
    if (!visualViewport) return;
    container.style.top = `${visualViewport.offsetTop}px`;
    container.style.height = `${visualViewport.height}px`;
    reclampTransform();
  };
  if (interactive) {
    visualViewport?.addEventListener("resize", followVisualViewport);
    visualViewport?.addEventListener("scroll", followVisualViewport);
  }

  let agentCursorTimer: ReturnType<typeof setTimeout> | null = null;
  const showAgentCursor = (pointer: PreviewStreamPointer) => {
    if (!viewport || canvas.width === 0 || canvas.height === 0 || control?.controller === "you")
      return;
    const rect = container.getBoundingClientRect();
    const point = mapPreviewPagePointToStage(
      pointer.x,
      pointer.y,
      { width: rect.width || canvas.clientWidth, height: rect.height || canvas.clientHeight },
      { width: canvas.width, height: canvas.height },
      viewport,
    );
    if (!point) return;
    agentCursor.style.transform = `translate3d(${point.x}px, ${point.y}px, 0)`;
    agentCursor.style.opacity = "1";
    if (pointer.phase === "click") {
      agentCursor.querySelector(".ping")?.remove();
      const ping = document.createElement("span");
      ping.className = "ping";
      agentCursor.prepend(ping);
    }
    if (agentCursorTimer !== null) clearTimeout(agentCursorTimer);
    agentCursorTimer = setTimeout(() => {
      agentCursor.style.opacity = control?.controller === "agent" ? "0.35" : "0";
    }, AGENT_CURSOR_ACTIVE_MS);
  };

  const pagePoint = (clientX: number, clientY: number, clamp: boolean) => {
    if (!viewport || canvas.width === 0 || canvas.height === 0 || control?.controller !== "you")
      return null;
    return mapClientPointToPreviewPage(
      clientX,
      clientY,
      container.getBoundingClientRect(),
      { width: canvas.width, height: canvas.height },
      viewport,
      transform,
      clamp,
    );
  };

  let scrolled = 0;
  const flushWheel = () => {
    if (wheelFrame !== null) cancelAnimationFrame(wheelFrame);
    wheelFrame = null;
    const wheel = pendingWheel;
    pendingWheel = null;
    if (!wheel) return;
    send(wheel);
    // The app shrinks its bar while the page scrolls down, so it only needs the direction.
    scrolled =
      Math.sign(scrolled) === Math.sign(wheel.deltaY) ? scrolled + wheel.deltaY : wheel.deltaY;
    if (Math.abs(scrolled) < SCROLL_REPORT_PX) return;
    post({ type: "scroll", direction: scrolled > 0 ? "down" : "up" });
    scrolled = 0;
  };
  const queueWheel = (point: { x: number; y: number }, deltaX: number, deltaY: number) => {
    pendingWheel = {
      type: "wheel",
      x: point.x,
      y: point.y,
      deltaX: (pendingWheel?.deltaX ?? 0) + deltaX,
      deltaY: (pendingWheel?.deltaY ?? 0) + deltaY,
      modifiers: 0,
    };
    wheelFrame ??= requestAnimationFrame(flushWheel);
  };

  const flushMouse = () => {
    if (mouseFrame !== null) cancelAnimationFrame(mouseFrame);
    mouseFrame = null;
    if (pendingMouse) send(pendingMouse);
    pendingMouse = null;
  };
  const countClick = (event: PointerEvent, button: MouseInput["button"]) => {
    const last = lastTap;
    const count =
      last &&
      last.button === button &&
      event.timeStamp - last.time < MULTI_CLICK_MS &&
      Math.hypot(event.clientX - last.x, event.clientY - last.y) < MULTI_CLICK_SLOP_PX
        ? last.count + 1
        : 1;
    lastTap = { time: event.timeStamp, x: event.clientX, y: event.clientY, count, button };
    return count;
  };
  const mouseInput = (
    event: PointerEvent,
    point: { x: number; y: number },
    action: MouseInput["action"],
    button: MouseInput["button"],
    buttons = event.buttons,
    clickCount = mouseClicks[button],
  ): MouseInput => ({
    type: "mouse",
    action,
    x: point.x,
    y: point.y,
    button,
    buttons,
    clickCount,
    modifiers: previewStreamModifiers(event),
  });
  const capturePointer = (pointerId: number) => {
    try {
      container.setPointerCapture?.(pointerId);
    } catch {}
  };
  const startPinchFromActiveTouches = () => {
    const entries = [...activeTouches.entries()];
    const first = entries[0];
    const second = entries[1];
    if (!first || !second) {
      pinch = null;
      return;
    }
    pinch = {
      idA: first[0],
      idB: second[0],
      prevA: first[1],
      prevB: second[1],
    };
  };
  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType !== "touch") {
      if (control?.controller !== "you" || !event.isPrimary) return;
      event.preventDefault();
      const point = pagePoint(event.clientX, event.clientY, false);
      if (!point) return;
      capturePointer(event.pointerId);
      input.focus({ preventScroll: true });
      flushMouse();
      flushWheel();
      mouseButtons = event.buttons & 7;
      const button = mouseButton(event.button);
      mouseClicks[button] = countClick(event, button);
      send(mouseInput(event, point, "down", button));
      return;
    }
    event.preventDefault();
    capturePointer(event.pointerId);
    activeTouches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (activeTouches.size === 1) {
      const hasControl = control?.controller === "you";
      const point = pagePoint(event.clientX, event.clientY, false);
      touch = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        mode: "pending",
        startedWithControl: hasControl,
        startedInPage: point !== null,
      };
      if (!hasControl || !point) {
        probe = null;
        return;
      }
      const cached = probeCache;
      const reuse =
        cached !== null &&
        performance.now() - cached.time < PROBE_REUSE_MS &&
        Math.hypot(event.clientX - cached.clientX, event.clientY - cached.clientY) <=
          PROBE_REUSE_PX;
      probe = {
        x: point.x,
        y: point.y,
        clientX: event.clientX,
        clientY: event.clientY,
        editable: reuse ? cached.editable : null,
        end: "touching",
      };
      send({ type: "probe", x: point.x, y: point.y });
      return;
    }
    // Entering a multi-touch pinch: cancel any pending tap or queued remote wheel.
    if (probe) probe.end = "panned";
    touch = null;
    if (wheelFrame !== null) cancelAnimationFrame(wheelFrame);
    wheelFrame = null;
    pendingWheel = null;
    if (!pinch) startPinchFromActiveTouches();
  };
  const onPointerMove = (event: PointerEvent) => {
    if (event.pointerType !== "touch") {
      if (control?.controller !== "you") return;
      const point = pagePoint(event.clientX, event.clientY, mouseButtons !== 0);
      if (!point) return;
      // Chorded presses and releases arrive as pointermove while another button is held.
      const changed = mouseButtons ^ (event.buttons & 7);
      if (mouseButtons !== 0 && changed !== 0) {
        flushMouse();
        flushWheel();
        for (const bit of [1, 2, 4]) {
          if (!(changed & bit)) continue;
          const button = bit === 1 ? "left" : bit === 2 ? "right" : "middle";
          const down = (event.buttons & bit) !== 0;
          mouseButtons ^= bit;
          if (down) mouseClicks[button] = countClick(event, button);
          send(mouseInput(event, point, down ? "down" : "up", button, mouseButtons));
        }
      }
      const button =
        mouseButtons & 1
          ? "left"
          : mouseButtons & 2
            ? "right"
            : mouseButtons & 4
              ? "middle"
              : "none";
      pendingMouse = mouseInput(event, point, "move", button, event.buttons, 0);
      mouseFrame ??= requestAnimationFrame(flushMouse);
      return;
    }
    if (!activeTouches.has(event.pointerId)) return;
    activeTouches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinch) {
      const currA = activeTouches.get(pinch.idA);
      const currB = activeTouches.get(pinch.idB);
      if (!currA || !currB) return;
      applyTransform(
        applyPreviewPinch(
          transform,
          pinch.prevA,
          pinch.prevB,
          currA,
          currB,
          container.getBoundingClientRect(),
          currentFrameSize(),
        ),
      );
      pinch.prevA = currA;
      pinch.prevB = currB;
      return;
    }
    if (!touch || touch.pointerId !== event.pointerId) return;
    if (touch.mode === "pending") {
      if (Math.hypot(event.clientX - touch.startX, event.clientY - touch.startY) < TAP_SLOP_PX) {
        return;
      }
      if (probe) probe.end = "panned";
      touch.mode =
        transform.scale > MIN_PREVIEW_ZOOM
          ? "pan"
          : control?.controller === "you"
            ? "scroll"
            : "pan";
    }
    if (touch.mode === "pan") {
      if (transform.scale > MIN_PREVIEW_ZOOM) {
        applyTransform(
          applyPreviewPan(
            transform,
            event.clientX - touch.lastX,
            event.clientY - touch.lastY,
            container.getBoundingClientRect(),
            currentFrameSize(),
          ),
        );
      }
      touch.lastX = event.clientX;
      touch.lastY = event.clientY;
      return;
    }
    if (control?.controller === "you") {
      const point = pagePoint(event.clientX, event.clientY, true);
      if (point) {
        queueWheel(
          point,
          (touch.lastX - event.clientX) * point.scale,
          (touch.lastY - event.clientY) * point.scale,
        );
      }
    }
    touch.lastX = event.clientX;
    touch.lastY = event.clientY;
  };
  const releaseMouse = (event: PointerEvent, cancelled: boolean) => {
    let buttons = mouseButtons;
    if (buttons === 0) return;
    mouseButtons = cancelled ? 0 : event.buttons & 7;
    flushMouse();
    flushWheel();
    const point = pagePoint(event.clientX, event.clientY, true);
    if (!point) return;
    for (const bit of [1, 2, 4]) {
      if (!(buttons & bit) || (mouseButtons & bit) !== 0) continue;
      buttons &= ~bit;
      const button = bit === 1 ? "left" : bit === 2 ? "right" : "middle";
      send(mouseInput(event, point, "up", button, buttons));
    }
  };
  const onPointerEnd = (event: PointerEvent) => {
    const cancelled = event.type === "pointercancel";
    if (event.pointerType !== "touch") {
      releaseMouse(event, cancelled);
      return;
    }
    if (!activeTouches.has(event.pointerId)) return;
    activeTouches.delete(event.pointerId);
    if (pinch) {
      if (activeTouches.size >= 2) {
        if (event.pointerId === pinch.idA || event.pointerId === pinch.idB) {
          startPinchFromActiveTouches();
        }
        return;
      }
      pinch = null;
      const remaining = activeTouches.entries().next().value;
      if (remaining) {
        // Keep the remaining finger panning smoothly without triggering a tap or remote scroll.
        touch = {
          pointerId: remaining[0],
          startX: remaining[1].x,
          startY: remaining[1].y,
          lastX: remaining[1].x,
          lastY: remaining[1].y,
          mode: "pan",
          startedWithControl: false,
          startedInPage: false,
        };
        return;
      }
      touch = null;
      applyTransform(
        settlePreviewTransform(transform, container.getBoundingClientRect(), currentFrameSize()),
      );
      return;
    }
    const ended = touch;
    if (!ended || ended.pointerId !== event.pointerId) return;
    touch = null;
    if (activeTouches.size === 0) {
      applyTransform(
        settlePreviewTransform(transform, container.getBoundingClientRect(), currentFrameSize()),
      );
    }
    const answered = probe;
    // A release can land past the slop with no pointermove before it.
    const moved =
      Math.hypot(event.clientX - ended.startX, event.clientY - ended.startY) >= TAP_SLOP_PX;
    if (
      cancelled ||
      ended.mode !== "pending" ||
      moved ||
      !ended.startedInPage ||
      !ended.startedWithControl ||
      control?.controller !== "you"
    ) {
      if (answered) answered.end = "panned";
      return;
    }
    const point = pagePoint(event.clientX, event.clientY, false);
    if (!point) return;
    if (answered?.editable === true) input.focus({ preventScroll: true });
    else if (answered?.editable === false) input.blur();
    if (answered) answered.end = answered.editable === null ? "late" : "acted";
    flushWheel();
    const clickCount = countClick(event, "left");
    const at = { x: point.x, y: point.y, modifiers: 0 };
    send({ type: "mouse", action: "move", ...at, button: "none", buttons: 0, clickCount: 0 });
    send({ type: "mouse", action: "down", ...at, button: "left", buttons: 1, clickCount });
    send({ type: "mouse", action: "up", ...at, button: "left", buttons: 0, clickCount });
  };
  const onWheel = (event: WheelEvent) => {
    const point = pagePoint(event.clientX, event.clientY, false);
    if (!point) return;
    event.preventDefault();
    const unit =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? WHEEL_LINE_PX
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? (viewport?.height ?? 0)
          : 1;
    queueWheel(point, event.deltaX * unit, event.deltaY * unit);
  };
  const preventDefault = (event: Event) => event.preventDefault();

  const onKey = (action: "down" | "up", event: KeyboardEvent) => {
    if (control?.controller !== "you") return;
    if (
      event.isComposing ||
      event.keyCode === 229 ||
      event.key === "Process" ||
      event.key === "Unidentified"
    ) {
      return;
    }
    const shortcut = event.ctrlKey || event.metaKey;
    if (shortcut && event.key.toLowerCase() === "v") return;
    if (event.shiftKey && event.key === "Insert") return;
    // Enter carries "\r" like Puppeteer's key table, so forms submit and textareas break lines.
    const text = shortcut
      ? undefined
      : [...event.key].length === 1
        ? event.key
        : event.key === "Enter"
          ? "\r"
          : undefined;
    send({
      type: "key",
      action,
      key: event.key,
      code: event.code,
      keyCode: event.keyCode,
      ...(action === "down" && text !== undefined ? { text } : {}),
      modifiers: previewStreamModifiers(event),
    });
    // Some Android keyboards edit the textarea even when keydown is prevented.
    keySent =
      action === "down" &&
      !shortcut &&
      (text !== undefined || event.key === "Backspace" || event.key === "Delete");
    if (!shortcut) event.preventDefault();
  };
  const resetInput = () => {
    input.value = SENTINEL;
    input.setSelectionRange(SENTINEL.length, SENTINEL.length);
  };
  const pressKey = (key: "Backspace" | "Delete", keyCode: number) => {
    for (const action of ["down", "up"] as const) {
      send({ type: "key", action, key, code: key, keyCode, modifiers: 0 });
    }
  };
  const onInput = (event: Event) => {
    if (event instanceof InputEvent && event.isComposing) return;
    const inputType = event instanceof InputEvent ? event.inputType : "";
    if (keySent) keySent = false;
    else if (inputType === "deleteContentBackward") pressKey("Backspace", 8);
    else if (inputType === "deleteContentForward") pressKey("Delete", 46);
    else {
      const value = input.value;
      const text = value.startsWith(SENTINEL) ? value.slice(SENTINEL.length) : value;
      if (text) send({ type: "text", text });
    }
    resetInput();
  };
  const onCompositionEnd = (event: CompositionEvent) => {
    const text = event.data.startsWith(SENTINEL) ? event.data.slice(SENTINEL.length) : event.data;
    if (text) send({ type: "text", text });
    resetInput();
  };
  const onBlur = () => {
    probe = null;
    activeTouches.clear();
    pinch = null;
    touch = null;
    applyTransform(
      settlePreviewTransform(transform, container.getBoundingClientRect(), currentFrameSize()),
    );
  };

  if (interactive) {
    window.addEventListener("blur", onBlur);
    container.addEventListener("pointerdown", onPointerDown);
    container.addEventListener("pointermove", onPointerMove);
    container.addEventListener("pointerup", onPointerEnd);
    container.addEventListener("pointercancel", onPointerEnd);
    container.addEventListener("wheel", onWheel, { passive: false });
    container.addEventListener("mousedown", preventDefault);
    container.addEventListener("contextmenu", preventDefault);
    container.addEventListener("gesturestart", preventDefault);
    input.addEventListener("keydown", (event) => onKey("down", event));
    input.addEventListener("keyup", (event) => onKey("up", event));
    input.addEventListener("input", onInput);
    input.addEventListener("compositionend", onCompositionEnd);
    input.addEventListener("focus", resetInput);
    // Copying the input would put its sentinel on this device's clipboard.
    input.addEventListener("copy", preventDefault);
    input.addEventListener("cut", preventDefault);
    resetInput();
  }

  // WebKit reports no support on a video that has not loaded yet; check the prototype.
  const videoPrototype: PresentationVideo = HTMLVideoElement.prototype;
  const pictureInPictureSupported =
    interactive &&
    typeof canvas.captureStream === "function" &&
    typeof CanvasCaptureMediaStreamTrack === "function" &&
    ((document.pictureInPictureEnabled === true &&
      typeof videoPrototype.requestPictureInPicture === "function") ||
      typeof videoPrototype.webkitSetPresentationMode === "function");
  // WebKit revokes activation after return; start picture in picture before awaiting. Prepare paused video before the tap.
  let video: PresentationVideo | null = null;
  let track: CanvasCaptureMediaStreamTrack | null = null;
  const pictureInPictureActive = () =>
    video !== null &&
    (document.pictureInPictureElement === video ||
      video.webkitPresentationMode === "picture-in-picture");
  const reportPictureInPicture = (detail?: string) =>
    post({
      type: "pictureInPicture",
      supported: pictureInPictureSupported,
      active: pictureInPictureActive(),
      ...(detail ? { detail } : {}),
    });
  // Called after each paint. A frame drawn before the player attached is lost, so retry.
  const sendPictureInPictureFrame = () => {
    if (video && (video.readyState === HTMLMediaElement.HAVE_NOTHING || pictureInPictureActive())) {
      track?.requestFrame();
    }
  };
  if (pictureInPictureSupported) {
    const stream = canvas.captureStream(0);
    const [captured] = stream.getVideoTracks();
    const element: PresentationVideo = document.createElement("video");
    element.muted = true;
    element.playsInline = true;
    // Under the canvas at full size: WebKit pauses muted video it considers off screen.
    element.srcObject = stream;
    for (const name of [
      "enterpictureinpicture",
      "leavepictureinpicture",
      "webkitpresentationmodechanged",
    ]) {
      element.addEventListener(name, () => {
        if (!pictureInPictureActive()) element.pause();
        reportPictureInPicture();
      });
    }
    container.prepend(element);
    canvas.style.background = configuration.background;
    video = element;
    track = captured instanceof CanvasCaptureMediaStreamTrack ? captured : null;
  }
  const togglePictureInPicture = () => {
    const element = video;
    if (!element) return;
    if (pictureInPictureActive()) {
      if (document.pictureInPictureElement) void document.exitPictureInPicture().catch(() => {});
      else element.webkitSetPresentationMode?.("inline");
      return;
    }
    if (element.readyState === HTMLMediaElement.HAVE_NOTHING) {
      reportPictureInPicture(configuration.labels.pictureInPictureNotReady);
      return;
    }
    // The page may have changed since the video's last frame. WebKit captures only on a draw.
    track?.requestFrame();
    canvas.getContext("2d")?.drawImage(canvas, 0, 0);
    const fail = (error: unknown) => {
      element.pause();
      reportPictureInPicture(
        error instanceof Error ? error.message : configuration.labels.pictureInPictureUnavailable,
      );
    };
    if (document.pictureInPictureEnabled) {
      const entering = element.requestPictureInPicture();
      void Promise.all([entering, element.play()]).catch(fail);
    } else {
      element.webkitSetPresentationMode?.("picture-in-picture");
      void element.play().catch(fail);
    }
  };

  activeViewer = {
    stop: () => {
      stopped = true;
      observer.disconnect();
      window.removeEventListener("blur", onBlur);
      visualViewport?.removeEventListener("resize", followVisualViewport);
      visualViewport?.removeEventListener("scroll", followVisualViewport);
      if (resizeTimer !== null) clearTimeout(resizeTimer);
      if (wheelFrame !== null) cancelAnimationFrame(wheelFrame);
      if (mouseFrame !== null) cancelAnimationFrame(mouseFrame);
      if (agentCursorTimer !== null) clearTimeout(agentCursorTimer);
      activeTouches.clear();
      pinch = null;
      touch = null;
      applyTransform(IDENTITY_PREVIEW_TRANSFORM);
      painter.stop();
      client?.stop();
      client = null;
      track?.stop();
      if (video) video.srcObject = null;
    },
    command: (message) => {
      probe = null;
      send(message);
    },
    togglePictureInPicture,
  };
  window.addEventListener("pagehide", stop, { once: true });
  reportStatus("connecting");
  if (interactive) reportPictureInPicture();
}
