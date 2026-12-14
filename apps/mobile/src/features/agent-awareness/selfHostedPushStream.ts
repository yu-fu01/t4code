import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { receiveAndroidAgentActivityData } from "./androidNotifications";

export interface SelfHostedPushAlertPayload {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly path: string;
  readonly group?: string;
}

interface SelfHostedPushEventMessage {
  readonly type?: unknown;
  readonly data?: unknown;
  readonly alert?: unknown;
  readonly heartbeat?: unknown;
}

export interface SelfHostedPushStreamConfig {
  readonly relayUrl: string;
  readonly deviceId: string;
  readonly getToken: () => Promise<string | null>;
  readonly onConnectedChange: (connected: boolean) => void;
  readonly WebSocketImpl?: typeof WebSocket;
}

const INITIAL_RECONNECT_MS = 2_000;
const MAX_RECONNECT_MS = 30_000;
const MAX_SEEN_ALERTS = 64;
// Android keeps a socket "open" after NAT/network drops without ever firing onclose, so the
// stream proves liveness with app-level pings (WebSocket ping frames are invisible to JS).
const CONNECT_TIMEOUT_MS = 15_000;
const HEARTBEAT_INTERVAL_MS = 25_000;
const HEARTBEAT_TIMEOUT_MS = 60_000;
const FOREGROUND_PROBE_TIMEOUT_MS = 5_000;

function toMobileEventsWsUrl(relayUrl: string, deviceId: string): string | null {
  try {
    const parsed = new URL(relayUrl);
    parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
    const basePath = parsed.pathname.replace(/\/+$/u, "");
    parsed.pathname = `${basePath}/v1/mobile/events`;
    parsed.search = `?deviceId=${encodeURIComponent(deviceId)}`;
    return parsed.toString();
  } catch {
    return null;
  }
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  for (const entry of Object.values(value)) {
    if (typeof entry !== "string") return false;
  }
  return true;
}

function parseAlert(value: unknown): SelfHostedPushAlertPayload | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.id !== "string" ||
    typeof candidate.title !== "string" ||
    typeof candidate.body !== "string" ||
    typeof candidate.path !== "string"
  ) {
    return null;
  }
  return {
    id: candidate.id,
    title: candidate.title,
    body: candidate.body,
    path: candidate.path,
    ...(typeof candidate.group === "string" ? { group: candidate.group } : {}),
  };
}

export class SelfHostedPushStream {
  private config: SelfHostedPushStreamConfig | null = null;
  private socket: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelayMs = INITIAL_RECONNECT_MS;
  private connected = false;
  private heartbeatSupported = false;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private livenessTimer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  private readonly seenAlertIds: Array<string> = [];
  private readonly readyWaiters = new Set<() => void>();

  isConnected(): boolean {
    return this.connected;
  }

  start(nextConfig: SelfHostedPushStreamConfig): void {
    if (
      this.config &&
      this.config.relayUrl === nextConfig.relayUrl &&
      this.config.deviceId === nextConfig.deviceId
    ) {
      this.config = nextConfig;
      if (!this.socket && !this.reconnectTimer) {
        this.connect(this.generation);
      }
      return;
    }

    this.stop();
    this.config = nextConfig;
    this.reconnectDelayMs = INITIAL_RECONNECT_MS;
    this.connect(this.generation);
  }

  reconnectNow(): void {
    if (!this.config) return;
    if (this.connected) {
      // The socket may be silently dead after the app was backgrounded; make the relay answer now.
      const ws = this.socket;
      if (ws && this.heartbeatSupported && this.sendPing(ws)) {
        this.armLiveness(ws, this.generation, FOREGROUND_PROBE_TIMEOUT_MS);
      }
      return;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectDelayMs = INITIAL_RECONNECT_MS;
    if (!this.socket) {
      this.connect(this.generation);
    }
  }

  waitUntilConnected(timeoutMs: number): Promise<boolean> {
    if (this.connected) return Promise.resolve(true);
    if (!this.config) return Promise.resolve(false);
    this.reconnectNow();
    return new Promise((resolve) => {
      let settled = false;
      const done = (result: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.readyWaiters.delete(onReady);
        resolve(result);
      };
      const onReady = () => done(true);
      const timer = setTimeout(() => done(this.connected), timeoutMs);
      this.readyWaiters.add(onReady);
    });
  }

  stop(): void {
    this.generation++;
    this.clearSocketTimers();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const prevSocket = this.socket;
    this.socket = null;
    if (prevSocket) {
      prevSocket.onopen = null;
      prevSocket.onmessage = null;
      prevSocket.onerror = null;
      prevSocket.onclose = null;
      try {
        prevSocket.close(1000, "Client stopped");
      } catch {
        // Ignore close errors.
      }
    }
    const prevConfig = this.config;
    this.config = null;
    this.setConnected(false, prevConfig?.onConnectedChange);
  }

  private setConnected(next: boolean, notify?: (connected: boolean) => void): void {
    if (this.connected === next) return;
    this.connected = next;
    (notify ?? this.config?.onConnectedChange)?.(next);
    if (next) {
      for (const waiter of this.readyWaiters) {
        waiter();
      }
      this.readyWaiters.clear();
    }
  }

  private clearSocketTimers(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.livenessTimer) {
      clearTimeout(this.livenessTimer);
      this.livenessTimer = null;
    }
  }

