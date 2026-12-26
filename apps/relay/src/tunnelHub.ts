// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers, effecttsgo/extends-native-error -- Self-hosted relay/auth module runs directly on standard Node/Web APIs outside Effect runtime.
import type * as NodeHttp from "node:http";
import type * as NodeWS from "@effect/platform-node/NodeWS";
import {
  decodeTunnelFrame,
  decodeTunnelJsonPayload,
  decodeTunnelTextPayload,
  encodeTunnelFrame,
  encodeTunnelJsonFrame,
  encodeTunnelTextFrame,
  filterTunnelHttpHeaders,
  TUNNEL_FRAME_TYPE,
  type TunnelHttpResHead,
  type TunnelHttpReset,
  type TunnelWsClose,
  type TunnelWsOpenErr,
  type TunnelWsOpenOk,
} from "@t3tools/shared/relayTunnelProtocol";

interface PendingHttpStream {
  readonly kind: "http";
  readonly onHead: (head: TunnelHttpResHead) => void;
  readonly onBody: (chunk: Uint8Array) => void;
  readonly onEnd: () => void;
  readonly onReset: (message: string) => void;
}

interface PendingWsStream {
  readonly kind: "ws";
  readonly onOpenOk: (info: TunnelWsOpenOk) => void;
  readonly onOpenErr: (err: TunnelWsOpenErr) => void;
  readonly onDataText: (text: string) => void;
  readonly onDataBin: (data: Uint8Array) => void;
  readonly onClose: (info: TunnelWsClose) => void;
}

type ActiveStream = PendingHttpStream | PendingWsStream;

const PING_INTERVAL_MS = 25_000;
const PONG_TIMEOUT_MS = 15_000;

class EnvironmentTunnelSession {
  readonly environmentId: string;
  readonly userId: string;
  readonly connectedAt: string;
  private readonly socket: NodeWS.WebSocket;
  private readonly streams = new Map<number, ActiveStream>();
  private nextStreamId = 1;
  private closed = false;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly onDisconnected: (session: EnvironmentTunnelSession) => void;

  constructor(
    environmentId: string,
    userId: string,
    socket: NodeWS.WebSocket,
    onDisconnected: (session: EnvironmentTunnelSession) => void,
  ) {
    this.onDisconnected = onDisconnected;
    this.environmentId = environmentId;
    this.userId = userId;
    this.connectedAt = new Date().toISOString();
    this.socket = socket;

    this.socket.on("message", (data, isBinary) => {
      if (!isBinary) return;
      const bytes = toUint8Array(data);
      this.handleFrame(bytes);
    });

    this.socket.on("close", () => this.handleClose("Tunnel disconnected"));
    this.socket.on("error", () => this.handleClose("Tunnel transport error"));

    this.pingTimer = setInterval(() => {
      if (this.closed || this.socket.readyState !== 1) return;
      this.sendRaw(encodeTunnelFrame(TUNNEL_FRAME_TYPE.PING, 0));
      if (!this.pongTimer) {
        this.pongTimer = setTimeout(() => {
          this.close(4000, "Tunnel heartbeat timeout");
        }, PONG_TIMEOUT_MS);
        this.pongTimer.unref?.();
      }
    }, PING_INTERVAL_MS);
    this.pingTimer.unref?.();
  }

  get isOpen(): boolean {
    return !this.closed && this.socket.readyState === 1;
  }

  allocateStreamId(): number {
    const id = this.nextStreamId;
    this.nextStreamId = this.nextStreamId >= 0x7fffffff ? 1 : this.nextStreamId + 1;
    return id;
  }

  registerStream(streamId: number, stream: ActiveStream): void {
    this.streams.set(streamId, stream);
  }

  unregisterStream(streamId: number): void {
    this.streams.delete(streamId);
  }

  sendRaw(frame: Uint8Array): boolean {
    if (this.closed || this.socket.readyState !== 1) {
      return false;
    }
    try {
      this.socket.send(frame, { binary: true });
      return true;
    } catch {
      return false;
    }
  }

  close(code = 1000, reason = "Closing tunnel"): void {
    if (this.closed) return;
    try {
      this.socket.close(code, reason);
    } catch {
      // ignore close errors
    }
    this.handleClose(reason);
  }

  private handleClose(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
    for (const stream of this.streams.values()) {
      if (stream.kind === "http") {
        stream.onReset(reason);
      } else {
        stream.onClose({ code: 1011, reason });
      }
    }
    this.streams.clear();
    this.onDisconnected(this);
  }

