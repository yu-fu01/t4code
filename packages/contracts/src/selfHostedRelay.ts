import * as Schema from "effect/Schema";
import { EnvironmentId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const SelfHostedRelayRole = Schema.Literals(["admin", "user"]);
export type SelfHostedRelayRole = typeof SelfHostedRelayRole.Type;

export const SelfHostedRelayRegistrationMode = Schema.Literals(["closed", "open"]);
export type SelfHostedRelayRegistrationMode = typeof SelfHostedRelayRegistrationMode.Type;

export const SelfHostedRelayUser = Schema.Struct({
  id: TrimmedNonEmptyString,
  username: TrimmedNonEmptyString,
  role: SelfHostedRelayRole,
  disabled: Schema.Boolean,
  createdAt: TrimmedNonEmptyString,
});
export type SelfHostedRelayUser = typeof SelfHostedRelayUser.Type;

export const SelfHostedRelayServerInfo = Schema.Struct({
  service: Schema.Literal("t4-relay"),
  version: TrimmedNonEmptyString,
  registrationMode: SelfHostedRelayRegistrationMode,
  providerKind: Schema.Literal("t3_relay"),
});
export type SelfHostedRelayServerInfo = typeof SelfHostedRelayServerInfo.Type;

export const SelfHostedRelayLoginRequest = Schema.Struct({
  username: TrimmedNonEmptyString,
  password: Schema.String.check(Schema.isMinLength(1)),
  deviceLabel: Schema.optional(TrimmedNonEmptyString),
});
export type SelfHostedRelayLoginRequest = typeof SelfHostedRelayLoginRequest.Type;

export const SelfHostedRelayRegisterRequest = Schema.Struct({
  username: TrimmedNonEmptyString,
  password: Schema.String.check(Schema.isMinLength(6)),
  deviceLabel: Schema.optional(TrimmedNonEmptyString),
});
export type SelfHostedRelayRegisterRequest = typeof SelfHostedRelayRegisterRequest.Type;

export const SelfHostedRelayLoginResponse = Schema.Struct({
  user: SelfHostedRelayUser,
  accessToken: TrimmedNonEmptyString,
  refreshToken: TrimmedNonEmptyString,
  expiresIn: Schema.Int.check(Schema.isGreaterThan(0)),
});
export type SelfHostedRelayLoginResponse = typeof SelfHostedRelayLoginResponse.Type;

export const SelfHostedRelayRefreshRequest = Schema.Struct({
  refreshToken: TrimmedNonEmptyString,
});
export type SelfHostedRelayRefreshRequest = typeof SelfHostedRelayRefreshRequest.Type;

export const SelfHostedRelayRefreshResponse = SelfHostedRelayLoginResponse;
export type SelfHostedRelayRefreshResponse = typeof SelfHostedRelayRefreshResponse.Type;

export const SelfHostedRelayLogoutRequest = Schema.Struct({
  refreshToken: Schema.optional(TrimmedNonEmptyString),
});
export type SelfHostedRelayLogoutRequest = typeof SelfHostedRelayLogoutRequest.Type;

export const SelfHostedRelayMeResponse = Schema.Struct({
  user: SelfHostedRelayUser,
});
export type SelfHostedRelayMeResponse = typeof SelfHostedRelayMeResponse.Type;

export const SelfHostedRelayCreateUserRequest = Schema.Struct({
  username: TrimmedNonEmptyString,
  password: Schema.String.check(Schema.isMinLength(6)),
  role: Schema.optional(SelfHostedRelayRole),
});
export type SelfHostedRelayCreateUserRequest = typeof SelfHostedRelayCreateUserRequest.Type;

export const SelfHostedRelayCreateUserResponse = Schema.Struct({
  user: SelfHostedRelayUser,
});
export type SelfHostedRelayCreateUserResponse = typeof SelfHostedRelayCreateUserResponse.Type;

export const SelfHostedRelayListUsersResponse = Schema.Struct({
  users: Schema.Array(SelfHostedRelayUser),
});
export type SelfHostedRelayListUsersResponse = typeof SelfHostedRelayListUsersResponse.Type;

export const SelfHostedRelayChangePasswordRequest = Schema.Struct({
  currentPassword: Schema.String.check(Schema.isMinLength(1)),
  newPassword: Schema.String.check(Schema.isMinLength(6)),
});
export type SelfHostedRelayChangePasswordRequest = typeof SelfHostedRelayChangePasswordRequest.Type;

export const SelfHostedRelayPresenceEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("environment_online"),
    environmentId: EnvironmentId,
    timestamp: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    type: Schema.Literal("environment_offline"),
    environmentId: EnvironmentId,
    timestamp: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    type: Schema.Literal("environment_linked"),
    environmentId: EnvironmentId,
    timestamp: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    type: Schema.Literal("environment_unlinked"),
    environmentId: EnvironmentId,
    timestamp: TrimmedNonEmptyString,
  }),
]);
export type SelfHostedRelayPresenceEvent = typeof SelfHostedRelayPresenceEvent.Type;
