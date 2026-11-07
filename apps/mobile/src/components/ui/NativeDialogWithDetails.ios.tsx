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
  font,
  padding,
  presentationDetents,
  presentationDragIndicator,
} from "@expo/ui/swift-ui/modifiers";

import type { NativeDialogRendererProps } from "./NativeDialogRenderer.types";

/** Native alert and read-only details share one queued, abortable confirmation. */
export function NativeDialogWithDetails({
  request,
  visible,
  onResolve,
}: NativeDialogRendererProps) {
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

  const details = request.iosDetails;
  if (!visible || !details) return null;

  const choose = (confirmed: boolean) => {
    if (!active.current) return;
    setPromptOpen(false);
    onResolve(confirmed);
  };

  return (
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
            label={request.confirmLabel}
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
          <Button
            label={request.cancelLabel}
            role="cancel"
            onPress={() => choose(false)}
          />
        </Alert.Actions>
      </Alert>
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
              <Text modifiers={[font({ textStyle: "title2" })]}>
                {details.title}
              </Text>
              <Spacer />
              <Button
                label={details.closeLabel}
                onPress={() => {
                  if (active.current) setDetailsOpen(false);
                }}
              />
            </HStack>
            <ScrollView>
              <VStack alignment="leading" spacing={16}>
                <Text>{details.description}</Text>
                <DisclosureGroup
                  label={details.contentLabel}
                  isExpanded={expanded}
                  onIsExpandedChange={setExpanded}
                >
                  <RNHostView matchContents={{ vertical: true }}>
                    <CodeText selectable style={styles.json}>
                      {details.content}
                    </CodeText>
                  </RNHostView>
                </DisclosureGroup>
              </VStack>
            </ScrollView>
          </VStack>
        </Group>
      </BottomSheet>
    </Host>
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
