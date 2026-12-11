// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalFetch:off
import { afterEach, describe, expect, it } from "vite-plus/test";
import { loadRelayServerConfig } from "../../../../apps/relay/src/config.ts";
import { createRelayServer, type RunningRelayServer } from "../../../../apps/relay/src/server.ts";
import { SelfHostedRelaySessionManager } from "./selfHostedSession.ts";

describe("SelfHostedRelaySessionManager", () => {
  const servers: Array<RunningRelayServer> = [];

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      await server.stop();
    }
  });

  function makeMemoryStorage() {
    let raw: string | null = null;
    return {
      read: () => raw,
      write: (value: string) => {
        raw = value;
      },
      remove: () => {
        raw = null;
      },
    };
  }

  it("signs in, persists, hydrates, creates users, and signs out against a real t4-relay", async () => {
    const relay = createRelayServer(
      loadRelayServerConfig({
        T4_RELAY_HOST: "127.0.0.1",
        T4_RELAY_PORT: "0",
        T4_RELAY_DB_PATH: ":memory:",
        T4_RELAY_ADMIN_USER: "admin",
        T4_RELAY_ADMIN_PASSWORD: "secret-password",
      }),
    );
    servers.push(relay);
    const { url } = await relay.start();

    const storage = makeMemoryStorage();
    const manager = new SelfHostedRelaySessionManager({ storage });
    manager.hydrateSync();
    expect(manager.getSnapshot().isLoaded).toBe(true);
    expect(manager.getSnapshot().isSignedIn).toBe(false);

    const user = await manager.signIn({
      serverUrl: url.replace(/^http:\/\//, ""),
      username: "admin",
      password: "secret-password",
    });
    expect(user.username).toBe("admin");
    expect(user.role).toBe("admin");
    expect(manager.getActiveServerUrl()).toBe(url);
    expect(await manager.getValidAccessToken()).toBeTruthy();

    const created = await manager.createUser({ username: "teammate", password: "password-2" });
    expect(created.username).toBe("teammate");
    const users = await manager.listUsers();
    expect(users.map((u) => u.username)).toEqual(["admin", "teammate"]);

    // A fresh manager restores the persisted session from storage
    const restored = new SelfHostedRelaySessionManager({ storage });
    restored.hydrateSync();
    expect(restored.getSnapshot().isSignedIn).toBe(true);
    expect(restored.getSnapshot().user?.username).toBe("admin");
    expect(restored.getActiveServerUrl()).toBe(url);

    await restored.signOut();
    expect(restored.getSnapshot().isSignedIn).toBe(false);
    expect(restored.getSnapshot().lastServerUrl).toBe(url);
  });
});
