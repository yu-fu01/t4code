import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as DesktopBrowserChannel from "./DesktopBrowserChannel.ts";

it.effect("protects unknown desktop visibility until an explicit hidden report arrives", () =>
  Effect.gen(function* () {
    const input = yield* Queue.unbounded<Uint8Array>();
    yield* Effect.gen(function* () {
      const channel = yield* DesktopBrowserChannel.DesktopBrowserChannel;
      const key = { threadId: "thread-1", tabId: "tab-1" };
      const send = (event: object) =>
        Queue.offer(input, new TextEncoder().encode(`${JSON.stringify(event)}\n`));

      expect(channel.isShown(key)).toBe(true);
      yield* send({ type: "attached", ...key });
      yield* channel.awaitAttached(key, "5 seconds");
      expect(channel.isShown(key)).toBe(true);

      yield* send({ type: "shown", ...key, shown: false });
      yield* send({ type: "recording", ...key, recording: true });
      yield* send({ type: "attached", threadId: key.threadId, tabId: "sentinel-1" });
      yield* channel.awaitAttached({ threadId: key.threadId, tabId: "sentinel-1" }, "5 seconds");
      expect(channel.isShown(key)).toBe(false);
      expect(channel.isRecording(key)).toBe(true);

      const shown = yield* channel.awaitShown(key, "5 seconds").pipe(Effect.forkChild);
      yield* send({ type: "shown", ...key, shown: true });
      expect(yield* Fiber.join(shown)).toBe(true);
      expect(channel.isShown(key)).toBe(true);

      yield* send({ type: "shown", ...key, shown: false });
      yield* send({ type: "detached", ...key });
      yield* send({ type: "attached", threadId: key.threadId, tabId: "sentinel-3" });
      yield* channel.awaitAttached({ threadId: key.threadId, tabId: "sentinel-3" }, "5 seconds");
      expect(channel.isShown(key)).toBe(true);
      expect(channel.isRecording(key)).toBe(false);
    }).pipe(
      Effect.provideServiceEffect(
        DesktopBrowserChannel.DesktopBrowserChannel,
        DesktopBrowserChannel.makeFromInput(Stream.fromQueue(input), () => Effect.void),
      ),
    );
  }),
);

it.effect("tracks displayState events alongside host display availability", () =>
  Effect.gen(function* () {
    const input = yield* Queue.unbounded<Uint8Array>();
    let hostDisplayOn = true;
    yield* Effect.gen(function* () {
      const channel = yield* DesktopBrowserChannel.DesktopBrowserChannel;
      const send = (event: object) =>
        Queue.offer(input, new TextEncoder().encode(`${JSON.stringify(event)}\n`));
      const sync = (tabId: string) =>
        send({ type: "attached", threadId: "thread-1", tabId }).pipe(
          Effect.andThen(channel.awaitAttached({ threadId: "thread-1", tabId }, "5 seconds")),
        );

      expect(yield* channel.canPaint).toBe(true);

      yield* send({ type: "displayState", canPaint: false });
      yield* sync("sentinel-1");
      expect(yield* channel.canPaint).toBe(false);

      yield* send({ type: "displayState", canPaint: true });
      yield* sync("sentinel-2");
      expect(yield* channel.canPaint).toBe(true);

      hostDisplayOn = false;
      expect(yield* channel.canPaint).toBe(false);
    }).pipe(
      Effect.provideServiceEffect(
        DesktopBrowserChannel.DesktopBrowserChannel,
        DesktopBrowserChannel.makeFromInput(
          Stream.fromQueue(input),
          () => Effect.void,
          Effect.sync(() => hostDisplayOn),
        ),
      ),
    );
  }),
);

it.effect(
  "hasActiveLinuxDisplay distinguishes powered displays from DPMS-off and virtual hosts",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t4-drm-test-" });

      // No DRM connectors at all (e.g., Xvfb or container) -> assume paintable.
      expect(yield* DesktopBrowserChannel.hasActiveLinuxDisplay(dir)).toBe(true);

      const edp = path.join(dir, "card1-eDP-1");
      const hdmi = path.join(dir, "card1-HDMI-A-1");
      yield* fs.makeDirectory(edp);
      yield* fs.makeDirectory(hdmi);
      yield* fs.writeFileString(path.join(hdmi, "status"), "disconnected\n");
      yield* fs.writeFileString(path.join(hdmi, "dpms"), "Off\n");

      // Connected monitor with DPMS Off -> cannot paint.
      yield* fs.writeFileString(path.join(edp, "status"), "connected\n");
      yield* fs.writeFileString(path.join(edp, "dpms"), "Off\n");
      expect(yield* DesktopBrowserChannel.hasActiveLinuxDisplay(dir)).toBe(false);

      // Connected monitor with DPMS On -> can paint.
      yield* fs.writeFileString(path.join(edp, "dpms"), "On\n");
      expect(yield* DesktopBrowserChannel.hasActiveLinuxDisplay(dir)).toBe(true);

      // All monitors disconnected -> cannot paint.
      yield* fs.writeFileString(path.join(edp, "status"), "disconnected\n");
      expect(yield* DesktopBrowserChannel.hasActiveLinuxDisplay(dir)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
