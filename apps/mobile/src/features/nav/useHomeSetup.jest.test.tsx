import { act, renderHook } from "@testing-library/react-native";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";
import { mobileMMKV } from "../../lib/mmkvStorage";
import {
  startHomeSetup,
  useHomeSetup,
  useIsHomeSetupVisible,
} from "./useHomeSetup";

let mockPathname: string;
let mockCache: ClientReadCache;
jest.mock("expo-router", () => ({ usePathname: () => mockPathname }));
jest.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));

const scope = '["https://first.example", "first-account"]';
const populated = { scope, isEmpty: false };

beforeEach(() => {
  mobileMMKV.clearAll();
  mockPathname = "/nav";
  mockCache = new ClientReadCache(createMemoryCacheStorage());
  mockCache.setScope(scope);
});

it("keeps a populated Home usable until registration explicitly starts setup", () => {
  const view = renderHook(useHomeSetup, { initialProps: populated });
  expect(view.result.current.step).toBeNull();

  act(() => startHomeSetup(scope));
  expect(view.result.current.step).toBe("intro");
  act(() => view.result.current.save("book"));
  act(() => startHomeSetup(scope)); // A repeated handoff must not rewind an existing guide.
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
  expect(view.result.current.step).toBe("intro");
  act(() => view.result.current.save("book"));
  act(() => view.result.current.save("podcasts"));
  expect(view.result.current.step).toBe("podcasts");
  expect(view.result.current.bookAdded).toBe(false);
  act(() => view.result.current.save("ai-consent"));
  // An upload can become ready while the user is deciding on AI permissions.
  act(() => view.result.current.save("podcasts-with-book"));
  expect(view.result.current.step).toBe("ai-consent");
  act(() => view.result.current.save("complete"));
  expect(view.result.current.step).toBeNull();

  view.rerender({ scope: null, isEmpty: true });
  expect(view.result.current.step).toBeNull();
  view.rerender({
    scope: '["https://first.example", "second-account"]',
    isEmpty: true,
  });
  expect(view.result.current.step).toBe("intro");
  view.rerender({ scope, isEmpty: true });
  expect(view.result.current.step).toBeNull();
});

it("replays a completed guide only for its admitted account and resumes at AI permissions", () => {
  const view = renderHook(useHomeSetup, { initialProps: populated });
  act(() => startHomeSetup(scope));
  act(() => view.result.current.save("complete"));
  const { restart } = view.result.current;

  mockCache.setScope('["https://first.example", "second-account"]');
  act(restart);
  expect(view.result.current.step).toBeNull();
  mockCache.setScope(scope);
  act(restart);
  expect(view.result.current.step).toBe("book");
  act(() => view.result.current.save("podcasts-with-book"));
  expect(view.result.current).toMatchObject({
    step: "podcasts",
    bookAdded: true,
    isRevisiting: true,
  });
  act(() => view.result.current.save("ai-consent"));
  view.unmount();

  const resumed = renderHook(useHomeSetup, { initialProps: populated });
  expect(resumed.result.current).toMatchObject({
    step: "ai-consent",
    isRevisiting: true,
  });
  act(() => resumed.result.current.save("podcasts-with-book"));
  expect(resumed.result.current.step).toBe("ai-consent");
  act(() => resumed.result.current.save("complete"));
  expect(resumed.result.current.step).toBeNull();
});

it("hides Home chrome for pending setup steps on the active Home route", () => {
  const setup = renderHook(useHomeSetup, { initialProps: populated });
  const visibility = renderHook(useIsHomeSetupVisible);
  expect(visibility.result.current).toBe(false);

  act(() => startHomeSetup(scope));
  expect(visibility.result.current).toBe(true);
  act(() => setup.result.current.save("podcasts"));
  expect(visibility.result.current).toBe(true);
  act(() => setup.result.current.save("ai-consent"));
  expect(visibility.result.current).toBe(true);

  mockPathname = "/stats";
  visibility.rerender(undefined);
  expect(visibility.result.current).toBe(false);
  mockPathname = "/nav";
  visibility.rerender(undefined);
  expect(visibility.result.current).toBe(true);

  act(() => setup.result.current.save("complete"));
  expect(visibility.result.current).toBe(false);
});
