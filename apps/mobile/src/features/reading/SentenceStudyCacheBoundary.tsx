import React, { useCallback, useMemo, useSyncExternalStore } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { message } from "@lumoralingo/i18n";
import { authFetch } from "@lumoralingo/api";
import {
  normalizeArticleDetail,
  useSentenceStudyReadModel,
  ReadingProgressConflict,
} from "@lumoralingo/shared";
import type {
  SentenceStudyReadyContent,
  ReadingProgressBinding,
} from "@lumoralingo/shared";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { MobileReadingCachedPreview } from "./ReadingCacheBoundary";
import { MobileReadingLoadState } from "./native/MobileReadingLoadState";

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
  const scope = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    () => cache.getScope(),
    () => null,
  );
  return (
    <ScopedBoundary key={JSON.stringify([scope, props.sourceId])} {...props} />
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
  const article = useMemo(
    () => (data.preview ? normalizeArticleDetail(data.preview) : null),
    [data.preview],
  );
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
  if (article)
    return (
      <MobileReadingCachedPreview
        article={article}
        failed={Boolean(data.error)}
        conflict={
          data.error instanceof ReadingProgressConflict ? data.error : null
        }
        onBack={onBack}
        onRetry={() => {
          return actions.retry();
        }}
      />
    );
  return (
    <MobileReadingLoadState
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
