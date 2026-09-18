import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

jest.mock("lucide-react-native", () => {
  const ReactRuntime = jest.requireActual<typeof import("react")>("react");
  const Icon = (props: Record<string, unknown>) =>
    ReactRuntime.createElement("Icon", props);
  return { BookOpen: Icon, FileUp: Icon, Headphones: Icon };
});

import { AudiobookLibraryContent } from "./AudiobookLibraryParts";

describe("AudiobookLibraryContent upload entry", () => {
  it("offers Add file in the header and empty state", () => {
    const addFile = jest.fn();
    render(
      <AudiobookLibraryContent
        books={[]}
        onAddFile={addFile}
        onOpenBook={() => undefined}
      />,
    );

    const actions = screen.getAllByRole("button", { name: "Add file" });
    expect(actions).toHaveLength(2);
    fireEvent.press(actions[0]!);
    fireEvent.press(actions[1]!);
    expect(addFile).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/MP3, M4A, M4B, WAV, or ZIP/)).toBeTruthy();
  });

  it("keeps Add file available with populated books", () => {
    const addFile = jest.fn();
    render(
      <AudiobookLibraryContent
        books={[{ id: "book-1", title: "Listening Practice" }]}
        onAddFile={addFile}
        onOpenBook={() => undefined}
      />,
    );

    fireEvent.press(screen.getByRole("button", { name: "Add file" }));
    expect(addFile).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Listening Practice")).toBeTruthy();
  });
});
