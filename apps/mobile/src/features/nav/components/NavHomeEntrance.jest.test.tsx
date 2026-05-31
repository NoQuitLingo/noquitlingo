import React from "react";
import { Animated, Text } from "react-native";
import { render, screen } from "@testing-library/react-native";

import { NavHomeEntrance } from "./NavHomeEntrance";

describe("NavHomeEntrance", () => {
  it("animates home content in with native opacity and vertical motion", () => {
    const timingSpy = jest.spyOn(Animated, "timing");
    const parallelSpy = jest.spyOn(Animated, "parallel");

    const view = render(
      <NavHomeEntrance index={2}>
        <Text>Continue Learning</Text>
      </NavHomeEntrance>,
    );

    expect(screen.getByText("Continue Learning")).toBeTruthy();
    expect(JSON.stringify(view.root.props.style)).toContain("translateY");
    expect(timingSpy).toHaveBeenCalledTimes(2);
    expect(
      timingSpy.mock.calls.every(([, config]) =>
        JSON.stringify(config).includes('"useNativeDriver":true'),
      ),
    ).toBe(true);
    expect(
      timingSpy.mock.calls.every(([, config]) =>
        JSON.stringify(config).includes('"delay":120'),
      ),
    ).toBe(true);
    expect(parallelSpy).toHaveBeenCalledTimes(1);
  });
});
