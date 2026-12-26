// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Self-hosted relay/auth module runs directly on standard Node/Web APIs outside Effect runtime.
import * as NodeCrypto from "node:crypto";
import type { SelfHostedRelayRole } from "@t3tools/contracts/relay";
import type { RelayDatabase } from "./db.ts";

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

export interface RelayKeyPair {
  readonly privateKeyPem: string;
  readonly publicKeyPem: string;
  readonly privateKey: NodeCrypto.KeyObject;
  readonly publicKey: NodeCrypto.KeyObject;
}

export interface UserAccessTokenClaims {
  readonly sub: string;
  readonly username: string;
  readonly role: SelfHostedRelayRole;
  readonly iss: string;
  readonly iat: number;
  readonly exp: number;
  readonly jti: string;
}

export interface DpopAccessTokenClaims {
  readonly sub: string;
  readonly iss: string;
  readonly aud: string;
  readonly scope: string;
  readonly client_id: string;
  readonly cnf: { readonly jkt: string };
  readonly iat: number;
  readonly exp: number;
  readonly jti: string;
}

export function hashPassword(password: string): string {
  const salt = NodeCrypto.randomBytes(16).toString("hex");
  const derived = NodeCrypto.scryptSync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  }).toString("hex");
  return `scrypt:${SCRYPT_N}:${SCRYPT_R}:${SCRYPT_P}:${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(":");
  if (parts.length !== 6 || parts[0] !== "scrypt") {
    return false;
  }
  const n = Number.parseInt(parts[1] ?? "", 10);
  const r = Number.parseInt(parts[2] ?? "", 10);
  const p = Number.parseInt(parts[3] ?? "", 10);
  const salt = parts[4] ?? "";
  const expectedHex = parts[5] ?? "";
  if (!Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p) || !salt || !expectedHex) {
    return false;
  }
  const expected = Buffer.from(expectedHex, "hex");
  const actual = NodeCrypto.scryptSync(password, salt, expected.length, { N: n, r, p });
  return actual.length === expected.length && NodeCrypto.timingSafeEqual(actual, expected);
}

export function sha256Hex(value: string): string {
  return NodeCrypto.createHash("sha256").update(value).digest("hex");
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length > 0 && left.length === right.length && NodeCrypto.timingSafeEqual(left, right);
}

export function randomToken(bytes = 32): string {
  return NodeCrypto.randomBytes(bytes).toString("base64url");
}

export function getOrCreateRelayKeyPair(db: RelayDatabase): RelayKeyPair {
  let privateKeyPem = db.getMeta("ed25519_private_key_pem");
  let publicKeyPem = db.getMeta("ed25519_public_key_pem");
  if (!privateKeyPem || !publicKeyPem) {
    const pair = NodeCrypto.generateKeyPairSync("ed25519");
    privateKeyPem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    publicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
    db.setMeta("ed25519_private_key_pem", privateKeyPem);
    db.setMeta("ed25519_public_key_pem", publicKeyPem);
  }
  return {
    privateKeyPem,
    publicKeyPem,
    privateKey: NodeCrypto.createPrivateKey(privateKeyPem),
    publicKey: NodeCrypto.createPublicKey(publicKeyPem),
  };
}

function base64UrlEncodeJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function base64UrlDecodeJson<T>(segment: string): T | null {
  try {
    return JSON.parse(Buffer.from(segment, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}

export function signEdDsaJwt(
  privateKey: NodeCrypto.KeyObject,
  typ: string,
  payload: Readonly<Record<string, unknown>>,
): string {
  const headerSegment = base64UrlEncodeJson({ alg: "EdDSA", typ });
  const payloadSegment = base64UrlEncodeJson(payload);
  const signingInput = `${headerSegment}.${payloadSegment}`;
  const signature = NodeCrypto.sign(null, Buffer.from(signingInput, "utf8"), privateKey);
  return `${signingInput}.${signature.toString("base64url")}`;
}

export function verifyEdDsaJwt<T extends { readonly exp?: number; readonly iat?: number }>(
  publicKey: NodeCrypto.KeyObject,
  token: string,
  expectedTyp?: string,
  clockSkewSeconds = 60,
): T | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerSegment, payloadSegment, sigSegment] = parts;
  if (!headerSegment || !payloadSegment || !sigSegment) return null;

  const header = base64UrlDecodeJson<{ alg?: string; typ?: string }>(headerSegment);
  if (!header || header.alg !== "EdDSA") return null;
  if (expectedTyp && header.typ !== expectedTyp) return null;

  const signingInput = `${headerSegment}.${payloadSegment}`;
  let signature: Buffer;
  try {
    signature = Buffer.from(sigSegment, "base64url");
  } catch {
    return null;
  }
  const ok = NodeCrypto.verify(null, Buffer.from(signingInput, "utf8"), publicKey, signature);
  if (!ok) return null;

  const payload = base64UrlDecodeJson<T>(payloadSegment);
  if (!payload || typeof payload !== "object") return null;

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (typeof payload.exp === "number" && payload.exp + clockSkewSeconds < nowSeconds) {
    return null;
  }
  if (typeof payload.iat === "number" && payload.iat - clockSkewSeconds > nowSeconds) {
    return null;
  }
  return payload;
}

export function verifyEdDsaJwtWithPem<T extends { readonly exp?: number; readonly iat?: number }>(
  publicKeyPem: string,
  token: string,
  expectedTyp?: string,
): T | null {
  try {
    const publicKey = NodeCrypto.createPublicKey(publicKeyPem.replace(/\\n/gu, "\n").trim());
    return verifyEdDsaJwt<T>(publicKey, token, expectedTyp);
  } catch {
    return null;
  }
}
