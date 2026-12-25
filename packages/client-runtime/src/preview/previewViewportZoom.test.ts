import { describe, expect, it } from "vite-plus/test";

import {
  applyPreviewPan,
  applyPreviewPinch,
  clampPreviewTransform,
  IDENTITY_PREVIEW_TRANSFORM,
  mapClientPointToPreviewPage,
  mapPreviewPagePointToStage,
  previewTransformCss,
  settlePreviewTransform,
} from "./previewViewportZoom.ts";

describe("preview viewport zoom math", () => {
  const portraitStage = { left: 0, top: 0, width: 400, height: 800 };
  const portraitFrame = { width: 800, height: 1600 };
  const landscapeFrame = { width: 1280, height: 720 };

  it("pinches in and out around the midpoint and clamps to [1, maxZoom]", () => {
    // Two fingers centered at (150, 300), distance doubles from 100 to 200 -> 2x zoom anchored at (150, 300).
    const zoomedIn = applyPreviewPinch(
      IDENTITY_PREVIEW_TRANSFORM,
      { x: 100, y: 300 },
      { x: 200, y: 300 },
      { x: 50, y: 300 },
      { x: 250, y: 300 },
      portraitStage,
      portraitFrame,
    );
    expect(zoomedIn.scale).toBeCloseTo(2, 6);
    expect(zoomedIn.translateX).toBeCloseTo(-150, 6);
    expect(zoomedIn.translateY).toBeCloseTo(-300, 6);

    // The stage point under the midpoint (150, 300) remains at screen (150, 300).
    expect(zoomedIn.translateX + 150 * zoomedIn.scale).toBeCloseTo(150, 6);
    expect(zoomedIn.translateY + 300 * zoomedIn.scale).toBeCloseTo(300, 6);

    // Pinching beyond the max zoom clamps cleanly at 5x.
    const clampedMax = applyPreviewPinch(
      zoomedIn,
      { x: 140, y: 300 },
      { x: 160, y: 300 },
      { x: 40, y: 300 },
      { x: 260, y: 300 },
      portraitStage,
      portraitFrame,
    );
    expect(clampedMax.scale).toBe(5);

    // Pinching back below 1x snaps cleanly to identity (1, 0, 0).
    const zoomedOut = applyPreviewPinch(
      zoomedIn,
      { x: 50, y: 300 },
      { x: 250, y: 300 },
      { x: 130, y: 300 },
      { x: 170, y: 300 },
      portraitStage,
      portraitFrame,
    );
    expect(zoomedOut).toEqual(IDENTITY_PREVIEW_TRANSFORM);
    expect(previewTransformCss(zoomedOut)).toBe("none");
  });

  it("supports simultaneous two-finger pan during pinch", () => {
    const zoomed = applyPreviewPinch(
      IDENTITY_PREVIEW_TRANSFORM,
      { x: 150, y: 300 },
      { x: 250, y: 300 },
      { x: 100, y: 300 },
      { x: 300, y: 300 },
      portraitStage,
      portraitFrame,
    );
    // Keep finger distance constant (200px) while shifting midpoint by (+40, -60).
    const panned = applyPreviewPinch(
      zoomed,
      { x: 100, y: 300 },
      { x: 300, y: 300 },
      { x: 140, y: 240 },
      { x: 340, y: 240 },
      portraitStage,
      portraitFrame,
    );
    expect(panned.scale).toBeCloseTo(zoomed.scale, 6);
    expect(panned.translateX).toBeCloseTo(zoomed.translateX + 40, 6);
    expect(panned.translateY).toBeCloseTo(zoomed.translateY - 60, 6);
  });

  it("clamps single-finger pan to bounds for full-bleed and letterboxed frames", () => {
    const fullZoom = { scale: 2, translateX: -100, translateY: -200 };
    expect(applyPreviewPan(fullZoom, 500, 500, portraitStage, portraitFrame)).toEqual({
      scale: 2,
      translateX: 0,
      translateY: 0,
    });
    expect(applyPreviewPan(fullZoom, -1000, -1000, portraitStage, portraitFrame)).toEqual({
      scale: 2,
      translateX: -400,
      translateY: -800,
    });
    expect(
      applyPreviewPan(IDENTITY_PREVIEW_TRANSFORM, 50, 50, portraitStage, portraitFrame),
    ).toEqual(IDENTITY_PREVIEW_TRANSFORM);

    // Letterboxed 16:9 desktop frame inside 400x800 portrait phone:
    // content box is 400x225 centered at top=287.5, bottom=512.5.
    const topLeft = mapPreviewPagePointToStage(
      0,
      0,
      portraitStage,
      landscapeFrame,
      landscapeFrame,
    )!;
    const bottomRight = mapPreviewPagePointToStage(
      landscapeFrame.width,
      landscapeFrame.height,
      portraitStage,
      landscapeFrame,
      landscapeFrame,
    )!;
    expect(topLeft.x).toBeCloseTo(0, 6);
    expect(topLeft.y).toBeCloseTo(287.5, 6);
    expect(bottomRight.x).toBeCloseTo(400, 6);
    expect(bottomRight.y).toBeCloseTo(512.5, 6);

    // At 3x zoom: scaled height is 675 <= 800, so Y stays centered (-800) while X pans freely in [-800, 0].
    const letterboxed3x = clampPreviewTransform(
      { scale: 3, translateX: -250, translateY: 0 },
      portraitStage,
      landscapeFrame,
    );
    expect(letterboxed3x.translateX).toBeCloseTo(-250, 6);
    expect(letterboxed3x.translateY).toBeCloseTo(-800, 6);

    // At 4x zoom: scaled height is 900 > 800, so Y pans cleanly between -1250 (bottom flush) and -1150 (top flush).
    const letterboxed4xTop = clampPreviewTransform(
      { scale: 4, translateX: 0, translateY: 500 },
      portraitStage,
      landscapeFrame,
    );
    expect(letterboxed4xTop.translateY).toBeCloseTo(-1150, 6);
    const letterboxed4xBottom = clampPreviewTransform(
      { scale: 4, translateX: 0, translateY: -5000 },
      portraitStage,
      landscapeFrame,
    );
    expect(letterboxed4xBottom.translateY).toBeCloseTo(-1250, 6);
  });

  it("snaps residual near-1x zoom cleanly back to identity when settling", () => {
    expect(
      settlePreviewTransform(
        { scale: 1.01, translateX: -2, translateY: -3 },
        portraitStage,
        portraitFrame,
      ),
    ).toEqual(IDENTITY_PREVIEW_TRANSFORM);
    const kept = settlePreviewTransform(
      { scale: 1.5, translateX: -50, translateY: -80 },
      portraitStage,
      portraitFrame,
    );
    expect(kept).toEqual({ scale: 1.5, translateX: -50, translateY: -80 });
  });

  it("maps client tap points and agent cursor stage points as exact inverses under zoom and pan", () => {
    const stageRect = { left: 10, top: 44, width: 400, height: 800 };
    const viewport = { width: 1280, height: 720 };
    const transform = clampPreviewTransform(
      { scale: 4, translateX: -320, translateY: -1200 },
      stageRect,
      landscapeFrame,
    );

    // Pick a remote page coordinate and map it to unscaled stage coordinates (as showAgentCursor does).
    const remotePoint = { x: 640, y: 180 };
    const stagePoint = mapPreviewPagePointToStage(
      remotePoint.x,
      remotePoint.y,
      stageRect,
      landscapeFrame,
      viewport,
    )!;
    // Where that stage point appears on screen after CSS translate3d + scale with transform-origin 0 0:
    const screenX = stageRect.left + transform.translateX + stagePoint.x * transform.scale;
    const screenY = stageRect.top + transform.translateY + stagePoint.y * transform.scale;

    const mappedBack = mapClientPointToPreviewPage(
      screenX,
      screenY,
      stageRect,
      landscapeFrame,
      viewport,
      transform,
      false,
    )!;
    expect(mappedBack.x).toBeCloseTo(remotePoint.x, 6);
    expect(mappedBack.y).toBeCloseTo(remotePoint.y, 6);
    expect(mappedBack.scale).toBeCloseTo(viewport.width / (400 * transform.scale), 6);

    // Outside the letterboxed content returns null when clamp is false, and clamps when true.
    expect(
      mapClientPointToPreviewPage(
        stageRect.left + 200,
        stageRect.top + 10,
        stageRect,
        landscapeFrame,
        viewport,
        IDENTITY_PREVIEW_TRANSFORM,
        false,
      ),
    ).toBeNull();
    const clamped = mapClientPointToPreviewPage(
      stageRect.left + 200,
      stageRect.top + 10,
      stageRect,
      landscapeFrame,
      viewport,
      IDENTITY_PREVIEW_TRANSFORM,
      true,
    )!;
    expect(clamped.y).toBe(0);
  });
});
