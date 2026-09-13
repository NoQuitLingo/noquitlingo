import React, { useCallback, useSyncExternalStore } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { message } from "@lumoralingo/i18n";
import { authFetch } from "@lumoralingo/api";
import {
  useSentenceStudyReadModel,
  ReadingProgressConflict,
} from "@lumoralingo/shared";
import type {
  SentenceStudyReadyContent,
  ReadingProgressBinding,
} from "@lumoralingo/shared";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { ReadingEntryState } from "./ReadingEntryState";

type Props = {
  sourceId: string;
  onBack: () => void;
  children: (
    content: SentenceStudyReadyContent,
    binding: ReadingProgressBinding,
    onDenied: (status: 401 | 403 | 404) => void,
  ) => React.ReactNode;
};
export function SentenceStudyCacheBoundary(props: Props) {
  const cache = getMobileClientCache();
  const admission = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    () => cache.getAdmission(),
    () => cache.getAdmission(),
  );
  return (
    <ScopedBoundary
      key={JSON.stringify([admission, props.sourceId])}
      {...props}
    />
  );
}
function ScopedBoundary({ sourceId, onBack, children }: Props) {
  const { locale } = useI18n();
  const cache = getMobileClientCache();
  const { data, actions } = useSentenceStudyReadModel({
    cache,
    request: authFetch,
    sourceId,
    locale,
  });
  const deny = useCallback(
    (status: 401 | 403 | 404) => {
      if (data.binding?.isCurrent())
        void cache.invalidateScope(
          data.binding.scope,
          ["reading-core"],
          status === 401
            ? "unauthorized"
            : status === 403
              ? "forbidden"
              : "not-found",
        );
    },
    [cache, data.binding],
  );
  if (data.ready && data.binding)
    return (
      <React.Fragment
        key={JSON.stringify([
          data.binding.scope,
          data.ready.core.id,
          data.ready.core.core_revision,
        ])}
      >
        {children(data.ready, data.binding, deny)}
      </React.Fragment>
    );
  return (
    <ReadingEntryState
      title={data.preview?.title}
      conflict={
        data.error instanceof ReadingProgressConflict ? data.error : null
      }
      error={
        data.error
          ? message("learning:sentenceStudy.errors.sessionUnavailableMessage")
          : null
      }
      onBack={onBack}
      onRetry={() => {
        void actions.retry();
      }}
    />
  );
}
