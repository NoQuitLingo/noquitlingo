import { expect, it } from "vitest";
import type { LayoutChangeEvent } from "react-native";
import { ReviewRailCoverHandoff } from "./reviewRailCoverHandoff";

it("keeps drawn covers until every visible replacement displays or is withdrawn", () => {
  const gate = new ReviewRailCoverHandoff();
  const header = (id: string, initial?: string) => {
    const cover = gate.header(id, `art/${id}`, initial);
    cover.mount();
    return cover;
  };
  header("one", "M").onDisplay();
  header("two", "M").onDisplay();
  header("no-picture-yet", "M");
  const below = header("below", "M");
  below.onDisplay();
  below.onLayout?.({
    nativeEvent: { layout: { y: 400 } },
  } as LayoutChangeEvent);
  header("elsewhere", "A").onDisplay();

  expect(gate.canReveal("M", 400)).toBe(false);
  header("one").onDisplay();
  const two = header("two");
  // A mounted header and an admitted URI are not native display receipts.
  expect(gate.canReveal("M", 400)).toBe(false);
  two.onDisplay();
  expect(gate.canReveal("M", 400)).toBe(true);
  two.onDisplayReset();
  expect(gate.canReveal("M", 400)).toBe(false);
  two.onUnavailable();
  expect(gate.canReveal("M", 400)).toBe(true);
});

it("does not reuse a retired header's display or retain a superseded cover", () => {
  const gate = new ReviewRailCoverHandoff();
  const preview = gate.header("one", "art-v1", "A");
  preview.mount();
  preview.onDisplay();
  const old = gate.header("one", "art-v1");
  const unmountOld = old.mount();
  old.onDisplay();
  const next = gate.header("one", "art-v1");
  const unmountNext = next.mount();
  unmountOld();
  old.onDisplay(); // Late native callback for a previously used list cell.
  expect(gate.canReveal("A", 400)).toBe(false);
  unmountNext();
  gate.header("one", "art-v2").mount();
  expect(gate.canReveal("A", 400)).toBe(true);
});
