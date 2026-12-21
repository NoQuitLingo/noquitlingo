import { useLayoutEffect, useRef, useState } from "react";
import { PlatformColor, StyleSheet, Text as CodeText } from "react-native";
import {
  Alert,
  BottomSheet,
  Button,
  DisclosureGroup,
  Group,
  HStack,
  Host,
  RNHostView,
  ScrollView,
  Spacer,
  Text,
  VStack,
} from "@expo/ui/swift-ui";
import {
  accessibilityAddTraits,
  font,
  padding,
  presentationDetents,
  presentationDragIndicator,
} from "@expo/ui/swift-ui/modifiers";
import { useI18n } from "@lumoralingo/i18n/react";

import { NativeAlertDetailsSheet } from "./NativeAlertDetailsSheet.ios";
import type { NativeDialogRendererProps } from "./NativeDialogRenderer.types";

/** Keep the summary and its read-only sheet in the same queued dialog. */
export function NativeDialogWithDetails({
  request,
  visible,
  onResolve,
}: NativeDialogRendererProps) {
  const { t } = useI18n();
  const [promptOpen, setPromptOpen] = useState(true);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const active = useRef(visible);
  useLayoutEffect(() => {
    active.current = visible;
    setPromptOpen(visible);
    if (!visible) setDetailsOpen(false);
    return () => {
      active.current = false;
    };
  }, [visible]);

  const confirmationDetails = request.iosDetails;
  const alertDetails = request.scrollableDetails;
  const details = confirmationDetails ?? alertDetails;
  if (!visible || !details) return null;

  const closeDetails = () => {
    if (active.current) setDetailsOpen(false);
  };
  const closeLabel =
    confirmationDetails?.closeLabel ?? t("common:actions.close");

  const choose = (confirmed: boolean) => {
    if (!active.current) return;
    setPromptOpen(false);
    onResolve(confirmed);
  };

  return (
    <>
      <Host matchContents>
        <Alert
          title={request.title}
          isPresented={promptOpen}
          onIsPresentedChange={(presented) => {
            if (active.current) setPromptOpen(presented);
          }}
        >
          <Alert.Trigger>
            <Text>{""}</Text>
          </Alert.Trigger>
          <Alert.Message>
            <Text>{request.message}</Text>
          </Alert.Message>
          <Alert.Actions>
            <Button
              label={request.confirmLabel ?? t("common:actions.ok")}
              role={request.role === "destructive" ? "destructive" : undefined}
              onPress={() => choose(true)}
            />
            <Button
              label={details.actionLabel}
              onPress={() => {
                if (!active.current) return;
                setPromptOpen(false);
                setExpanded(true);
                setDetailsOpen(true);
              }}
            />
            {request.kind === "confirm" ? (
              <Button
                label={request.cancelLabel ?? t("common:actions.cancel")}
                role="cancel"
                onPress={() => choose(false)}
              />
            ) : null}
          </Alert.Actions>
        </Alert>
        {confirmationDetails ? (
          <BottomSheet
            isPresented={detailsOpen}
            onIsPresentedChange={(presented) => {
              if (active.current) setDetailsOpen(presented);
            }}
            onDismiss={() => {
              if (active.current) setPromptOpen(true);
            }}
          >
            <Group
              modifiers={[
                presentationDetents(["large"]),
                presentationDragIndicator("visible"),
              ]}
            >
              <VStack
                alignment="leading"
                spacing={16}
                modifiers={[padding({ all: 24 })]}
              >
                <HStack spacing={16}>
                  <Text
                    modifiers={[
                      font({ textStyle: "title2" }),
                      accessibilityAddTraits(["isHeader"]),
                    ]}
                  >
                    {confirmationDetails.title}
                  </Text>
                  <Spacer />
                  <Button label={closeLabel} onPress={closeDetails} />
                </HStack>
                <ScrollView>
                  <VStack alignment="leading" spacing={16}>
                    <Text>{confirmationDetails.description}</Text>
                    <DisclosureGroup
                      label={confirmationDetails.contentLabel}
                      isExpanded={expanded}
                      onIsExpandedChange={setExpanded}
                    >
                      <RNHostView matchContents={{ vertical: true }}>
                        <CodeText selectable style={styles.json}>
                          {confirmationDetails.content}
                        </CodeText>
                      </RNHostView>
                    </DisclosureGroup>
                  </VStack>
                </ScrollView>
              </VStack>
            </Group>
          </BottomSheet>
        ) : null}
      </Host>
      {alertDetails ? (
        <NativeAlertDetailsSheet
          visible={detailsOpen}
          title={alertDetails.title}
          summary={request.message}
          content={alertDetails.content}
          closeLabel={closeLabel}
          onClose={closeDetails}
          onDismiss={() => {
            if (request.kind === "alert") choose(true);
            else if (active.current) setPromptOpen(true);
          }}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  json: {
    color: PlatformColor("label"),
    fontFamily: "Menlo",
    fontSize: 12,
    lineHeight: 18,
    textAlign: "left",
    writingDirection: "ltr",
  },
});
