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
) as React.ForwardRefExoticComponent<ExpoImageMockProps> & {
  prefetch: (uri: string) => Promise<boolean>;
};

Image.prefetch = async () => true;

export default { Image };