  private handleFrame(raw: Uint8Array): void {
    const frame = decodeTunnelFrame(raw);
    if (!frame) return;

    if (frame.type === TUNNEL_FRAME_TYPE.PING) {
      this.sendRaw(encodeTunnelFrame(TUNNEL_FRAME_TYPE.PONG, frame.streamId, frame.payload));
      return;
    }
    if (frame.type === TUNNEL_FRAME_TYPE.PONG) {
      if (this.pongTimer) {
        clearTimeout(this.pongTimer);
        this.pongTimer = null;
      }
      return;
    }

    const stream = this.streams.get(frame.streamId);
    if (!stream) return;

    if (stream.kind === "http") {
      switch (frame.type) {
        case TUNNEL_FRAME_TYPE.HTTP_RES_HEAD: {
          const head = decodeTunnelJsonPayload<TunnelHttpResHead>(frame.payload);
          if (head) stream.onHead(head);
          break;
        }
        case TUNNEL_FRAME_TYPE.HTTP_RES_BODY: {
          stream.onBody(frame.payload);
          break;
        }
        case TUNNEL_FRAME_TYPE.HTTP_RES_END: {
          this.streams.delete(frame.streamId);
          stream.onEnd();
          break;
        }
        case TUNNEL_FRAME_TYPE.HTTP_RESET: {
          this.streams.delete(frame.streamId);
          const reset = decodeTunnelJsonPayload<TunnelHttpReset>(frame.payload);
          stream.onReset(reset?.message ?? "Upstream stream reset");
          break;
        }
        default:
          break;
      }
      return;
    }

    switch (frame.type) {
      case TUNNEL_FRAME_TYPE.WS_OPEN_OK: {
        const info = decodeTunnelJsonPayload<TunnelWsOpenOk>(frame.payload) ?? {};
        stream.onOpenOk(info);
        break;
      }
      case TUNNEL_FRAME_TYPE.WS_OPEN_ERR: {
        this.streams.delete(frame.streamId);
        const err = decodeTunnelJsonPayload<TunnelWsOpenErr>(frame.payload) ?? {
          status: 502,
          message: "Upstream WebSocket upgrade failed",
        };
        stream.onOpenErr(err);
        break;
      }
      case TUNNEL_FRAME_TYPE.WS_DATA_TEXT: {
        stream.onDataText(decodeTunnelTextPayload(frame.payload));
        break;
      }
      case TUNNEL_FRAME_TYPE.WS_DATA_BIN: {
        stream.onDataBin(frame.payload);
        break;
      }
      case TUNNEL_FRAME_TYPE.WS_CLOSE: {
        this.streams.delete(frame.streamId);
        const info = decodeTunnelJsonPayload<TunnelWsClose>(frame.payload) ?? {
          code: 1000,
          reason: "",
        };
        stream.onClose(info);
        break;
      }
      default:
        break;
    }
  }
}

function toUint8Array(data: NodeWS.RawData): Uint8Array {
  if (data instanceof Uint8Array) {
    return data;
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data);
  }
  return new Uint8Array(data);
}

function rawHeadersToPairs(rawHeaders: ReadonlyArray<string>): Array<readonly [string, string]> {
  const pairs: Array<readonly [string, string]> = [];
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    const key = rawHeaders[i];
    const value = rawHeaders[i + 1];
    if (key !== undefined && value !== undefined) {
      pairs.push([key, value]);
    }
  }
  return pairs;
}

export interface InternalForwardResponse {
  readonly status: number;
  readonly headers: ReadonlyMap<string, string>;
  readonly body: Buffer;
}

export class TunnelHub {
  private readonly sessions = new Map<string, EnvironmentTunnelSession>();

  private readonly hooks:
    | {
        readonly onOnline?: (environmentId: string, userId: string) => void;
        readonly onOffline?: (environmentId: string, userId: string) => void;
      }
    | undefined;

  constructor(hooks?: {
    readonly onOnline?: (environmentId: string, userId: string) => void;
    readonly onOffline?: (environmentId: string, userId: string) => void;
  }) {
    this.hooks = hooks;
  }

  isConnected(environmentId: string): boolean {
    const session = this.sessions.get(environmentId);
    return session?.isOpen === true;
  }

  listConnectedSessions(): ReadonlyArray<{
    readonly environmentId: string;
    readonly userId: string;
    readonly connectedAt: string;
  }> {
    const connected: Array<{
      readonly environmentId: string;
      readonly userId: string;
      readonly connectedAt: string;
    }> = [];
    for (const session of this.sessions.values()) {
      if (session.isOpen) {
        connected.push({
          environmentId: session.environmentId,
          userId: session.userId,
          connectedAt: session.connectedAt,
        });
      }
    }
    return connected;
  }

