// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- Self-hosted relay/auth module runs directly on standard Node/Web APIs outside Effect runtime.
import * as NodeHttp from "node:http";
import * as NodeWS from "@effect/platform-node/NodeWS";
import {
  decodeTunnelFrame,
  decodeTunnelJsonPayload,
  decodeTunnelTextPayload,
  encodeTunnelFrame,
  encodeTunnelJsonFrame,
  encodeTunnelTextFrame,
  filterTunnelHttpHeaders,
  TUNNEL_FRAME_TYPE,
  type TunnelHttpReqHead,
  type TunnelWsClose,
  type TunnelWsOpen,
} from "@t3tools/shared/relayTunnelProtocol";

export interface SelfHostedTunnelClientOptions {
  readonly relayUrl: string;
  readonly environmentId: string;
  readonly connectorToken: string;
  readonly localHttpHost: string;
  readonly localHttpPort: number;
  readonly onConnected?: () => void;
  readonly onDisconnected?: () => void;
  readonly onAuthRejected?: () => void;
}

const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
const STABLE_UPTIME_MS = 30_000;
const HANDSHAKE_TIMEOUT_MS = 15_000;

function toUint8Array(data: NodeWS.RawData): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return new Uint8Array(data);
}

function relayWsConnectUrl(relayUrl: string): string {
  const url = new URL(relayUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const basePath = url.pathname.replace(/\/+$/u, "");
  url.pathname = `${basePath}/v1/tunnel/connect`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

function sanitizeWsCloseCode(code: number): number {
  if (code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006 && code !== 1015) {
    return code;
  }
  return 1000;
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

export class SelfHostedTunnelClient {
  private readonly options: SelfHostedTunnelClientOptions;
  private socket: NodeWS.WebSocket | null = null;
  private readonly httpRequests = new Map<number, NodeHttp.ClientRequest>();
  private readonly wsConnections = new Map<number, NodeWS.WebSocket>();
  private stopped = false;
  private connected = false;
  private reconnectDelayMs = RECONNECT_BASE_MS;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectedAtMs = 0;

  constructor(options: SelfHostedTunnelClientOptions) {
    this.options = options;
  }

  get isConnected(): boolean {
    return this.connected && !this.stopped;
  }

  get relayHostname(): string | null {
    try {
      return new URL(this.options.relayUrl).hostname;
    } catch {
      return null;
    }
  }

  get localOrigin(): string {
    return `http://${this.options.localHttpHost}:${this.options.localHttpPort}`;
  }

  start(): void {
    if (this.stopped) return;
    this.connect();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.cleanupActiveStreams();
    if (this.socket) {
      const sock = this.socket;
      this.socket = null;
      try {
        sock.close(1000, "Client stopping");
      } catch {
        sock.terminate();
      }
    }
    if (this.connected) {
      this.connected = false;
      this.options.onDisconnected?.();
    }
  }

  private sendRaw(frame: Uint8Array): boolean {
    const sock = this.socket;
    if (!sock || sock.readyState !== 1) {
      return false;
    }
    try {
      sock.send(frame, { binary: true });
      return true;
    } catch {
      return false;
    }
  }

  private connect(): void {
    if (this.stopped) return;
    const url = relayWsConnectUrl(this.options.relayUrl);
    const sock = new NodeWS.WebSocket(url, {
      headers: {
        authorization: `Bearer ${this.options.connectorToken}`,
        "x-t4-environment-id": this.options.environmentId,
      },
      handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
    });
    this.socket = sock;

    sock.on("open", () => {
      if (this.stopped || this.socket !== sock) {
        sock.close();
        return;
      }
      this.connected = true;
      this.connectedAtMs = Date.now();
      this.options.onConnected?.();
    });

    sock.on("unexpected-response", (_req, res) => {
      if (res.statusCode === 401 || res.statusCode === 403) {
        this.options.onAuthRejected?.();
      }
      // A listener here makes ws skip its own abort, so without this no close/error
      // fires and the client never reconnects after e.g. a 502 during relay restart.
      sock.terminate();
    });

    sock.on("message", (raw, isBinary) => {
      if (!isBinary || this.stopped) return;
      this.handleFrame(toUint8Array(raw));
    });

    const handleDisconnect = () => {
      if (this.socket !== sock) return;
      this.socket = null;
      this.cleanupActiveStreams();
      const wasConnected = this.connected;
      this.connected = false;
      if (wasConnected) {
        if (Date.now() - this.connectedAtMs >= STABLE_UPTIME_MS) {
          this.reconnectDelayMs = RECONNECT_BASE_MS;
        }
        this.options.onDisconnected?.();
      }
      this.scheduleReconnect();
    };

    sock.on("close", handleDisconnect);
    sock.on("error", handleDisconnect);
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 2, RECONNECT_MAX_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private cleanupActiveStreams(): void {
    for (const req of this.httpRequests.values()) {
      req.destroy();
    }
    this.httpRequests.clear();
    for (const ws of this.wsConnections.values()) {
      try {
        ws.close(1011, "Tunnel disconnected");
      } catch {
        ws.terminate();
      }
    }
    this.wsConnections.clear();
  }

  private handleFrame(raw: Uint8Array): void {
    const frame = decodeTunnelFrame(raw);
    if (!frame) return;

    switch (frame.type) {
      case TUNNEL_FRAME_TYPE.PING: {
        this.sendRaw(encodeTunnelFrame(TUNNEL_FRAME_TYPE.PONG, frame.streamId, frame.payload));
        return;
      }
      case TUNNEL_FRAME_TYPE.PONG:
        return;

      case TUNNEL_FRAME_TYPE.HTTP_REQ_HEAD: {
        const head = decodeTunnelJsonPayload<TunnelHttpReqHead>(frame.payload);
        if (!head) return;
        this.startLocalHttpRequest(frame.streamId, head);
        return;
      }
      case TUNNEL_FRAME_TYPE.HTTP_REQ_BODY: {
        const req = this.httpRequests.get(frame.streamId);
        if (req && !req.destroyed) {
          req.write(frame.payload);
        }
        return;
      }
      case TUNNEL_FRAME_TYPE.HTTP_REQ_END: {
        const req = this.httpRequests.get(frame.streamId);
        if (req && !req.destroyed) {
          req.end();
        }
        return;
      }
      case TUNNEL_FRAME_TYPE.HTTP_RESET: {
        const req = this.httpRequests.get(frame.streamId);
        if (req) {
          this.httpRequests.delete(frame.streamId);
          req.destroy();
        }
        return;
      }

      case TUNNEL_FRAME_TYPE.WS_OPEN: {
        const open = decodeTunnelJsonPayload<TunnelWsOpen>(frame.payload);
        if (!open) return;
        this.startLocalWebSocket(frame.streamId, open);
        return;
      }
      case TUNNEL_FRAME_TYPE.WS_DATA_TEXT: {
        const ws = this.wsConnections.get(frame.streamId);
        if (ws && ws.readyState === 1) {
          ws.send(decodeTunnelTextPayload(frame.payload), { binary: false });
        }
        return;
      }
      case TUNNEL_FRAME_TYPE.WS_DATA_BIN: {
        const ws = this.wsConnections.get(frame.streamId);
        if (ws && ws.readyState === 1) {
          ws.send(frame.payload, { binary: true });
        }
        return;
      }
      case TUNNEL_FRAME_TYPE.WS_CLOSE: {
        const ws = this.wsConnections.get(frame.streamId);
        if (ws) {
          this.wsConnections.delete(frame.streamId);
          const info = decodeTunnelJsonPayload<TunnelWsClose>(frame.payload);
          try {
            ws.close(sanitizeWsCloseCode(info?.code ?? 1000), (info?.reason ?? "").slice(0, 120));
          } catch {
            ws.terminate();
          }
        }
        return;
      }
      default:
        return;
    }
  }

  private startLocalHttpRequest(streamId: number, head: TunnelHttpReqHead): void {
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
    headers.host = `${this.options.localHttpHost}:${this.options.localHttpPort}`;

    const req = NodeHttp.request(
      {
        hostname: this.options.localHttpHost,
        port: this.options.localHttpPort,
        method: head.method,
        path: head.path.startsWith("/") ? head.path : `/${head.path}`,
        headers,
      },
      (res) => {
        this.sendRaw(
          encodeTunnelJsonFrame(TUNNEL_FRAME_TYPE.HTTP_RES_HEAD, streamId, {
            status: res.statusCode ?? 502,
            ...(res.statusMessage ? { statusText: res.statusMessage } : {}),
            headers: filterTunnelHttpHeaders(rawHeadersToPairs(res.rawHeaders)),
          }),
        );
        res.on("data", (chunk: Buffer | string) => {
          const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
          const sock = this.socket;
          if (!sock || sock.readyState !== 1) return;
          const frame = encodeTunnelFrame(TUNNEL_FRAME_TYPE.HTTP_RES_BODY, streamId, bytes);
          // Pause local reads when the WAN socket buffer fills so large downloads never starve heartbeats.
          if (sock.bufferedAmount > 512 * 1024) {
            res.pause();
            try {
              sock.send(frame, { binary: true }, () => {
                if (!res.destroyed) res.resume();
              });
            } catch {
              if (!res.destroyed) res.destroy();
            }
          } else {
            this.sendRaw(frame);
          }
        });
        res.on("end", () => {
          this.httpRequests.delete(streamId);
          this.sendRaw(encodeTunnelFrame(TUNNEL_FRAME_TYPE.HTTP_RES_END, streamId));
        });
        res.on("error", (err) => {
          this.httpRequests.delete(streamId);
          this.sendRaw(
            encodeTunnelJsonFrame(TUNNEL_FRAME_TYPE.HTTP_RESET, streamId, {
              message: err.message || "Local response stream error",
            }),
          );
        });
      },
    );

    req.on("error", (err) => {
      this.httpRequests.delete(streamId);
      this.sendRaw(
        encodeTunnelJsonFrame(TUNNEL_FRAME_TYPE.HTTP_RESET, streamId, {
          message: err.message || "Could not reach local T4 Code server",
        }),
      );
    });

    this.httpRequests.set(streamId, req);
  }

  private startLocalWebSocket(streamId: number, open: TunnelWsOpen): void {
    const cleanPath = open.path.startsWith("/") ? open.path : `/${open.path}`;
    const localUrl = `ws://${this.options.localHttpHost}:${this.options.localHttpPort}${cleanPath}`;
    const headers: Record<string, string> = {};
    for (const [name, value] of filterTunnelHttpHeaders(open.headers)) {
      if (name.startsWith("sec-websocket-")) continue;
      headers[name] = value;
    }

    const ws = new NodeWS.WebSocket(localUrl, open.protocols ? [...open.protocols] : undefined, {
      headers,
    });
    this.wsConnections.set(streamId, ws);

    let opened = false;
    ws.on("open", () => {
      opened = true;
      this.sendRaw(
        encodeTunnelJsonFrame(
          TUNNEL_FRAME_TYPE.WS_OPEN_OK,
          streamId,
          ws.protocol ? { protocol: ws.protocol } : {},
        ),
      );
    });

    ws.on("message", (data, isBinary) => {
      const bytes = toUint8Array(data);
      if (isBinary) {
        this.sendRaw(encodeTunnelFrame(TUNNEL_FRAME_TYPE.WS_DATA_BIN, streamId, bytes));
      } else {
        this.sendRaw(
          encodeTunnelTextFrame(
            TUNNEL_FRAME_TYPE.WS_DATA_TEXT,
            streamId,
            Buffer.from(bytes).toString("utf8"),
          ),
        );
      }
    });

    ws.on("unexpected-response", (_req, res) => {
      this.wsConnections.delete(streamId);
      if (!opened) {
        this.sendRaw(
          encodeTunnelJsonFrame(TUNNEL_FRAME_TYPE.WS_OPEN_ERR, streamId, {
            status: res.statusCode ?? 502,
            message: res.statusMessage || "Local WebSocket upgrade rejected",
          }),
        );
      }
    });

    ws.on("close", (code, reasonBuf) => {
      this.wsConnections.delete(streamId);
      if (!opened) {
        this.sendRaw(
          encodeTunnelJsonFrame(TUNNEL_FRAME_TYPE.WS_OPEN_ERR, streamId, {
            status: 502,
            message: reasonBuf.toString("utf8") || "Local WebSocket closed before open",
          }),
        );
        return;
      }
      this.sendRaw(
        encodeTunnelJsonFrame(TUNNEL_FRAME_TYPE.WS_CLOSE, streamId, {
          code: sanitizeWsCloseCode(code),
          reason: reasonBuf.toString("utf8"),
        }),
      );
    });

    ws.on("error", (err) => {
      this.wsConnections.delete(streamId);
      if (!opened) {
        this.sendRaw(
          encodeTunnelJsonFrame(TUNNEL_FRAME_TYPE.WS_OPEN_ERR, streamId, {
            status: 502,
            message: err.message || "Local WebSocket error",
          }),
        );
      } else {
        this.sendRaw(
          encodeTunnelJsonFrame(TUNNEL_FRAME_TYPE.WS_CLOSE, streamId, {
            code: 1011,
            reason: err.message || "Local WebSocket error",
          }),
        );
      }
    });
  }
}
