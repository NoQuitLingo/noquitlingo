import React from "react";

type ExpoImageMockProps = { children?: React.ReactNode } & Record<
  string,
  unknown
>;

export const Image = React.forwardRef<unknown, ExpoImageMockProps>(
  (props, ref) =>
    React.createElement(
      "ExpoImage",
      { ...props, ref },
      props.children as React.ReactNode,
    ),
);

export default { Image };
