import { expect, it } from "vitest";
import { readPairingQr } from "./extension-pairing";

it("accepts the extension's NoQuitLingo QR only for the selected server", () => {
  const origin = "https://pairing.example";
  const qr = { type: "noquitlingo-pairing-v1", origin, code: "ABCDWXYZ" };
  const payload = JSON.stringify(qr);

  expect(readPairingQr(payload, origin)).toEqual({ code: "ABCDWXYZ" });
  expect(readPairingQr(payload, "https://another.example")).toEqual({
    error: "auth:extension.wrongServer",
  });
  expect(
    readPairingQr(JSON.stringify({ ...qr, type: "pairing-v1" }), origin),
  ).toEqual({ error: "auth:extension.invalidQr" });
});
