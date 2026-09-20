import React from "react";
import { Pressable, Text, StyleSheet } from "react-native";
import {
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react-native";
import { AudioCurrentListRow } from "./AudioCurrentListRow";

afterEach(cleanup);
it("keeps chapter actions beside, not inside, the compact playback target", () => {
  const select = jest.fn();
  const download = jest.fn();
  render(
    <AudioCurrentListRow
      testID="row"
      title="A long chapter title"
      subtitle="Transcript ready"
      leading={<Text>01</Text>}
      selected
      onSelect={select}
      label="Play chapter 1"
      actions={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Download"
          onPress={download}
        >
          <Text>Download</Text>
        </Pressable>
      }
    />,
  );
  expect(
    StyleSheet.flatten(screen.getByTestId("row").props.style),
  ).toMatchObject({ flexDirection: "row", alignItems: "center" });
  expect(screen.getByText("A long chapter title").props.numberOfLines).toBe(1);
  fireEvent.press(screen.getByRole("button", { name: "Download" }));
  expect(download).toHaveBeenCalledTimes(1);
  expect(select).not.toHaveBeenCalled();
  fireEvent.press(screen.getByRole("button", { name: "Play chapter 1" }));
  expect(select).toHaveBeenCalledTimes(1);
});
