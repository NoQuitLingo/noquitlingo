import React from "react";
import { Text } from "react-native";
import { render, screen } from "@testing-library/react-native";
import { FadeInDown, ReduceMotion } from "react-native-reanimated";

import { motionTokens } from "../../styles/tokens";
import { ContentEntrance } from "./ContentEntrance";

describe("ContentEntrance", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("uses the shared native motion contract for content entry", () => {
    const durationSpy = jest.spyOn(FadeInDown, "duration");
    const delaySpy = jest.spyOn(FadeInDown, "delay");
    const initialValuesSpy = jest.spyOn(FadeInDown, "withInitialValues");
    const reduceMotionSpy = jest.spyOn(FadeInDown, "reduceMotion");

    render(
      <ContentEntrance index={2} testID="content-entrance">
        <Text>Home content</Text>
      </ContentEntrance>,
    );

    expect(screen.getByText("Home content")).toBeTruthy();
    expect(screen.getByTestId("content-entrance").props.entering).toBeTruthy();
    expect(durationSpy).toHaveBeenCalledWith(motionTokens.duration.standard);
    expect(delaySpy).toHaveBeenCalledWith(motionTokens.stagger.section * 2);
    expect(initialValuesSpy).toHaveBeenCalledWith({
      opacity: 0,
      transform: [{ translateY: motionTokens.distance.entrance }],
    });
    expect(reduceMotionSpy).toHaveBeenCalledWith(ReduceMotion.System);
  });

  it("renders statically when entry motion is disabled", () => {
    const durationSpy = jest.spyOn(FadeInDown, "duration");

    render(
      <ContentEntrance animate={false} testID="content-entrance">
        <Text>Static content</Text>
      </ContentEntrance>,
    );

    expect(screen.getByText("Static content")).toBeTruthy();
    expect(
      screen.getByTestId("content-entrance").props.entering,
    ).toBeUndefined();
    expect(durationSpy).not.toHaveBeenCalled();
  });

  it("caps stagger delay for large section indexes", () => {
    const delaySpy = jest.spyOn(FadeInDown, "delay");

    render(
      <ContentEntrance index={20}>
        <Text>Late content</Text>
      </ContentEntrance>,
    );

    expect(delaySpy).toHaveBeenCalledWith(motionTokens.stagger.section * 3);
  });
});
