import type { ImgHTMLAttributes } from "react";

/** Consumer tests assert URI selection, layout and queue admission. The real
 * CachedImage behavior has dedicated model tests and actual browser coverage. */
export default function UncachedImageViewMock({
  onSettled,
  onLoad,
  onError,
  version: _version,
  ...props
}: ImgHTMLAttributes<HTMLImageElement> & {
  onSettled?: () => void;
  version?: string | number;
}) {
  return (
    <img
      {...props}
      onLoad={(event) => {
        onSettled?.();
        onLoad?.(event);
      }}
      onError={(event) => {
        onSettled?.();
        onError?.(event);
      }}
    />
  );
}
