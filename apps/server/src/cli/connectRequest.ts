import { hostRequestCode } from "@t3tools/shared/hostRequest";
import * as RelayClient from "@t3tools/shared/relayClient";
import { parseRelayServerUrlInput } from "@t3tools/shared/relayUrl";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as CliError from "effect/cli/CliError";

import packageJson from "../../package.json" with { type: "json" };
import * as BootService from "../cloud/bootService.ts";
import * as EnvironmentKeys from "../cloud/environmentKeys.ts";
import * as HostEnrollment from "../cloud/HostEnrollment.ts";
import { hasCloudPublicConfig, relayUrlConfig } from "../cloud/publicConfig.ts";
import * as ServerConfig from "../config.ts";
import { isServerOwnershipHeld } from "../serverOwnership.ts";
import { readPersistedServerRuntimeState } from "../serverRuntimeState.ts";
import { projectLocationFlags } from "./config.ts";
import { acquireRelayClientForLink, requireConnectAllowed, runCloudCommand } from "./connect.ts";
import { resolveHostCliHint } from "./invocation.ts";
import * as CliService from "./service.ts";

// An email for T4 Connect; a self-hosted relay addresses accounts by username.
const ADDRESS_PATTERN = /^\S{1,320}$/u;
const ALREADY_LINKED = "This machine is already linked to T4 Connect. Nothing changed.";
const ALREADY_LINKED_JSON = JSON.stringify({ status: "already_linked", message: ALREADY_LINKED });

const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription("Print one JSON object for scripts and agents."),
  Flag.withDefault(false),
);

export const hostRequestFlags = {
  for: Flag.String("for").pipe(
    Flag.withDescription(
      "Ask to add this machine to the T4 Connect account with this email (or username, on a self-hosted relay). Someone signed in to that account approves it from another device. This machine never receives the account's sign-in.",
    ),
    Flag.optional,
  ),
  relay: Flag.String("relay").pipe(
    Flag.withDescription(
      "Self-hosted relay to send the request to, e.g. relay.example.com or http://192.168.1.10:8787. Only with --for.",
    ),
    Flag.optional,
  ),
  json: jsonFlag,
} as const;

const fail = (message: string) =>
  Effect.fail(new CliError.UserError({ cause: "host-request", userMessage: message }));

const codeOf = (record: HostEnrollment.LocalHostRequest) =>
  hostRequestCode({ requestId: record.requestId, hostKeyThumbprint: record.hostKeyThumbprint });

/** The structured result agents read. Never contains a secret or the full address. */
const toJson = (record: HostEnrollment.LocalHostRequest, extra?: Record<string, unknown>) =>
  JSON.stringify(
    {
      requestId: record.requestId,
      status: record.status,
      code: codeOf(record),
      for: record.maskedAddress,
      expiresAt: record.expiresAt,
      lastError: record.lastError,
      ...extra,
    },
    null,
    2,
  );

/** Makes sure something runs the enrollment poller after this command exits. */
const ensureBackgroundServer = Effect.fn("cli.connect.request_service")(function* (
  baseDir: Option.Option<string>,
) {
  const serveCommand = yield* resolveHostCliHint("serve", baseDir);
  const { serverRuntimeStatePath } = yield* ServerConfig.ServerConfig;
  return yield* (yield* BootService.BootService).status.pipe(
    Effect.flatMap((service) =>
      service.supported
        ? CliService.reconcileService().pipe(
            Effect.map((result) =>
              result.changed
                ? CliService.formatServiceChange(result)
                : "Background service running.",
            ),
          )
        : Effect.succeed(
            `No background service on this machine. Keep \`${serveCommand}\` running so it can link after approval.`,
          ),
    ),
    Effect.catch((error) =>
      // `t4 doctor` holds the ownership lock too, but only a server publishes a runtime record.
      readPersistedServerRuntimeState(serverRuntimeStatePath).pipe(
        Effect.map((record) =>
          Option.isSome(record) && isServerOwnershipHeld(serverRuntimeStatePath)
            ? "T4 Code is running here. Keep it running so it can link after approval."
            : `Start \`${serveCommand}\` to finish linking.`,
        ),
        Effect.map((nextStep) => `Background service not ready: ${error.message} ${nextStep}`),
      ),
    ),
  );
});

/**
 * `t4 connect --for <account>`: files a request, makes sure the background server runs, and exits.
 * The server links after approval, even across restarts.
 */
