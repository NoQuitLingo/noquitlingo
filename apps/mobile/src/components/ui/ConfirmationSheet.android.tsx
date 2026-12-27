import {
  Button,
  Column,
  FilledTonalButton,
  Host,
  ModalBottomSheet,
  RNHostView,
  Row,
  Text,
  TextButton,
} from "@expo/ui/jetpack-compose";
import {
  defaultMinSize,
  fillMaxWidth,
  onSizeChanged,
  padding,
  testID,
  verticalScroll,
  weight,
} from "@expo/ui/jetpack-compose/modifiers";
import { useState } from "react";

import { createThemedValues } from "../../theme/mobileTheme";
import { useThemedValue } from "../../theme/mobileThemeContext";
import {
  type ConfirmationSheetProps,
  useNativeConfirmation,
} from "./ConfirmationSheet.shared";

// Material generates a tinted palette even from a neutral seed. Use the app's
// exact surface and action roles while retaining native button interaction states.
const buttonColorsByTheme = createThemedValues(
  ({ colors: { action, status } }) => ({
    ghost: { contentColor: action.ghostFg },
    secondary: {
      containerColor: action.secondaryBg,
      contentColor: action.secondaryFg,
    },
    primary: {
      containerColor: action.primaryBg,
      contentColor: action.primaryFg,
    },
    destructiveText: { contentColor: status.error },
    destructive: {
      containerColor: action.destructiveBgHover,
      contentColor: action.destructiveFg,
    },
  }),
);

export function ConfirmationSheet(props: ConfirmationSheetProps) {
  const {
    title,
    message,
    busy = false,
    destructive,
    failure,
    onCancel,
    onConfirm,
  } = props;
  const { width, height, artwork, colors, colorScheme, stack } =
    useNativeConfirmation(props);
  const buttons = useThemedValue(buttonColorsByTheme);
  const [copyHeight, setCopyHeight] = useState(0);
  const align = artwork ? "center" : "start";
  const wide = Boolean(artwork) || stack;
  const cancel = () => {
    if (!busy) onCancel();
  };
  const Cancel = artwork ? FilledTonalButton : TextButton;
  const Confirm = destructive && !artwork ? TextButton : Button;
  const buttonSize = [
    ...(wide ? [stack ? fillMaxWidth() : weight(1)] : []),
    defaultMinSize({ minHeight: 48 }),
  ];
  const actions = (
    <>
      <Cancel
        enabled={!busy}
        onClick={cancel}
        colors={artwork ? buttons.secondary : buttons.ghost}
        modifiers={buttonSize}
      >
        <Text style={{ textAlign: "center" }}>{props.cancelLabel}</Text>
      </Cancel>
      <Confirm
        enabled={!busy}
        onClick={() => {
          if (!busy) onConfirm();
        }}
        modifiers={buttonSize}
        colors={
          destructive
            ? artwork
              ? buttons.destructive
              : buttons.destructiveText
            : buttons.primary
        }
      >
        <Text style={{ textAlign: "center" }}>{props.confirmLabel}</Text>
      </Confirm>
    </>
  );
  // Only spend the remaining height on long copy. Weight on a short column
  // would expand every Material sheet to the full height of the screen.
  const overflow = copyHeight > height - (stack ? 300 : 220);
  return (
    <Host
      style={{ position: "absolute", width }}
      pointerEvents="none"
      colorScheme={colorScheme}
      seedColor={colors.action.primaryBg}
    >
      <ModalBottomSheet
        containerColor={colors.surface.card}
        contentColor={colors.text.primary}
        skipPartiallyExpanded
        onDismissRequest={cancel}
        sheetGesturesEnabled={!busy}
        properties={{
          shouldDismissOnBackPress: !busy,
          shouldDismissOnClickOutside: !busy,
        }}
      >
        <Column
          modifiers={[
            testID(props.testID ?? "confirmation"),
            fillMaxWidth(),
            padding(24, 0, 24, 24),
          ]}
          verticalArrangement={{ spacedBy: 20 }}
        >
          <Column
            horizontalAlignment={align}
            verticalArrangement={{ spacedBy: 8 }}
            modifiers={[
              fillMaxWidth(),
              ...(overflow ? [weight(1)] : []),
              verticalScroll(),
              onSizeChanged(({ height }) => setCopyHeight(height)),
            ]}
          >
            {artwork && (
              <RNHostView matchContents modifiers={[padding(0, 0, 0, 8)]}>
                {artwork}
              </RNHostView>
            )}
            <Text
              style={{
                typography: "titleLarge",
                fontWeight: "600",
                textAlign: align,
              }}
            >
              {title}
            </Text>
            {message ? (
              <Text style={{ typography: "bodyLarge", textAlign: align }}>
                {typeof message === "string"
                  ? message
                  : [
                      message.before,
                      <Text key="target" style={{ fontWeight: "600" }}>
                        {message.emphasis}
                      </Text>,
                      message.after,
                    ]}
              </Text>
            ) : null}
            {failure ? (
              <Text
                color={colors.status.error}
                style={{ typography: "bodyMedium" }}
              >
                {failure}
              </Text>
            ) : null}
          </Column>
          {stack ? (
            <Column verticalArrangement={{ spacedBy: 8 }}>{actions}</Column>
          ) : (
            <Row
              modifiers={[fillMaxWidth()]}
              horizontalArrangement={wide ? { spacedBy: 12 } : "end"}
            >
              {actions}
            </Row>
          )}
        </Column>
      </ModalBottomSheet>
    </Host>
  );
}
