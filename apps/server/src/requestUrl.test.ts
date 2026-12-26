import { assert, it } from "@effect/vitest";
import * as Option from "effect/Option";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import { publicRequestBaseUrl, publicRequestUrl, requestUrl } from "./requestUrl.ts";

const relayed = (path: string) =>
  HttpServerRequest.fromWeb(
    new Request(`http://127.0.0.1:3773${path}`, {
      headers: {
        host: "127.0.0.1:3773",
        "x-forwarded-proto": "https",
        "x-forwarded-host": "relay.example.com",
        "x-forwarded-prefix": "/e/env-1",
      },
    }),
  );

it("keeps the server's own path behind a path-prefixed relay so routes still match", () => {
  const url = Option.getOrThrow(requestUrl(relayed("/api/assets/token/file.apk?x=1")));
  assert.strictEqual(url.href, "https://relay.example.com/api/assets/token/file.apk?x=1");
});

it("reports the client-addressed URL, prefix included, for DPoP htu checks", () => {
  const url = Option.getOrThrow(publicRequestUrl(relayed("/ws?x=1")));
  assert.strictEqual(url.href, "https://relay.example.com/e/env-1/ws?x=1");
});

it("does not add the prefix twice", () => {
  const url = Option.getOrThrow(publicRequestUrl(relayed("/e/env-1/ws")));
  assert.strictEqual(url.pathname, "/e/env-1/ws");
});

it("computes the client-visible base URL with and without a valid forwarded prefix", () => {
  assert.strictEqual(
    Option.getOrThrow(publicRequestBaseUrl(relayed("/oauth/mcp/token"))),
    "https://relay.example.com/e/env-1",
  );
  const direct = HttpServerRequest.fromWeb(
    new Request("http://127.0.0.1:3773/oauth/mcp/token", {
      headers: { host: "127.0.0.1:3773" },
    }),
  );
  assert.strictEqual(Option.getOrThrow(publicRequestBaseUrl(direct)), "http://127.0.0.1:3773");

  const traversal = HttpServerRequest.fromWeb(
    new Request("http://127.0.0.1:3773/oauth/mcp/token", {
      headers: {
        host: "127.0.0.1:3773",
        "x-forwarded-proto": "https",
        "x-forwarded-host": "relay.example.com",
        "x-forwarded-prefix": "/e/../other",
      },
    }),
  );
  assert.strictEqual(
    Option.getOrThrow(publicRequestBaseUrl(traversal)),
    "https://relay.example.com",
  );
});
