import React from "react";
import { View } from "react-native";

const GridHost = View as React.ComponentType<
  React.ComponentProps<typeof View> & {
    onDragEnd?: (params: unknown) => void;
  }
>;

const Handle = ({ children }: { children: React.ReactNode }) =>
  React.createElement(React.Fragment, null, children);

const Grid = <T>({
  data,
  keyExtractor,
  onDragEnd,
  renderItem,
}: {
  data: T[];
  keyExtractor?: (item: T) => string;
  onDragEnd?: (params: unknown) => void;
  renderItem: (params: { index: number; item: T }) => React.ReactNode;
}) =>
  React.createElement(
    GridHost,
    { onDragEnd, testID: "sortable-grid" },
    data.map((item, index) =>
      React.createElement(
        React.Fragment,
        {
          key:
            keyExtractor?.(item) ??
            (item as { source_id?: string }).source_id ??
            (item as { id?: number | string }).id ??
            index,
        },
        renderItem({ index, item }),
      ),
    ),
  );

export default { Grid, Handle };
