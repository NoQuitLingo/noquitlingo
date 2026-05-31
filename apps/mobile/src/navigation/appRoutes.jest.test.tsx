import React from "react";
import { Text } from "react-native";
import { renderRouter, screen, waitFor } from "expo-router/testing-library";

import LegacyBookArticlesRoute from "../../app/books/[filename]";

describe("mobile app routes under Jest", () => {
  it("redirects legacy book article links to sentence study", async () => {
    renderRouter(
      {
        "books/[filename]": LegacyBookArticlesRoute,
        "sentence-study": () => <Text>Sentence Study Landing</Text>,
      },
      { initialUrl: "/books/legacy%20book?from=old" },
    );

    await waitFor(() => {
      expect(screen.getByText("Sentence Study Landing")).toBeTruthy();
    });
  });
});
