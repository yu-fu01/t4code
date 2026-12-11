import { describe, expect, it } from "vite-plus/test";
import {
  decodeTunnelFrame,
  decodeTunnelJsonPayload,
  decodeTunnelTextPayload,
  encodeTunnelFrame,
  encodeTunnelJsonFrame,
  encodeTunnelTextFrame,
  filterTunnelHttpHeaders,
  TUNNEL_FRAME_TYPE,
} from "./relayTunnelProtocol.ts";

describe("relayTunnelProtocol", () => {
  it("round-trips binary, JSON, and text frames", () => {
    const jsonFrame = encodeTunnelJsonFrame(TUNNEL_FRAME_TYPE.HTTP_REQ_HEAD, 42, {
      method: "POST",
      path: "/api/auth/token",
      headers: [["content-type", "application/json"]],
    });
    const decodedJson = decodeTunnelFrame(jsonFrame);
    expect(decodedJson?.type).toBe(TUNNEL_FRAME_TYPE.HTTP_REQ_HEAD);
    expect(decodedJson?.streamId).toBe(42);
    expect(decodeTunnelJsonPayload(decodedJson!.payload)).toEqual({
      method: "POST",
      path: "/api/auth/token",
      headers: [["content-type", "application/json"]],
    });

    const binPayload = new Uint8Array([0, 1, 2, 254, 255]);
    const binFrame = encodeTunnelFrame(TUNNEL_FRAME_TYPE.WS_DATA_BIN, 0x00abcdef, binPayload);
    const decodedBin = decodeTunnelFrame(binFrame);
    expect(decodedBin?.type).toBe(TUNNEL_FRAME_TYPE.WS_DATA_BIN);
    expect(decodedBin?.streamId).toBe(0x00abcdef);
    expect(Array.from(decodedBin!.payload)).toEqual([0, 1, 2, 254, 255]);

    const textFrame = encodeTunnelTextFrame(TUNNEL_FRAME_TYPE.WS_DATA_TEXT, 7, "hello 世界");
    const decodedText = decodeTunnelFrame(textFrame);
    expect(decodeTunnelTextPayload(decodedText!.payload)).toBe("hello 世界");
  });

  it("rejects truncated frames and filters hop-by-hop headers", () => {
    expect(decodeTunnelFrame(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(
      filterTunnelHttpHeaders([
        ["Host", "relay.example.com"],
        ["Connection", "keep-alive"],
        ["Authorization", "Bearer abc"],
        ["Transfer-Encoding", "chunked"],
      ]),
    ).toEqual([["authorization", "Bearer abc"]]);
  });
});
