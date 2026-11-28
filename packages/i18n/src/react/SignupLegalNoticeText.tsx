import { Fragment, type ReactElement } from "react";
import { useI18n } from "./I18nProvider";

export function SignupLegalNoticeText({
  terms,
  privacy,
}: {
  terms: ReactElement;
  privacy: ReactElement;
}) {
  const { t } = useI18n();
  const notice = t("auth:legal.createAccountNotice", {
    terms: "\uE000",
    privacy: "\uE001",
  });
  return (
    <>
      {notice.split(/(\uE000|\uE001)/).map((part, index) => (
        <Fragment key={index}>
          {part === "\uE000" ? terms : part === "\uE001" ? privacy : part}
        </Fragment>
      ))}
    </>
  );
}
