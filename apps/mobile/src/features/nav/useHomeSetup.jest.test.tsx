import { act, renderHook } from "@testing-library/react-native";
import { mobileMMKV } from "../../lib/mmkvStorage";
import { startHomeSetup, useHomeSetup } from "./useHomeSetup";

const scope = '["https://first.example", "first-account"]';
const populated = { scope, isEmpty: false };

beforeEach(() => mobileMMKV.clearAll());

it("keeps a populated Home usable until registration explicitly starts setup", () => {
  const view = renderHook(useHomeSetup, { initialProps: populated });
  expect(view.result.current.step).toBeNull();

  act(() => startHomeSetup(scope));
  expect(view.result.current.step).toBe("book");
  expect(view.result.current.bookAdded).toBe(false);

  act(() => view.result.current.save("podcasts-with-book"));
  view.unmount();
  const resumed = renderHook(useHomeSetup, { initialProps: populated });
  expect(resumed.result.current.step).toBe("podcasts");
  expect(resumed.result.current.bookAdded).toBe(true);
});

it("keeps fileless progression and completion within the admitted account", () => {
  const view = renderHook(useHomeSetup, { initialProps: populated });
  expect(view.result.current.step).toBeNull();
  view.rerender({ scope, isEmpty: true });
  expect(view.result.current.step).toBe("book");
  act(() => view.result.current.save("podcasts"));
  expect(view.result.current.step).toBe("podcasts");
  expect(view.result.current.bookAdded).toBe(false);
  act(() => view.result.current.save("complete"));
  // An upload can become ready while the user finishes with a podcast.
  act(() => view.result.current.save("podcasts-with-book"));
  expect(view.result.current.step).toBeNull();

  view.rerender({ scope: null, isEmpty: true });
  expect(view.result.current.step).toBeNull();
  view.rerender({
    scope: '["https://first.example", "second-account"]',
    isEmpty: true,
  });
  expect(view.result.current.step).toBe("book");
  view.rerender({ scope, isEmpty: true });
  expect(view.result.current.step).toBeNull();
});
