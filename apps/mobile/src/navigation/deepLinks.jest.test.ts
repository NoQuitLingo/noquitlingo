import { renderRouter } from "expo-router/testing-library";

it("opens a Reading deep link with its decoded query parameters", () => {
  const reading = renderRouter(
    { "reading/[id]": () => null },
    {
      initialUrl:
        "/reading/lesson-a?source=Alice%20%26%20Bob&title=%E5%9B%BE%E4%B9%A6&tag=one&tag=two&symbol=%2B",
    },
  );

  expect(reading.getPathname()).toBe("/reading/lesson-a");
  expect(reading.getSearchParams()).toEqual({
    id: "lesson-a",
    source: "Alice & Bob",
    title: "图书",
    tag: ["one", "two"],
    symbol: "+",
  });
});
