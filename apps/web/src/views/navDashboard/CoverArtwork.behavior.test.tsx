import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ImgHTMLAttributes } from "react";
import { expect, it, vi } from "vitest";
import { CoverArtwork } from "./coverCard";

vi.mock("../../components/CachedImage", () => ({
  default: (props: ImgHTMLAttributes<HTMLImageElement>) => <img {...props} />,
}));

it("keeps the old preview until the replacement bitmap is decoded", async () => {
  let finish!: () => void;
  const ready = vi.fn();
  render(
    <CoverArtwork
      src="new.jpg"
      alt="Replacement"
      className="cover"
      onReady={ready}
    />,
  );
  const image = screen.getByAltText("Replacement");
  Object.defineProperty(image, "decode", {
    value: () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  });
  fireEvent.load(image);
  expect(ready).not.toHaveBeenCalled();
  await act(async () => finish());
  expect(ready).toHaveBeenCalledOnce();
});
