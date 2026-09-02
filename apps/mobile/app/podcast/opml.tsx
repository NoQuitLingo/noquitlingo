import { useState } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  ScrollView,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { podcastApi } from "@lumoralingo/api";
import { formatPodcastImportSummary } from "@lumoralingo/shared";
import { podcastActivity } from "@lumoralingo/shared/current-activity";
import {
  writeAsStringAsync,
  cacheDirectory,
  EncodingType,
} from "expo-file-system/legacy";
import { ChevronLeft, Upload, Download } from "lucide-react-native";
import {
  STYLE_BORDER_BOTTOM_DEFAULT,
  STYLE_BORDER_DEFAULT,
  STYLE_TINT_INFO,
  STYLE_TINT_PRIMARY,
} from "../../src/components/podcast/podcastStyles";
import { surfaceStyles } from "../../src/styles/surfaces";
import { colorTokens } from "../../src/styles/tokens";
import { showNativeAlert } from "../../src/components/ui/nativeDialog";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../src/utils/mobileActionFailure";
import { normalizePodcastSubscriptionImportReport } from "../../src/features/podcast/podcastSubscriptionImportFlow";

const ICON_INFO = colorTokens.status.info;
const ICON_MUTED = colorTokens.text.muted;
const ICON_PRIMARY = colorTokens.text.primary;

export default function PodcastOpmlScreen() {
  const router = useRouter();
  const [importText, setImportText] = useState("");
  const [exportText, setExportText] = useState("");
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [importMessage, setImportMessage] = useState("");

  const handleExport = async () => {
    setExporting(true);
    try {
      const xml = await podcastApi.exportOPMLText();
      setExportText(xml);
    } catch (error) {
      void showNativeAlert(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Subscriptions not exported",
            message:
              "We couldn't prepare your subscriptions. Try again when you're ready.",
          },
          { operation: "podcast.subscriptions.export_text" },
        ),
      );
    } finally {
      setExporting(false);
    }
  };

  const handleImport = async () => {
    const content = importText.trim();
    if (!content) {
      setImportMessage("Paste an OPML subscription list first.");
      return;
    }

    setImportMessage("");
    setImporting(true);
    try {
      const fileUri = `${cacheDirectory || ""}podcasts-import.opml`;
      await writeAsStringAsync(fileUri, content, {
        encoding: EncodingType.UTF8,
      });
      const report = normalizePodcastSubscriptionImportReport(
        await podcastApi.importOPMLFromFile(fileUri),
      );
      podcastActivity.subscriptionsImported({
        sourceId: "mobile:podcast-opml",
        resource: {
          type: "podcast_subscription_collection",
          id: "subscriptions",
          title: "Podcast subscriptions",
        },
        imported: report.imported,
        skipped: report.skipped,
        failed: report.failed,
        total: report.total,
      });
      if (report.failed > 0) {
        reportMobileActionFailure(
          { code: "podcast_import_partial_failure" },
          {
            operation: "podcast.subscriptions.import_text",
            severity: "warning",
          },
        );
      }
      setImportMessage(
        `${formatPodcastImportSummary(report)}${
          report.failed > 0 ? " Your existing subscriptions were kept." : ""
        }`,
      );
    } catch (error) {
      void showNativeAlert(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Subscriptions not imported",
            message:
              "We couldn't import your subscriptions. Your existing library was not changed.",
          },
          { operation: "podcast.subscriptions.import_text" },
        ),
      );
    } finally {
      setImporting(false);
    }
  };

  return (
    <SafeAreaView
      className="flex-1 bg-surface-canvas"
      style={surfaceStyles.page}
    >
      <View
        className="h-14 flex-row items-center px-4 border-b border-border-default bg-surface-card"
        style={STYLE_BORDER_BOTTOM_DEFAULT}
      >
        <TouchableOpacity
          accessibilityLabel="Go back"
          accessibilityRole="button"
          onPress={() => router.back()}
          className="p-2 -ml-2"
        >
          <ChevronLeft size={24} color={ICON_PRIMARY} />
        </TouchableOpacity>
        <Text
          accessibilityRole="header"
          className="text-text-primary font-bold ml-2"
        >
          Transfer subscriptions
        </Text>
      </View>

      <ScrollView
        className="flex-1 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: 120 }}
      >
        <View
          className="bg-surface-card border border-border-default rounded-xl p-4 mb-4"
          style={STYLE_BORDER_DEFAULT}
        >
          <View className="flex-row items-center mb-2">
            <Upload size={16} color={ICON_PRIMARY} />
            <Text className="text-text-primary font-bold ml-2">
              Import subscriptions
            </Text>
          </View>
          <Text className="text-text-muted text-xs mb-3">
            Paste an OPML subscription list. Your existing subscriptions will be
            kept.
          </Text>
          <TextInput
            accessibilityLabel="OPML subscription list to import"
            accessibilityHint="Paste the exported subscription text here"
            value={importText}
            onChangeText={(value) => {
              setImportText(value);
              if (importMessage) setImportMessage("");
            }}
            multiline
            className="bg-surface-canvas border border-border-default rounded-lg p-3 text-text-primary min-h-[180px]"
            style={STYLE_BORDER_DEFAULT}
            placeholder={'<?xml version="1.0" ...>'}
            placeholderTextColor={ICON_MUTED}
          />
          {importMessage ? (
            <Text
              accessibilityLiveRegion="polite"
              accessibilityRole="alert"
              className="mt-2 text-xs text-text-secondary"
              testID="opml-import-message"
            >
              {importMessage}
            </Text>
          ) : null}
          <TouchableOpacity
            accessibilityLabel="Import pasted podcast subscriptions"
            accessibilityRole="button"
            onPress={handleImport}
            disabled={importing}
            accessibilityState={{ busy: importing, disabled: importing }}
            className="mt-3 py-2 rounded-lg border items-center"
            style={STYLE_TINT_PRIMARY}
          >
            {importing ? (
              <ActivityIndicator
                accessibilityLabel="Importing subscriptions"
                size="small"
                color={ICON_PRIMARY}
              />
            ) : (
              <Text className="text-action-primary-bg text-xs font-bold uppercase">
                Import
              </Text>
            )}
          </TouchableOpacity>
        </View>

        <View
          className="bg-surface-card border border-border-default rounded-xl p-4"
          style={STYLE_BORDER_DEFAULT}
        >
          <View className="flex-row items-center mb-2">
            <Download size={16} color={ICON_INFO} />
            <Text className="text-text-primary font-bold ml-2">
              Export subscriptions
            </Text>
          </View>
          <TouchableOpacity
            accessibilityLabel="Generate podcast subscription export"
            accessibilityRole="button"
            onPress={handleExport}
            disabled={exporting}
            accessibilityState={{ busy: exporting, disabled: exporting }}
            className="py-2 rounded-lg border items-center mb-3"
            style={STYLE_TINT_INFO}
          >
            {exporting ? (
              <ActivityIndicator
                accessibilityLabel="Preparing subscription export"
                size="small"
                color={ICON_INFO}
              />
            ) : (
              <Text className="text-action-info-bg text-xs font-bold uppercase">
                Prepare export
              </Text>
            )}
          </TouchableOpacity>

          <TextInput
            accessibilityLabel="Generated OPML subscription export"
            value={exportText}
            editable={false}
            multiline
            className="bg-surface-canvas border border-border-default rounded-lg p-3 text-text-secondary min-h-[180px]"
            style={STYLE_BORDER_DEFAULT}
            placeholder="Your OPML export will appear here"
            placeholderTextColor={ICON_MUTED}
          />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
