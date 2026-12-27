import {
  BottomSheet,
  Button,
  Host,
  HStack,
  ProgressView,
  RNHostView,
  ScrollView,
  Spacer,
  Text,
  VStack,
} from "@expo/ui/swift-ui";
import {
  accessibilityAddTraits,
  bold,
  buttonStyle,
  controlSize,
  disabled,
  fixedSize,
  font,
  foregroundStyle,
  frame,
  interactiveDismissDisabled,
  layoutPriority,
  lineLimit,
  lineSpacing,
  multilineTextAlignment,
  onGeometryChange,
  padding,
  presentationDragIndicator,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { useState } from "react";
import { Platform } from "react-native";

import { rgbaToken } from "../../styles/tokens";
import {
  type ConfirmationSheetProps,
  useNativeConfirmation,
} from "./ConfirmationSheet.shared";

const glass = Number.parseInt(String(Platform.Version), 10) >= 26;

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
  const [copyHeight, setCopyHeight] = useState(0);
  const maxCopyHeight = Math.max(100, height - (stack ? 300 : 210));
  const align = artwork ? "center" : "leading";
  const wide = Boolean(artwork) || stack;
  const prominent = !destructive || Boolean(artwork);
  const confirmTint = destructive
    ? prominent
      ? colors.action.destructiveBgHover
      : colors.status.error
    : colors.action.primaryBg;

  // A ScrollView has no intrinsic height. Let ordinary sheets fit the text;
  // only constrain the copy when it would push the buttons off screen.
  const copy = (
    <VStack
      spacing={8}
      alignment={align}
      modifiers={[
        frame({ maxWidth: width, alignment: align }),
        fixedSize({ horizontal: false, vertical: true }),
        multilineTextAlignment(align),
        lineLimit(),
        onGeometryChange(({ height }) => setCopyHeight(Math.ceil(height))),
      ]}
    >
      {artwork && (
        <VStack modifiers={[padding({ bottom: 8 })]}>
          <RNHostView matchContents>{artwork}</RNHostView>
        </VStack>
      )}
      <Text
        modifiers={[
          font({ textStyle: "title3", weight: "bold" }),
          accessibilityAddTraits(["isHeader"]),
        ]}
      >
        {title}
      </Text>
      {message ? (
        <Text
          modifiers={[
            font({ textStyle: "callout" }),
            foregroundStyle(rgbaToken(colors.surface.inverseRgb, 0.83)),
            lineSpacing(2),
          ]}
        >
          {typeof message === "string"
            ? message
            : [
                message.before,
                <Text
                  key="target"
                  modifiers={[bold(), foregroundStyle(colors.text.primary)]}
                >
                  {message.emphasis}
                </Text>,
                message.after,
              ]}
        </Text>
      ) : null}
      {failure ? (
        <Text
          modifiers={[
            font({ textStyle: "footnote" }),
            foregroundStyle(colors.status.error),
          ]}
        >
          {failure}
        </Text>
      ) : null}
    </VStack>
  );

  const labels = [
    font({ textStyle: "body", weight: "semibold" }),
    multilineTextAlignment("center"),
    fixedSize({ horizontal: false, vertical: true }),
    frame({ minHeight: 20, ...(wide && { maxWidth: width }) }),
  ];
  const actions = (
    <>
      <Button
        role="cancel"
        onPress={() => {
          if (!busy) onCancel();
        }}
        modifiers={[buttonStyle(glass ? "glass" : "bordered"), disabled(busy)]}
      >
        <Text modifiers={labels}>{props.cancelLabel}</Text>
      </Button>
      {busy ? (
        <HStack
          spacing={8}
          modifiers={[frame({ maxWidth: width, minHeight: 48 })]}
        >
          <ProgressView modifiers={[controlSize("regular")]} />
          <Text modifiers={[font({ textStyle: "callout" })]}>
            {props.confirmLabel}
          </Text>
        </HStack>
      ) : (
        <Button
          role={destructive ? "destructive" : "default"}
          onPress={onConfirm}
          modifiers={[
            buttonStyle(
              prominent
                ? glass
                  ? "glassProminent"
                  : "borderedProminent"
                : glass
                  ? "glass"
                  : "bordered",
            ),
            tint(confirmTint),
          ]}
        >
          <Text
            modifiers={
              prominent
                ? [
                    ...labels,
                    foregroundStyle(
                      destructive
                        ? colors.action.destructiveFg
                        : colors.action.primaryFg,
                    ),
                  ]
                : labels
            }
          >
            {props.confirmLabel}
          </Text>
        </Button>
      )}
    </>
  );
  const actionStyle = [controlSize("large"), layoutPriority(1)];
  return (
    <Host
      style={{ position: "absolute", width }}
      pointerEvents="none"
      colorScheme={colorScheme}
    >
      <BottomSheet
        isPresented
        fitToContents
        onIsPresentedChange={(open) => {
          if (!open && !busy) onCancel();
        }}
      >
        <VStack
          testID={props.testID ?? "confirmation"}
          spacing={18}
          modifiers={[
            padding({ horizontal: 24, top: 28, bottom: 4 }),
            presentationDragIndicator(busy ? "hidden" : "visible"),
            interactiveDismissDisabled(busy),
          ]}
        >
          {copyHeight > maxCopyHeight ? (
            <ScrollView modifiers={[frame({ height: maxCopyHeight })]}>
              {copy}
            </ScrollView>
          ) : (
            copy
          )}
          {stack ? (
            <VStack spacing={10} modifiers={actionStyle}>
              {actions}
            </VStack>
          ) : (
            <HStack spacing={12} modifiers={actionStyle}>
              {!wide && <Spacer />}
              {actions}
            </HStack>
          )}
        </VStack>
      </BottomSheet>
    </Host>
  );
}
