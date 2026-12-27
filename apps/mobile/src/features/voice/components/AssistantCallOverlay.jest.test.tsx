import React from "react";
import { act, render, screen } from "@testing-library/react-native";
import type {
  AssistantController,
  TimelineEntry,
} from "@noquitlingo/shared/assistant";
import { AssistantCallCaption } from "./AssistantCallOverlay";

it("shows new replies without replaying the previous caption when chat closes", () => {
  const reply = (id: string, text: string): TimelineEntry => ({
    kind: "message",
    role: "assistant",
    audio: true,
    id,
    text,
  });
  let timeline = [reply("first", "A")];
  let notify: () => void;
  const controller = {
    get: () => ({ timeline }),
    subscribe: (listener: () => void) => {
      notify = listener;
      return () => {};
    },
  } as AssistantController;
  render(<AssistantCallCaption controller={controller} />);
  expect(screen.queryByTestId("live-assistant-caption")).toBeNull();

  act(() => {
    timeline = [reply("first", "A continued")];
    notify();
  });
  expect(screen.queryByTestId("live-assistant-caption")).toBeNull();

  act(() => {
    timeline = [
      ...timeline,
      reply("second", "B"),
      { kind: "camera", id: "image", count: 1, frames: [] },
    ];
    notify();
  });
  expect(screen.getByText("B")).toBeTruthy();
});
