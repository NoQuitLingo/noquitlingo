import { act, renderHook } from "@testing-library/react-native";
import { useReadingFlowExit } from "./useReadingFlowExit";

let mockRootRoutes: string[];
const mockRootNavigation = {
  canGoBack: () => mockRootRoutes.length > 1,
  goBack: () => mockRootRoutes.pop(),
};
const mockChapterNavigation = { canGoBack: () => true, goBack: jest.fn() };
const mockRouter = { replace: jest.fn() };

jest.mock("expo-router", () => ({
  useNavigation: (parent?: string) =>
    parent === "/" ? mockRootNavigation : mockChapterNavigation,
  useRouter: () => mockRouter,
}));

beforeEach(() => jest.clearAllMocks());

it.each(["Library", "Home"])(
  "leaves the whole Reading stack for its %s origin",
  (origin) => {
    mockRootRoutes = [origin, "Reading"];
    const { result } = renderHook(() => useReadingFlowExit());
    act(() => result.current());
    expect(mockRootRoutes).toEqual([origin]);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  },
);

it("uses the normal Reading Back fallback for a directly opened route", () => {
  mockRootRoutes = ["Reading"];
  const { result } = renderHook(() => useReadingFlowExit());
  act(() => result.current());
  expect(mockRouter.replace).toHaveBeenCalledWith("/(tabs)/library");
});
