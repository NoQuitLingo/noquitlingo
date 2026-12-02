import type { ImgHTMLAttributes } from "react";
import {
  useImageRequestAdmission,
  type ImageRequestAdmission,
} from "../hooks/useImageRequestAdmission";

/** Consumer tests assert URI selection, layout and queue admission. The real
 * CachedImage behavior has dedicated model tests and actual browser coverage. */
export default function UncachedImageViewMock({
  onSettled,
  onLoad,
  onError,
  onUnavailable,
  version: _version,
  onRevisionChanged: _onRevisionChanged,
  requestAdmission,
  src,
  ...props
}: ImgHTMLAttributes<HTMLImageElement> & {
  onSettled?: () => void;
  onUnavailable?: () => void;
  version?: string | number;
  onRevisionChanged?: () => void;
  requestAdmission?: ImageRequestAdmission;
}) {
  const request = useImageRequestAdmission(src ?? null, requestAdmission);
  return (
    <img
      {...props}
      src={request.uri ?? undefined}
      onLoad={(event) => {
        request.complete();
        onSettled?.();
        onLoad?.(event);
      }}
      onError={(event) => {
        request.complete();
        onSettled?.();
        onUnavailable?.();
        onError?.(event);
      }}
    />
  );
}