export const requestHostEnrollment = Effect.fn("cli.connect.request_host")(function* (flags: {
  readonly baseDir: Option.Option<string>;
  readonly address: string;
  readonly relay: Option.Option<string>;
  readonly json: boolean;
}) {
  const selfHostedRelayUrl = Option.isSome(flags.relay)
    ? parseRelayServerUrlInput(flags.relay.value)
    : null;
  if (Option.isSome(flags.relay) && selfHostedRelayUrl === null) {
    return yield* fail("Enter a valid relay address, e.g. relay.example.com.");
  }
  if (selfHostedRelayUrl === null && !hasCloudPublicConfig) {
    return yield* fail(
      "T4 Connect is unavailable in this build. Pass --relay <address> to use a self-hosted relay.",
    );
  }
  yield* requireConnectAllowed;
  const address = flags.address.trim();
  if (!ADDRESS_PATTERN.test(address)) {
    return yield* fail("Enter the account's email, or its username on a self-hosted relay.");
  }
  // An existing link stays. Unlinking first is an explicit choice.
  if (yield* HostEnrollment.isLinkedLocally) {
    return yield* Console.log(flags.json ? ALREADY_LINKED_JSON : ALREADY_LINKED);
  }

  // A self-hosted relay tunnels over its own WebSocket and needs no cloudflared.
  if (selfHostedRelayUrl === null) {
    const installed = yield* acquireRelayClientForLink(
      yield* RelayClient.RelayClient,
      () => Effect.succeed(true),
      () => Effect.void,
    );
    if (Option.isNone(installed)) return yield* fail("Could not install the T3 relay client.");
  }

  const record = yield* HostEnrollment.createHostRequest({
    relayUrl: selfHostedRelayUrl ?? (yield* relayUrlConfig),
    address,
    reported: yield* HostEnrollment.hostReported(packageJson.version),
  }).pipe(
    Effect.provide(EnvironmentKeys.layer),
    Effect.catchTags({
      HostEnrollmentRefusedError: (error) => fail(error.message),
      HostEnrollmentUnavailableError: (error) => fail(error.message),
    }),
  );
  const service = yield* ensureBackgroundServer(flags.baseDir);
  const statusCommand = yield* resolveHostCliHint("connect request status", flags.baseDir);
  yield* Console.log(
    flags.json
      ? toJson(record, { service })
      : [
          `Asked to add this machine to the T4 Connect account for ${record.maskedAddress}.`,
          "",
          `  Verification code  ${codeOf(record)}`,
          `  Expires            ${record.expiresAt}`,
          "",
          "On a device signed in to that account, open T4 Connect, check that the code matches, and add the machine.",
          "It connects by itself after approval, even after a restart. This command can exit now.",
          service,
          `Check: \`${statusCommand}\``,
        ].join("\n"),
  );
});

const requireRecord = HostEnrollment.readLocalHostRequest.pipe(
  Effect.filterOrElse(
    (record): record is HostEnrollment.LocalHostRequest => record !== null,
    () => fail("No T4 Connect request on this machine."),
  ),
);

const describeStatus = (record: HostEnrollment.LocalHostRequest) => {
  switch (record.status) {
    case "pending":
      return record.lastError
        ? `Waiting for approval. Last check: ${record.lastError}`
        : "Waiting for approval.";
    case "approved":
      return record.lastError
        ? `Approved. Linking failed and will retry: ${record.lastError}`
        : "Approved. Linking now.";
    case "linked":
      return "Linked. This machine is on T4 Connect.";
    case "cancelled":
      return record.lastError ? `Cancelled. ${record.lastError}` : "Cancelled.";
    case "rejected":
    case "expired":
    case "failed":
      return `${record.status[0]!.toUpperCase()}${record.status.slice(1)}. ${
        record.lastError ?? "Run `t4 connect --for <account>` to ask again."
      }`;
  }
};

const requestStatusCommand = Command.make("status", {
  ...projectLocationFlags,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Show this machine's T4 Connect request."),
  Command.withHandler((flags) =>
    runCloudCommand(
      flags,
      Effect.gen(function* () {
        // The background server keeps this record current. Only expiry is derived here.
        const saved = yield* requireRecord;
        const expired =
          HostEnrollment.isActiveHostRequestStatus(saved.status) &&
          saved.expiresAt <= DateTime.formatIso(yield* DateTime.now);
        const record = expired ? { ...saved, status: "expired" as const, lastError: null } : saved;
        yield* Console.log(
          flags.json
            ? toJson(record)
            : [
                `T4 Connect request for ${record.maskedAddress}`,
                `  Status             ${describeStatus(record)}`,
                `  Verification code  ${codeOf(record)}`,
                `  Expires            ${record.expiresAt}`,
              ].join("\n"),
        );
      }),
      { quietLogs: true },
    ),
  ),
);

const requestCancelCommand = Command.make("cancel", {
  ...projectLocationFlags,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Cancel this machine's T4 Connect request."),
  Command.withHandler((flags) =>
    runCloudCommand(
      flags,
      Effect.gen(function* () {
        const record = yield* requireRecord;
        let next = record;
        if (HostEnrollment.isActiveHostRequestStatus(record.status)) {
          const status = yield* HostEnrollment.cancelHostRequest(record).pipe(
            Effect.provide(EnvironmentKeys.layer),
            Effect.map((view) => view.status),
            Effect.catchTags({
              HostEnrollmentRefusedError: (error) =>
                error.status !== null
                  ? Effect.succeed(error.status)
                  : error.code === "host_request_not_found"
                    ? Effect.succeed("expired" as const)
                    : fail(error.message),
              HostEnrollmentUnavailableError: (error) => fail(error.message),
            }),
          );
          // A spent approval stays with the server, which finishes linking.
          if (status !== "linked") {
            next =
              (yield* HostEnrollment.updateHostRequestIfCurrent(record.requestId, { status })) ??
              record;
          } else {
            next = { ...record, status };
          }
        }
        yield* Console.log(
          flags.json
            ? toJson(next)
            : next.status === "cancelled"
              ? "Request cancelled. It cannot be approved now."
              : `The request was already ${next.status}.`,
        );
      }),
      { quietLogs: true },
    ),
  ),
);

export const connectRequestCommand = Command.make("request").pipe(
  Command.withDescription("Check or cancel a request made with `t4 connect --for`."),
  Command.withSubcommands([requestStatusCommand, requestCancelCommand]),
);