  attach(environmentId: string, userId: string, socket: NodeWS.WebSocket): void {
    const previous = this.sessions.get(environmentId);
    const session = new EnvironmentTunnelSession(environmentId, userId, socket, (closed) => {
      if (this.sessions.get(environmentId) === closed) {
        this.sessions.delete(environmentId);
        this.hooks?.onOffline?.(environmentId, userId);
      }
    });
    this.sessions.set(environmentId, session);
    if (previous) {
      previous.close(4001, "Replaced by newer tunnel connection");
    }
    this.hooks?.onOnline?.(environmentId, userId);
  }

  disconnect(environmentId: string, reason = "Environment unlinked"): void {
    const existing = this.sessions.get(environmentId);
    if (existing) {
      existing.close(1000, reason);
    }
  }

  closeAll(): void {
    for (const session of Array.from(this.sessions.values())) {
      session.close(1001, "Relay server shutting down");
    }
    this.sessions.clear();
  }

  /** Streams an incoming HTTP request through the target environment's reverse tunnel. */
  proxyHttpRequest(
    environmentId: string,
    innerPath: string,
    req: NodeHttp.IncomingMessage,
    res: NodeHttp.ServerResponse,
    corsOrigin: string,
    forwarded?: { readonly proto: string; readonly host: string; readonly prefix: string },
  ): void {
    const session = this.sessions.get(environmentId);
    if (!session || !session.isOpen) {
      res.writeHead(502, {
        "content-type": "application/json",
        "access-control-allow-origin": corsOrigin,
      });
      res.end(
        JSON.stringify({
          code: "tunnel_down",
          message: "Target environment is offline.",
        }),
      );
      return;
    }

    const streamId = session.allocateStreamId();
    let headSent = false;
    let finished = false;

    const cleanup = () => {
      if (finished) return;
      finished = true;
      session.unregisterStream(streamId);
    };

    session.registerStream(streamId, {
      kind: "http",
      onHead: (head) => {
        if (finished || res.writableEnded) return;
        headSent = true;
        const headers: Record<string, string | Array<string>> = {};
        for (const [name, value] of filterTunnelHttpHeaders(head.headers)) {
          const existing = headers[name];
          if (existing === undefined) {
            headers[name] = value;
          } else if (Array.isArray(existing)) {
            existing.push(value);
          } else {
            headers[name] = [existing, value];
          }
        }
        // Preserve CORS headers so browser clients on another origin can reach /e/:envId/*.
        const reqOrigin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
        if (!headers["access-control-allow-origin"]) {
          if (corsOrigin === "*" && reqOrigin) {
            headers["access-control-allow-origin"] = reqOrigin;
            headers["access-control-allow-credentials"] = "true";
            headers.vary = headers.vary ? `${String(headers.vary)}, Origin` : "Origin";
          } else {
            headers["access-control-allow-origin"] = corsOrigin;
          }
        }
        if (!headers["access-control-allow-headers"]) {
          headers["access-control-allow-headers"] =
            "authorization, dpop, content-type, x-t3-client-id, x-t3-trace-id, x-request-id, traceparent, tracestate, b3, baggage";
        }
        if (!headers["access-control-expose-headers"]) {
          headers["access-control-expose-headers"] =
            "traceparent, tracestate, b3, dpop-nonce, x-request-id, x-t3-trace-id, www-authenticate";
        }
        if (!headers["access-control-allow-methods"]) {
          headers["access-control-allow-methods"] = "GET, POST, PUT, PATCH, DELETE, OPTIONS";
        }
        res.writeHead(head.status, head.statusText, headers);
      },
      onBody: (chunk) => {
        if (finished || res.writableEnded) return;
        if (!headSent) {
          headSent = true;
          res.writeHead(200);
        }
        res.write(chunk);
      },
      onEnd: () => {
        cleanup();
        if (!res.writableEnded) {
          res.end();
        }
      },
      onReset: (message) => {
        cleanup();
        if (!headSent && !res.writableEnded) {
          res.writeHead(502, {
            "content-type": "application/json",
            "access-control-allow-origin": corsOrigin,
          });
          res.end(JSON.stringify({ code: "origin_unreachable", message }));
        } else if (!res.writableEnded) {
          res.destroy();
        }
      },
    });

    const filteredHeaders = filterTunnelHttpHeaders(rawHeadersToPairs(req.rawHeaders)).filter(
      ([name]) =>
        name !== "x-forwarded-proto" &&
        name !== "x-forwarded-host" &&
        name !== "x-forwarded-prefix",
    );
    if (forwarded) {
      filteredHeaders.push(["x-forwarded-proto", forwarded.proto]);
      filteredHeaders.push(["x-forwarded-host", forwarded.host]);
      filteredHeaders.push(["x-forwarded-prefix", forwarded.prefix]);
    }
    const ok = session.sendRaw(
      encodeTunnelJsonFrame(TUNNEL_FRAME_TYPE.HTTP_REQ_HEAD, streamId, {
        method: req.method ?? "GET",
        path: innerPath,
        headers: filteredHeaders,
      }),
    );
    if (!ok) {
      cleanup();
      if (!res.writableEnded) {
        res.writeHead(502, { "content-type": "application/json" });
        res.end(JSON.stringify({ code: "tunnel_down", message: "Tunnel send failed." }));
      }
      return;
    }

    req.on("data", (chunk: Buffer | string) => {
      if (finished) return;
      const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      session.sendRaw(encodeTunnelFrame(TUNNEL_FRAME_TYPE.HTTP_REQ_BODY, streamId, bytes));
    });

    req.on("end", () => {
      if (finished) return;
      session.sendRaw(encodeTunnelFrame(TUNNEL_FRAME_TYPE.HTTP_REQ_END, streamId));
    });

    req.on("aborted", () => {
      if (finished) return;
      cleanup();
      session.sendRaw(
        encodeTunnelJsonFrame(TUNNEL_FRAME_TYPE.HTTP_RESET, streamId, {
          message: "Client aborted request",
        }),
      );
    });

    res.on("close", () => {
      if (!res.writableEnded && !finished) {
        cleanup();
        session.sendRaw(
          encodeTunnelJsonFrame(TUNNEL_FRAME_TYPE.HTTP_RESET, streamId, {
            message: "Client closed response",
          }),
        );
      }
    });
  }

