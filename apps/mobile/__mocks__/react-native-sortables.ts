import React from "react";

const Handle = ({ children }: { children: React.ReactNode }) =>
  React.createElement(React.Fragment, null, children);

const Grid = <T extends { source_id?: string }>(
  { data, renderItem }: { data: T[]; renderItem: (params: { index: number; item: T }) => React.ReactNode },
) =>
  React.createElement(
    React.Fragment,
    null,
    data.map((item, index) =>
      React.createElement(
        React.Fragment,
        { key: item.source_id ?? index },
        renderItem({ index, item }),
      ),
    ),
  );

export default { Grid, Handle };
