export interface PreviewViewportTransform {
  readonly scale: number;
  readonly translateX: number;
  readonly translateY: number;
}

interface PreviewStageSize {
  readonly width: number;
  readonly height: number;
}

interface PreviewStageRect extends PreviewStageSize {
  readonly left: number;
  readonly top: number;
}

interface PreviewContentBox extends PreviewStageSize {
  readonly left: number;
  readonly top: number;
}

export interface PreviewTouchPoint {
  readonly x: number;
  readonly y: number;
}

interface PreviewPagePoint {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

export const MIN_PREVIEW_ZOOM = 1;
const MAX_PREVIEW_ZOOM = 5;
const PREVIEW_ZOOM_SNAP_TO_ONE = 1.02;
const MIN_PINCH_DISTANCE_PX = 1;

export const IDENTITY_PREVIEW_TRANSFORM: PreviewViewportTransform = {
  scale: MIN_PREVIEW_ZOOM,
  translateX: 0,
  translateY: 0,
};

const clampNumber = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), max);

const normalizeZero = (value: number): number => (Object.is(value, -0) ? 0 : value);

function computePreviewContentBox(
  stage: PreviewStageSize,
  frame: PreviewStageSize | null,
): PreviewContentBox | null {
  if (!(stage.width > 0 && stage.height > 0)) return null;
  if (!frame || !(frame.width > 0 && frame.height > 0)) {
    return { left: 0, top: 0, width: stage.width, height: stage.height };
  }
  const fit = Math.min(stage.width / frame.width, stage.height / frame.height);
  const width = frame.width * fit;
  const height = frame.height * fit;
  return {
    left: (stage.width - width) / 2,
    top: (stage.height - height) / 2,
    width,
    height,
  };
}

function clampAxisTranslate(
  translate: number,
  stageSize: number,
  contentOffset: number,
  contentSize: number,
  scale: number,
): number {
  const scaledContent = contentSize * scale;
  if (scaledContent <= stageSize) {
    return normalizeZero((stageSize * (1 - scale)) / 2);
  }
  const minTranslate = stageSize - (contentOffset + contentSize) * scale;
  const maxTranslate = -contentOffset * scale;
  return normalizeZero(clampNumber(translate, minTranslate, maxTranslate));
}

export function clampPreviewTransform(
  transform: PreviewViewportTransform,
  stage: PreviewStageSize,
  frame: PreviewStageSize | null,
  maxZoom = MAX_PREVIEW_ZOOM,
): PreviewViewportTransform {
  const safeMax = Math.max(MIN_PREVIEW_ZOOM, maxZoom);
  const scale = Number.isFinite(transform.scale)
    ? clampNumber(transform.scale, MIN_PREVIEW_ZOOM, safeMax)
    : MIN_PREVIEW_ZOOM;
  if (scale <= MIN_PREVIEW_ZOOM) return IDENTITY_PREVIEW_TRANSFORM;
  const content = computePreviewContentBox(stage, frame);
  if (!content) return IDENTITY_PREVIEW_TRANSFORM;
  const rawX = Number.isFinite(transform.translateX) ? transform.translateX : 0;
  const rawY = Number.isFinite(transform.translateY) ? transform.translateY : 0;
  return {
    scale,
    translateX: clampAxisTranslate(rawX, stage.width, content.left, content.width, scale),
    translateY: clampAxisTranslate(rawY, stage.height, content.top, content.height, scale),
  };
}

export function applyPreviewPan(
  transform: PreviewViewportTransform,
  deltaX: number,
  deltaY: number,
  stage: PreviewStageSize,
  frame: PreviewStageSize | null,
  maxZoom = MAX_PREVIEW_ZOOM,
): PreviewViewportTransform {
  if (transform.scale <= MIN_PREVIEW_ZOOM) return IDENTITY_PREVIEW_TRANSFORM;
  return clampPreviewTransform(
    {
      scale: transform.scale,
      translateX: transform.translateX + deltaX,
      translateY: transform.translateY + deltaY,
    },
    stage,
    frame,
    maxZoom,
  );
}