  /** Bridges a client WebSocket connection through the target environment's reverse tunnel. */
  proxyWebSocket(
    environmentId: string,
    innerPath: string,
    req: NodeHttp.IncomingMessage,
    clientSocket: NodeWS.WebSocket,
    forwarded?: { readonly proto: string; readonly host: string; readonly prefix: string },
  ): void {
    const session = this.sessions.get(environmentId);
    if (!session || !session.isOpen) {
      clientSocket.close(1013, "Environment is offline");
      return;
    }

    const streamId = session.allocateStreamId();
    let closed = false;
    let opened = false;
    const queuedFrames: Array<{ readonly isBinary: boolean; readonly data: Uint8Array }> = [];

    const closeBoth = (code: number, reason: string, notifyUpstream: boolean) => {
      if (closed) return;
      closed = true;
      session.unregisterStream(streamId);
      if (notifyUpstream) {
        session.sendRaw(
          encodeTunnelJsonFrame(TUNNEL_FRAME_TYPE.WS_CLOSE, streamId, {
            code: sanitizeWsCloseCode(code),
            reason,
          }),
        );
      }
      if (clientSocket.readyState === 0 || clientSocket.readyState === 1) {
        try {
          clientSocket.close(sanitizeWsCloseCode(code), reason.slice(0, 120));
        } catch {
          clientSocket.terminate();
        }
      }
    };

    session.registerStream(streamId, {
      kind: "ws",
      onOpenOk: () => {
        if (closed) return;
        opened = true;
        for (const frame of queuedFrames.splice(0)) {
          session.sendRaw(
            encodeTunnelFrame(
              frame.isBinary ? TUNNEL_FRAME_TYPE.WS_DATA_BIN : TUNNEL_FRAME_TYPE.WS_DATA_TEXT,
              streamId,
              frame.data,
            ),
          );
        }
      },
      onOpenErr: (err) => {
        closeBoth(1011, err.message || `Upstream rejected WebSocket (${err.status})`, false);
      },
      onDataText: (text) => {
        if (!closed && clientSocket.readyState === 1) {
          clientSocket.send(text, { binary: false });
        }
      },
      onDataBin: (data) => {
        if (!closed && clientSocket.readyState === 1) {
          clientSocket.send(data, { binary: true });
        }
      },
      onClose: (info) => {
        closeBoth(info.code, info.reason, false);
      },
    });

    clientSocket.on("message", (data, isBinary) => {
      if (closed) return;
      const bytes = toUint8Array(data);
      if (!opened) {
        queuedFrames.push({ isBinary, data: bytes });
        return;
      }
      if (isBinary) {
        session.sendRaw(encodeTunnelFrame(TUNNEL_FRAME_TYPE.WS_DATA_BIN, streamId, bytes));
      } else {
        session.sendRaw(
          encodeTunnelTextFrame(
            TUNNEL_FRAME_TYPE.WS_DATA_TEXT,
            streamId,
            Buffer.from(bytes).toString("utf8"),
          ),
        );
      }
    });

    clientSocket.on("close", (code, reasonBuf) => {
      closeBoth(code, reasonBuf.toString("utf8"), true);
    });

    clientSocket.on("error", () => {
      closeBoth(1011, "Client WebSocket error", true);
    });

    const protocolHeader = req.headers["sec-websocket-protocol"];
    const protocols =
      typeof protocolHeader === "string"
        ? protocolHeader
            .split(",")
            .map((part) => part.trim())
            .filter(Boolean)
        : undefined;

    const wsHeaders = filterTunnelHttpHeaders(rawHeadersToPairs(req.rawHeaders)).filter(
      ([name]) =>
        name !== "x-forwarded-proto" &&
        name !== "x-forwarded-host" &&
        name !== "x-forwarded-prefix",
    );
    if (forwarded) {
      wsHeaders.push(["x-forwarded-proto", forwarded.proto]);
      wsHeaders.push(["x-forwarded-host", forwarded.host]);
      wsHeaders.push(["x-forwarded-prefix", forwarded.prefix]);
    }
    const sent = session.sendRaw(
      encodeTunnelJsonFrame(TUNNEL_FRAME_TYPE.WS_OPEN, streamId, {
        path: innerPath,
        headers: wsHeaders,
        ...(protocols && protocols.length > 0 ? { protocols } : {}),
      }),
    );
    if (!sent) {
      closeBoth(1013, "Tunnel unavailable", false);
    }
  }

