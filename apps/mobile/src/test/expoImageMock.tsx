import React from "react";

type ExpoImageMockProps = {
  children?: React.ReactNode;
  [key: string]: unknown;
};

export const Image = React.forwardRef<unknown, ExpoImageMockProps>(
  ({ children: _children, ...props }, ref) =>
    React.createElement("ExpoImage", { ...props, ref }),
);

export default { Image };
