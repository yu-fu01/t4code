// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Self-hosted relay/auth module runs directly on standard Node/Web APIs outside Effect runtime.
import type * as NodeHttp from "node:http";
import type { SelfHostedRelayPresenceEvent } from "@t3tools/contracts/relay";

export class PresenceHub {
  private readonly subscribers = new Map<string, Set<NodeHttp.ServerResponse>>();

  subscribe(userId: string, res: NodeHttp.ServerResponse): () => void {
    let userSet = this.subscribers.get(userId);
    if (!userSet) {
      userSet = new Set();
      this.subscribers.set(userId, userSet);
    }
    userSet.add(res);

    const heartbeat = setInterval(() => {
      if (!res.writableEnded) {
        res.write(": ping\n\n");
      }
    }, 25_000);
    heartbeat.unref?.();

    const unsubscribe = () => {
      clearInterval(heartbeat);
      const set = this.subscribers.get(userId);
      if (set) {
        set.delete(res);
        if (set.size === 0) {
          this.subscribers.delete(userId);
        }
      }
    };

    res.on("close", unsubscribe);
    return unsubscribe;
  }

  publish(userId: string, event: SelfHostedRelayPresenceEvent): void {
    const userSet = this.subscribers.get(userId);
    if (!userSet || userSet.size === 0) return;
    const payload = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const res of userSet) {
      if (!res.writableEnded) {
        res.write(payload);
      }
    }
  }

  closeAll(): void {
    for (const userSet of this.subscribers.values()) {
      for (const res of userSet) {
        if (!res.writableEnded) {
          res.end();
        }
      }
    }
    this.subscribers.clear();
  }
}