  /** Sends an internal HTTP request through the reverse tunnel (used for /api/connect/health & mint). */
  forwardInternalRequest(
    environmentId: string,
    input: {
      readonly method: string;
      readonly path: string;
      readonly headers?: ReadonlyArray<readonly [string, string]>;
      readonly body?: Uint8Array;
      readonly timeoutMs?: number;
    },
  ): Promise<InternalForwardResponse> {
    return new Promise((resolve, reject) => {
      const session = this.sessions.get(environmentId);
      if (!session || !session.isOpen) {
        reject(new TunnelForwardError("tunnel_down", "Environment tunnel is not connected."));
        return;
      }

      const streamId = session.allocateStreamId();
      const chunks: Array<Uint8Array> = [];
      let status = 502;
      const responseHeaders = new Map<string, string>();
      let settled = false;

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        session.unregisterStream(streamId);
        if (err) {
          reject(err);
        } else {
          resolve({
            status,
            headers: responseHeaders,
            body: Buffer.concat(chunks),
          });
        }
      };

      const timeoutMs = input.timeoutMs ?? 10_000;
      const timer = setTimeout(() => {
        session.sendRaw(
          encodeTunnelJsonFrame(TUNNEL_FRAME_TYPE.HTTP_RESET, streamId, {
            message: "Internal request timed out",
          }),
        );
        finish(new TunnelForwardError("timeout", `Request timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();

      session.registerStream(streamId, {
        kind: "http",
        onHead: (head) => {
          status = head.status;
          for (const [k, v] of head.headers) {
            responseHeaders.set(k.toLowerCase(), v);
          }
        },
        onBody: (chunk) => {
          chunks.push(chunk);
        },
        onEnd: () => finish(),
        onReset: (message) => finish(new TunnelForwardError("origin_unreachable", message)),
      });

      const ok = session.sendRaw(
        encodeTunnelJsonFrame(TUNNEL_FRAME_TYPE.HTTP_REQ_HEAD, streamId, {
          method: input.method,
          path: input.path,
          headers: input.headers ?? [],
        }),
      );
      if (!ok) {
        finish(new TunnelForwardError("tunnel_down", "Failed to write tunnel request head."));
        return;
      }
      if (input.body && input.body.byteLength > 0) {
        session.sendRaw(encodeTunnelFrame(TUNNEL_FRAME_TYPE.HTTP_REQ_BODY, streamId, input.body));
      }
      session.sendRaw(encodeTunnelFrame(TUNNEL_FRAME_TYPE.HTTP_REQ_END, streamId));
    });
  }
}

export class TunnelForwardError extends Error {
  readonly code: "tunnel_down" | "origin_unreachable" | "timeout";

  constructor(code: "tunnel_down" | "origin_unreachable" | "timeout", message: string) {
    super(message);
    this.code = code;
  }
}

function sanitizeWsCloseCode(code: number): number {
  if (code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006 && code !== 1015) {
    return code;
  }
  return 1000;
}
