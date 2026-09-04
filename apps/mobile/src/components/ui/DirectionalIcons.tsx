import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  type LucideProps,
} from "lucide-react-native";
import { I18nManager } from "react-native";

export function BackArrowIcon(props: LucideProps) {
  const Icon = I18nManager.isRTL ? ArrowRight : ArrowLeft;
  return <Icon {...props} />;
}

export function BackChevronIcon(props: LucideProps) {
  const Icon = I18nManager.isRTL ? ChevronRight : ChevronLeft;
  return <Icon {...props} />;
}

export function ForwardArrowIcon(props: LucideProps) {
  const Icon = I18nManager.isRTL ? ArrowLeft : ArrowRight;
  return <Icon {...props} />;
}

export function ForwardChevronIcon(props: LucideProps) {
  const Icon = I18nManager.isRTL ? ChevronLeft : ChevronRight;
  return <Icon {...props} />;
}
