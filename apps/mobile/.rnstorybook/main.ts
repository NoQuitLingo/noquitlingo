const main = {
  stories: ["../src/storybook/**/*.stories.?(ts|tsx|js|jsx)"],
  deviceAddons: [
    "@storybook/addon-ondevice-controls",
    "@storybook/addon-ondevice-actions",
  ],
  features: {
    ondeviceBackgrounds: true,
  },
};

export default main;
