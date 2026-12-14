import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { receiveAndroidAgentActivityData } from "./androidNotifications";
import { SelfHostedPushStream } from "./selfHostedPushStream";

vi.mock("react-native", () => ({
  Platform: { OS: "android", Version: 35 },
}));

vi.mock("expo-notifications", () => ({
  scheduleNotificationAsync: vi.fn(async () => "local-notif-id"),
}));

vi.mock("./androidNotifications", () => ({
  receiveAndroidAgentActivityData: vi.fn(() => true),
}));

class FakeWebSocket {
  static instances: Array<FakeWebSocket> = [];
  readonly url: string;
  readonly sent: Array<string> = [];
  closed = false;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.onclose?.({});
  }

  emitOpen(): void {
    this.onopen?.({});
  }

  emitMessage(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

describe("SelfHostedPushStream", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.clearAllMocks();
    (Platform as { OS: string }).OS = "android";
    vi.mocked(receiveAndroidAgentActivityData).mockReturnValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("authenticates over /v1/mobile/events and delivers Android activity natively", async () => {
    const onConnectedChange = vi.fn();
    const stream = new SelfHostedPushStream();
    stream.start({
      relayUrl: "https://relay.example.test",
      deviceId: "dev-1",
      getToken: async () => "jwt-token-123",
      onConnectedChange,
      WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
    });

    expect(FakeWebSocket.instances).toHaveLength(1);
    const ws = FakeWebSocket.instances[0]!;
    expect(ws.url).toBe("wss://relay.example.test/v1/mobile/events?deviceId=dev-1");

    ws.emitOpen();
    await Promise.resolve();
    await Promise.resolve();
    expect(ws.sent).toEqual([
      JSON.stringify({ type: "auth", token: "jwt-token-123", deviceId: "dev-1" }),
    ]);

    ws.emitMessage({ type: "ready", deviceId: "dev-1", fcmEnabled: false });
    expect(stream.isConnected()).toBe(true);
    expect(onConnectedChange).toHaveBeenCalledWith(true);

    const activityData = {
      t3_kind: "agent_activity",
      device_id: "dev-1",
      alert_title: "Build finished",
    };
    ws.emitMessage({
      type: "agent_activity",
      deviceId: "dev-1",
      data: activityData,
      alert: {
        id: "alert-1",
        title: "Build finished",
        body: "Done: t4code",
        path: "/env-1/thread-1",
      },
    });
    expect(receiveAndroidAgentActivityData).toHaveBeenCalledWith(activityData);
    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();

    stream.stop();
    expect(stream.isConnected()).toBe(false);
    expect(onConnectedChange).toHaveBeenLastCalledWith(false);
  });

  it("reconnects when a socket that looks open stops answering heartbeats", async () => {
    vi.useFakeTimers();
    const onConnectedChange = vi.fn();
    const stream = new SelfHostedPushStream();
    stream.start({
      relayUrl: "https://relay.example.test",
      deviceId: "dev-1",
      getToken: async () => "jwt",
      onConnectedChange,
      WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
    });
    const dead = FakeWebSocket.instances[0]!;
    dead.emitOpen();
    dead.emitMessage({ type: "ready", heartbeat: true });
    expect(stream.isConnected()).toBe(true);

    // Coming back to the foreground probes the socket instead of trusting `connected`.
    stream.reconnectNow();
    expect(dead.sent.at(-1)).toBe(JSON.stringify({ type: "ping" }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(stream.isConnected()).toBe(false);
    expect(onConnectedChange).toHaveBeenLastCalledWith(false);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
    const fresh = FakeWebSocket.instances[1]!;
    fresh.emitOpen();
    fresh.emitMessage({ type: "ready", heartbeat: true });
    expect(stream.isConnected()).toBe(true);

    // A relay that keeps answering pings keeps the socket.
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(25_000);
      fresh.emitMessage({ type: "pong" });
    }
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(stream.isConnected()).toBe(true);

    stream.stop();
  });

  it("falls back to local expo-notifications and deduplicates repeated alerts on iOS", async () => {
    (Platform as { OS: string }).OS = "ios";
    const stream = new SelfHostedPushStream();
    stream.start({
      relayUrl: "http://192.168.1.50:8787/relay",
      deviceId: "ios-1",
      getToken: async () => "jwt-ios",
      onConnectedChange: () => {},
      WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
    });

    const ws = FakeWebSocket.instances[0]!;
    expect(ws.url).toBe("ws://192.168.1.50:8787/relay/v1/mobile/events?deviceId=ios-1");
    ws.emitOpen();
    ws.emitMessage({ type: "ready" });

    const payload = {
      type: "agent_activity",
      deviceId: "ios-1",
      data: { t3_kind: "agent_activity" },
      alert: {
        id: "dup-alert-1",
        title: "Approval needed",
        body: "Approval: t4code",
        path: "/env-1/thread-9",
      },
    };
    ws.emitMessage(payload);
    ws.emitMessage(payload);

    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledWith({
      content: {
        title: "Approval needed",
        body: "Approval: t4code",
        data: { deepLink: "/env-1/thread-9" },
      },
      trigger: null,
    });

    stream.stop();
  });
});
