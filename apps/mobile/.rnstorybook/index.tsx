import { mobileStorageAsync } from "../src/lib/mmkvStorage";

import { view } from "./storybook.requires";

const StorybookUIRoot = view.getStorybookUI({
  storage: {
    getItem: (key: string) => mobileStorageAsync.getItem(key),
    setItem: (key: string, value: string) =>
      mobileStorageAsync.setItem(key, value),
  },
});

export default StorybookUIRoot;
