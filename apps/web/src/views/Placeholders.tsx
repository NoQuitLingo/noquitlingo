import type { MessageKey } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";

const Placeholder = ({ messageId }: { messageId: MessageKey }) => {
  const { t } = useI18n();

  return (
    <div className="p-8 text-2xl font-bold text-text-primary">
      {t(messageId)}
    </div>
  );
};

export const Learn = () => (
  <Placeholder messageId="common:placeholders.learn" />
);

export const Drill = () => (
  <Placeholder messageId="common:placeholders.drill" />
);

export const Apply = () => (
  <Placeholder messageId="common:placeholders.apply" />
);

export const Stats = () => (
  <Placeholder messageId="common:placeholders.stats" />
);
