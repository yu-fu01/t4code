// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-console -- Self-hosted relay/auth module runs directly on standard Node/Web APIs outside Effect runtime.
import * as NodeCrypto from "node:crypto";
import type { SelfHostedRelayRole } from "@t3tools/contracts/relay";
import { loadRelayServerConfig } from "./config.ts";
import { hashPassword } from "./crypto.ts";
import { RelayDatabase } from "./db.ts";
import { createRelayServer } from "./server.ts";

function printHelp(): void {
  console.log(`t4-relay - Self-hosted relay server for T4 Code

Usage:
  t4-relay serve
  t4-relay user create <username> <password> [--admin]
  t4-relay user passwd <username> <new-password>
  t4-relay user disable <username>
  t4-relay user enable <username>
  t4-relay user delete <username>
  t4-relay user list

Environment variables:
  T4_RELAY_HOST                Bind host (default: 0.0.0.0)
  T4_RELAY_PORT                Bind port (default: 8787)
  T4_RELAY_DATA_DIR            Data directory (default: ~/.t4-relay)
  T4_RELAY_DB_PATH             SQLite path (default: <DATA_DIR>/relay.sqlite)
  T4_RELAY_PUBLIC_URL          Public URL (e.g. https://relay.example.com or http://1.2.3.4:8787)
  T4_RELAY_REGISTRATION_MODE   closed (default) | open
  T4_RELAY_ADMIN_USER          Optional initial admin username
  T4_RELAY_ADMIN_PASSWORD      Optional initial admin password
`);
}

export async function runRelayCli(argv: ReadonlyArray<string>): Promise<void> {
  const [command, subcommand, ...rest] = argv;
  const config = loadRelayServerConfig();

  if (!command || command === "serve") {
    const relay = createRelayServer(config);
    const listening = await relay.start();
    const userCount = relay.db.countUsers();
    console.log(`[t4-relay] Listening on ${listening.host}:${listening.port} (${listening.url})`);
    console.log(`[t4-relay] Database: ${config.dbPath}`);
    console.log(`[t4-relay] Registration mode: ${config.registrationMode} | Users: ${userCount}`);
    if (userCount === 0) {
      console.log(
        `[t4-relay] No users yet. Create an admin account with:\n  t4-relay user create <username> <password> --admin`,
      );
    }

    const shutdown = async (signal: string) => {
      console.log(`\n[t4-relay] Received ${signal}, shutting down...`);
      await relay.stop();
      process.exit(0);
    };
    process.on("SIGINT", () => void shutdown("SIGINT"));
    process.on("SIGTERM", () => void shutdown("SIGTERM"));
    return;
  }

  if (command === "help" || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  if (command === "user") {
    const db = new RelayDatabase(config.dbPath);
    try {
      switch (subcommand) {
        case "create": {
          const username = rest[0]?.trim();
          const password = rest[1];
          const isAdmin = rest.includes("--admin");
          if (!username || !password) {
            console.error("Usage: t4-relay user create <username> <password> [--admin]");
            process.exitCode = 1;
            return;
          }
          if (password.length < 6) {
            console.error("Password must be at least 6 characters.");
            process.exitCode = 1;
            return;
          }
          if (db.findUserByUsername(username)) {
            console.error(`User "${username}" already exists.`);
            process.exitCode = 1;
            return;
          }
          const role: SelfHostedRelayRole = isAdmin ? "admin" : "user";
          const created = db.createUser({
            id: `usr_${NodeCrypto.randomUUID()}`,
            username,
            passwordHash: hashPassword(password),
            role,
            createdAt: new Date().toISOString(),
          });
          console.log(`Created ${created.role} account "${created.username}" (${created.id}).`);
          return;
        }
        case "passwd": {
          const username = rest[0]?.trim();
          const password = rest[1];
          if (!username || !password || password.length < 6) {
            console.error("Usage: t4-relay user passwd <username> <new-password (min 6 chars)>");
            process.exitCode = 1;
            return;
          }
          const user = db.findUserByUsername(username);
          if (!user) {
            console.error(`User "${username}" not found.`);
            process.exitCode = 1;
            return;
          }
          db.updateUserPassword(user.id, hashPassword(password));
          db.revokeSessionsForUser(user.id, new Date().toISOString());
          console.log(`Updated password for "${user.username}" and revoked active sessions.`);
          return;
        }
        case "disable":
        case "enable": {
          const username = rest[0]?.trim();
          if (!username) {
            console.error(`Usage: t4-relay user ${subcommand} <username>`);
            process.exitCode = 1;
            return;
          }
          const user = db.findUserByUsername(username);
          if (!user) {
            console.error(`User "${username}" not found.`);
            process.exitCode = 1;
            return;
          }
          const disabled = subcommand === "disable";
          db.setUserDisabled(user.id, disabled);
          if (disabled) {
            db.revokeSessionsForUser(user.id, new Date().toISOString());
          }
          console.log(`${disabled ? "Disabled" : "Enabled"} user "${user.username}".`);
          return;
        }
        case "delete": {
          const username = rest[0]?.trim();
          if (!username) {
            console.error("Usage: t4-relay user delete <username>");
            process.exitCode = 1;
            return;
          }
          const user = db.findUserByUsername(username);
          if (!user) {
            console.error(`User "${username}" not found.`);
            process.exitCode = 1;
            return;
          }
          db.deleteUser(user.id);
          console.log(`Deleted user "${user.username}".`);
          return;
        }
        case "list": {
          const users = db.listUsers();
          if (users.length === 0) {
            console.log("No users registered.");
            return;
          }
          for (const u of users) {
            console.log(
              `${u.username}\trole=${u.role}\tstatus=${u.disabled ? "disabled" : "active"}\tid=${u.id}\tcreated=${u.createdAt}`,
            );
          }
          return;
        }
        default:
          printHelp();
          process.exitCode = 1;
          return;
      }
    } finally {
      db.close();
    }
  }

  printHelp();
  process.exitCode = 1;
}
