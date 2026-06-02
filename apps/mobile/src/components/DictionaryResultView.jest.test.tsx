import React from "react";
import { render, screen } from "@testing-library/react-native";

import { DictionaryResultView } from "./DictionaryResultView";

describe("DictionaryResultView", () => {
  it("renders Collins definitions from the lookup entry shape", () => {
    render(
      <DictionaryResultView
        inspectorData={{
          word: "flies",
          found: true,
          collins: {
            found: true,
            entry: {
              senses: [
                {
                  index: 1,
                  definition: "A fly is a small insect with two wings.",
                  part_of_speech: "N-COUNT",
                },
              ],
            },
          },
        }}
      />,
    );

    expect(screen.getByText("A fly is a small insect with two wings.")).toBeTruthy();
    expect(screen.getByText("N-COUNT")).toBeTruthy();
  });
});
