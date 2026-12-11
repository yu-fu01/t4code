export const TUNNEL_FRAME_TYPE = {
  HTTP_REQ_HEAD: 0x01,
  HTTP_REQ_BODY: 0x02,
  HTTP_REQ_END: 0x03,
  HTTP_RES_HEAD: 0x04,
  HTTP_RES_BODY: 0x05,
  HTTP_RES_END: 0x06,
  HTTP_RESET: 0x07,
  WS_OPEN: 0x10,
  WS_OPEN_OK: 0x11,
  WS_OPEN_ERR: 0x12,
  WS_DATA_TEXT: 0x13,
  WS_DATA_BIN: 0x14,
  WS_CLOSE: 0x15,
  PING: 0x20,
  PONG: 0x21,
} as const;

export type TunnelFrameType = (typeof TUNNEL_FRAME_TYPE)[keyof typeof TUNNEL_FRAME_TYPE];

export interface TunnelHttpReqHead {
  readonly method: string;
  readonly path: string;
  readonly headers: ReadonlyArray<readonly [string, string]>;
}

export interface TunnelHttpResHead {
  readonly status: number;
  readonly statusText?: string;
  readonly headers: ReadonlyArray<readonly [string, string]>;
}

export interface TunnelHttpReset {
  readonly message: string;
}

export interface TunnelWsOpen {
  readonly path: string;
  readonly headers: ReadonlyArray<readonly [string, string]>;
  readonly protocols?: ReadonlyArray<string>;
}

export interface TunnelWsOpenOk {
  readonly protocol?: string;
}

export interface TunnelWsOpenErr {
  readonly status: number;
  readonly message: string;
}

export interface TunnelWsClose {
  readonly code: number;
  readonly reason: string;
}

export interface TunnelFrame {
  readonly type: TunnelFrameType;
  readonly streamId: number;
  readonly payload: Uint8Array;
}

const FRAME_HEADER_BYTES = 5;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function encodeTunnelFrame(
  type: TunnelFrameType,
  streamId: number,
  payload?: Uint8Array,
): Uint8Array {
  const body = payload ?? new Uint8Array(0);
  const out = new Uint8Array(FRAME_HEADER_BYTES + body.byteLength);
  out[0] = type;
  const view = new DataView(out.buffer, out.byteOffset, FRAME_HEADER_BYTES);
  view.setUint32(1, streamId >>> 0, false);
  if (body.byteLength > 0) {
    out.set(body, FRAME_HEADER_BYTES);
  }
  return out;
}

export function encodeTunnelJsonFrame(
  type: TunnelFrameType,
  streamId: number,
  data: unknown,
): Uint8Array {
  return encodeTunnelFrame(type, streamId, textEncoder.encode(JSON.stringify(data)));
}

export function encodeTunnelTextFrame(
  type: TunnelFrameType,
  streamId: number,
  text: string,
): Uint8Array {
  return encodeTunnelFrame(type, streamId, textEncoder.encode(text));
}

export function decodeTunnelFrame(raw: Uint8Array): TunnelFrame | null {
  if (raw.byteLength < FRAME_HEADER_BYTES) {
    return null;
  }
  const type = raw[0] as TunnelFrameType;
  const view = new DataView(raw.buffer, raw.byteOffset, FRAME_HEADER_BYTES);
  const streamId = view.getUint32(1, false);
  const payload = raw.subarray(FRAME_HEADER_BYTES);
  return { type, streamId, payload };
}

export function decodeTunnelJsonPayload<T>(payload: Uint8Array): T | null {
  try {
    return JSON.parse(textDecoder.decode(payload)) as T;
  } catch {
    return null;
  }
}

export function decodeTunnelTextPayload(payload: Uint8Array): string {
  return textDecoder.decode(payload);
}

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

export function filterTunnelHttpHeaders(
  headers: ReadonlyArray<readonly [string, string]>,
): Array<readonly [string, string]> {
  const result: Array<readonly [string, string]> = [];
  for (const [name, value] of headers) {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || lower === "host") {
      continue;
    }
    result.push([lower, value]);
  }
  return result;
}
