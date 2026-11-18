import { render, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import { StateTransition } from "./StateTransition";

it("animates a changed icon only, not initial paint, refreshes, or busy indicators", () => {
  const control = (stateKey: string, animate = true) => (
    <StateTransition stateKey={stateKey} animate={animate} testID="icon-state">
      <Text>{stateKey}</Text>
    </StateTransition>
  );
  const { rerender } = render(control("play"));
  expect(screen.getByTestId("icon-state").props.entering).toBeUndefined();
  rerender(control("pause"));
  const paused = screen.getByTestId("icon-state");
  expect(paused.props.entering).toBeDefined();
  rerender(control("pause"));
  expect(screen.getByTestId("icon-state")).toBe(paused);
  rerender(control("buffering", false));
  expect(screen.getByText("buffering")).toBeTruthy();
  expect(screen.getByTestId("icon-state").props.entering).toBeUndefined();
});