  private armLiveness(ws: WebSocket, expectedGeneration: number, timeoutMs: number): void {
    if (this.livenessTimer) clearTimeout(this.livenessTimer);
    this.livenessTimer = setTimeout(() => {
      this.livenessTimer = null;
      this.dropSocket(ws, expectedGeneration);
    }, timeoutMs);
  }

  private sendPing(ws: WebSocket): boolean {
    try {
      ws.send(JSON.stringify({ type: "ping" }));
      return true;
    } catch {
      return false;
    }
  }

  /** Abandons a socket that stopped answering; its own onclose may never fire. */
  private dropSocket(ws: WebSocket, expectedGeneration: number): void {
    if (expectedGeneration !== this.generation || this.socket !== ws) return;
    this.clearSocketTimers();
    this.socket = null;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    try {
      ws.close(4000, "Heartbeat timeout");
    } catch {
      // Ignore close errors on a dead socket.
    }
    this.setConnected(false);
    this.scheduleReconnect(expectedGeneration);
  }

  private scheduleReconnect(expectedGeneration: number): void {
    if (expectedGeneration !== this.generation || !this.config) return;
    if (this.reconnectTimer) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 2, MAX_RECONNECT_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect(expectedGeneration);
    }, delay);
  }

  private connect(expectedGeneration: number): void {
    const config = this.config;
    if (!config || expectedGeneration !== this.generation) return;
    const WsCtor = config.WebSocketImpl ?? globalThis.WebSocket;
    if (typeof WsCtor !== "function") return;
    const wsUrl = toMobileEventsWsUrl(config.relayUrl, config.deviceId);
    if (!wsUrl) return;

    let ws: WebSocket;
    try {
      ws = new WsCtor(wsUrl);
    } catch {
      this.scheduleReconnect(expectedGeneration);
      return;
    }
    this.socket = ws;
    this.heartbeatSupported = false;
    this.armLiveness(ws, expectedGeneration, CONNECT_TIMEOUT_MS);

    ws.onopen = () => {
      if (expectedGeneration !== this.generation || this.socket !== ws) return;
      void config
        .getToken()
        .then((token) => {
          if (expectedGeneration !== this.generation || this.socket !== ws) return;
          if (!token) {
            ws.close(4401, "Missing token");
            return;
          }
          ws.send(JSON.stringify({ type: "auth", token, deviceId: config.deviceId }));
        })
        .catch(() => {
          if (expectedGeneration === this.generation && this.socket === ws) {
            try {
              ws.close(4401, "Token lookup failed");
            } catch {
              // Ignore close errors.
            }
          }
        });
    };

    ws.onmessage = (event) => {
      if (expectedGeneration !== this.generation || this.socket !== ws) return;
      if (this.connected && this.heartbeatSupported) {
        this.armLiveness(ws, expectedGeneration, HEARTBEAT_TIMEOUT_MS);
      }
      this.handleMessage(
        ws,
        expectedGeneration,
        typeof event.data === "string" ? event.data : String(event.data),
      );
    };

    ws.onerror = () => {
      // onclose handles reconnect.
    };

    ws.onclose = () => {
      if (this.socket !== ws) return;
      this.socket = null;
      this.clearSocketTimers();
      if (expectedGeneration !== this.generation) return;
      this.setConnected(false);
      this.scheduleReconnect(expectedGeneration);
    };
  }

  private handleMessage(ws: WebSocket, expectedGeneration: number, raw: string): void {
    let parsed: SelfHostedPushEventMessage;
    try {
      parsed = JSON.parse(raw) as SelfHostedPushEventMessage;
    } catch {
      return;
    }
    if (parsed.type === "ready") {
      this.reconnectDelayMs = INITIAL_RECONNECT_MS;
      // Older relays never answer pings, so only enforce liveness when the relay opts in.
      this.heartbeatSupported = parsed.heartbeat === true;
      if (this.heartbeatSupported) {
        this.armLiveness(ws, expectedGeneration, HEARTBEAT_TIMEOUT_MS);
        this.heartbeatTimer = setInterval(() => {
          this.sendPing(ws);
        }, HEARTBEAT_INTERVAL_MS);
      } else if (this.livenessTimer) {
        clearTimeout(this.livenessTimer);
        this.livenessTimer = null;
      }
      this.setConnected(true);
      return;
    }
    if (parsed.type !== "agent_activity") return;

    const data = isStringRecord(parsed.data) ? parsed.data : null;
    const alert = parseAlert(parsed.alert);

    if (Platform.OS === "android" && data) {
      if (receiveAndroidAgentActivityData(data)) {
        return;
      }
    }

    if (alert) {
      this.deliverLocalFallbackAlert(alert);
    }
  }

  private deliverLocalFallbackAlert(alert: SelfHostedPushAlertPayload): void {
    if (this.seenAlertIds.includes(alert.id)) return;
    this.seenAlertIds.push(alert.id);
    if (this.seenAlertIds.length > MAX_SEEN_ALERTS) {
      this.seenAlertIds.shift();
    }
    void Notifications.scheduleNotificationAsync({
      content: {
        title: alert.title,
        body: alert.body,
        data: { deepLink: alert.path },
      },
      trigger: null,
    }).catch(() => {});
  }
}
