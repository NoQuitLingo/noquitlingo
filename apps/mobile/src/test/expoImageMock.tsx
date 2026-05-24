import React from "react";

export const Image = React.forwardRef<unknown, Record<string, unknown>>(
  (props, ref) =>
    React.createElement("ExpoImage", { ...props, ref }, props.children),
);

export default { Image };
