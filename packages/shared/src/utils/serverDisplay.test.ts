import { describe, expect, it } from "vitest";

import { getServerHostLabel, isLocalServerAddress } from "./serverDisplay";

describe("server display labels", () => {
  it("shows only the host from a configured server address", () => {
    expect(
      getServerHostLabel(
        "https://reader:secret@learn.example.com/private?token=hidden",
      ),
    ).toBe("learn.example.com");
  });

  it("falls back instead of rendering malformed addresses or paths", () => {
    expect(getServerHostLabel("C:/private/server.txt", "Unknown server")).toBe(
      "Unknown server",
    );
    expect(getServerHostLabel("https://", "Unknown server")).toBe(
      "Unknown server",
    );
  });

  it("recognizes loopback server addresses", () => {
    expect(isLocalServerAddress("http://127.0.0.1:8000")).toBe(true);
    expect(isLocalServerAddress("https://learn.example.com")).toBe(false);
  });
});