export function applyPreviewPinch(
  transform: PreviewViewportTransform,
  prevA: PreviewTouchPoint,
  prevB: PreviewTouchPoint,
  currA: PreviewTouchPoint,
  currB: PreviewTouchPoint,
  stageRect: PreviewStageRect,
  frame: PreviewStageSize | null,
  maxZoom = MAX_PREVIEW_ZOOM,
): PreviewViewportTransform {
  if (!(stageRect.width > 0 && stageRect.height > 0)) return IDENTITY_PREVIEW_TRANSFORM;
  const safeMax = Math.max(MIN_PREVIEW_ZOOM, maxZoom);
  const currentScale = clampNumber(
    Number.isFinite(transform.scale) ? transform.scale : MIN_PREVIEW_ZOOM,
    MIN_PREVIEW_ZOOM,
    safeMax,
  );
  const prevMidX = (prevA.x + prevB.x) / 2 - stageRect.left;
  const prevMidY = (prevA.y + prevB.y) / 2 - stageRect.top;
  const currMidX = (currA.x + currB.x) / 2 - stageRect.left;
  const currMidY = (currA.y + currB.y) / 2 - stageRect.top;
  const prevDistance = Math.hypot(prevB.x - prevA.x, prevB.y - prevA.y);
  const currDistance = Math.hypot(currB.x - currA.x, currB.y - currA.y);
  const nextScale =
    prevDistance >= MIN_PINCH_DISTANCE_PX && currDistance >= MIN_PINCH_DISTANCE_PX
      ? clampNumber(currentScale * (currDistance / prevDistance), MIN_PREVIEW_ZOOM, safeMax)
      : currentScale;
  if (nextScale <= MIN_PREVIEW_ZOOM) return IDENTITY_PREVIEW_TRANSFORM;
  const anchorX = (prevMidX - transform.translateX) / currentScale;
  const anchorY = (prevMidY - transform.translateY) / currentScale;
  return clampPreviewTransform(
    {
      scale: nextScale,
      translateX: currMidX - anchorX * nextScale,
      translateY: currMidY - anchorY * nextScale,
    },
    stageRect,
    frame,
    safeMax,
  );
}

export function settlePreviewTransform(
  transform: PreviewViewportTransform,
  stage: PreviewStageSize,
  frame: PreviewStageSize | null,
  maxZoom = MAX_PREVIEW_ZOOM,
): PreviewViewportTransform {
  if (transform.scale < PREVIEW_ZOOM_SNAP_TO_ONE) return IDENTITY_PREVIEW_TRANSFORM;
  return clampPreviewTransform(transform, stage, frame, maxZoom);
}

export function mapClientPointToPreviewPage(
  clientX: number,
  clientY: number,
  stageRect: PreviewStageRect,
  frame: PreviewStageSize,
  viewport: PreviewStageSize,
  transform: PreviewViewportTransform,
  clamp: boolean,
): PreviewPagePoint | null {
  if (
    !(frame.width > 0 && frame.height > 0) ||
    !(viewport.width > 0 && viewport.height > 0) ||
    !(transform.scale > 0)
  ) {
    return null;
  }
  const content = computePreviewContentBox(stageRect, frame);
  if (!content || !(content.width > 0 && content.height > 0)) return null;
  const stageX = (clientX - stageRect.left - transform.translateX) / transform.scale;
  const stageY = (clientY - stageRect.top - transform.translateY) / transform.scale;
  const x = ((stageX - content.left) * viewport.width) / content.width;
  const y = ((stageY - content.top) * viewport.height) / content.height;
  const inside = x >= 0 && y >= 0 && x <= viewport.width && y <= viewport.height;
  if (!inside && !clamp) return null;
  return {
    x: clampNumber(x, 0, viewport.width),
    y: clampNumber(y, 0, viewport.height),
    scale: viewport.width / (content.width * transform.scale),
  };
}

export function mapPreviewPagePointToStage(
  pageX: number,
  pageY: number,
  stage: PreviewStageSize,
  frame: PreviewStageSize,
  viewport: PreviewStageSize,
): PreviewTouchPoint | null {
  if (!(frame.width > 0 && frame.height > 0) || !(viewport.width > 0 && viewport.height > 0)) {
    return null;
  }
  const content = computePreviewContentBox(stage, frame);
  if (!content || !(content.width > 0 && content.height > 0)) return null;
  return {
    x: content.left + (pageX * content.width) / viewport.width,
    y: content.top + (pageY * content.height) / viewport.height,
  };
}

export function previewTransformCss(transform: PreviewViewportTransform): string {
  if (
    transform.scale === MIN_PREVIEW_ZOOM &&
    transform.translateX === 0 &&
    transform.translateY === 0
  ) {
    return "none";
  }
  return `translate3d(${transform.translateX}px, ${transform.translateY}px, 0) scale(${transform.scale})`;
}
