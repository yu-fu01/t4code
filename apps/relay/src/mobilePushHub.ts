// oxlint-disable effecttsgo/global-timers -- Self-hosted relay/auth module runs directly on standard Node/Web APIs outside Effect runtime.
import type * as NodeWS from "@effect/platform-node/NodeWS";
import type { RelayAgentActivityAggregateState } from "@t3tools/contracts/relay";

export interface MobilePushAlertPayload {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly path: string;
  readonly group?: string;
}

export interface MobilePushMessage {
  readonly type: "agent_activity";
  readonly deviceId: string;
  readonly data: Readonly<Record<string, string>>;
  readonly alert: MobilePushAlertPayload | null;
  readonly aggregate: RelayAgentActivityAggregateState | null;
}

interface ConnectedMobileSocket {
  readonly userId: string;
  readonly deviceId: string;
  readonly ws: NodeWS.WebSocket;
  readonly heartbeat: ReturnType<typeof setInterval>;
}

const WS_OPEN = 1;

export class MobilePushHub {
  private readonly socketsByUser = new Map<string, Set<ConnectedMobileSocket>>();

  attach(userId: string, deviceId: string, ws: NodeWS.WebSocket): () => void {
    const heartbeat = setInterval(() => {
      if (ws.readyState === WS_OPEN) {
        try {
          ws.ping();
        } catch {
          // Ignore ping failures on closing sockets.
        }
      }
    }, 25_000);
    heartbeat.unref?.();

    const entry: ConnectedMobileSocket = { userId, deviceId, ws, heartbeat };
    let userSet = this.socketsByUser.get(userId);
    if (!userSet) {
      userSet = new Set();
      this.socketsByUser.set(userId, userSet);
    }
    userSet.add(entry);

    let detached = false;
    const detach = () => {
      if (detached) return;
      detached = true;
      clearInterval(heartbeat);
      const set = this.socketsByUser.get(userId);
      if (set) {
        set.delete(entry);
        if (set.size === 0) {
          this.socketsByUser.delete(userId);
        }
      }
    };

    ws.on("close", detach);
    ws.on("error", detach);
    return detach;
  }

  hasConnectedDevice(userId: string, deviceId: string): boolean {
    const userSet = this.socketsByUser.get(userId);
    if (!userSet) return false;
    for (const entry of userSet) {
      if (entry.deviceId === deviceId && entry.ws.readyState === WS_OPEN) {
        return true;
      }
    }
    return false;
  }

  deliverToDevice(userId: string, deviceId: string, message: MobilePushMessage): boolean {
    const userSet = this.socketsByUser.get(userId);
    if (!userSet || userSet.size === 0) return false;
    const encoded = JSON.stringify(message);
    let delivered = false;
    for (const entry of userSet) {
      if (entry.deviceId === deviceId && entry.ws.readyState === WS_OPEN) {
        try {
          entry.ws.send(encoded);
          delivered = true;
        } catch {
          // Ignore transient write failures; close handler cleans up.
        }
      }
    }
    return delivered;
  }

  closeAll(): void {
    for (const userSet of this.socketsByUser.values()) {
      for (const entry of userSet) {
        clearInterval(entry.heartbeat);
        try {
          entry.ws.close(1001, "Relay shutting down");
        } catch {
          // Ignore close errors.
        }
      }
    }
    this.socketsByUser.clear();
  }
}
