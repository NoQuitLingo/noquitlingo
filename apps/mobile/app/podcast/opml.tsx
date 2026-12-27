import { useState } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  Platform,
  ScrollView,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { podcastApi } from "@noquitlingo/api";
import { message as describeMessage } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { formatPodcastImportSummary } from "@noquitlingo/shared";
import { podcastActivity } from "@noquitlingo/shared/current-activity";
import {
  writeAsStringAsync,
  cacheDirectory,
  EncodingType,
} from "expo-file-system/legacy";
import { ChevronLeft, Upload, Download } from "lucide-react-native";
import { usePodcastStyles } from "../../src/components/podcast/podcastStyles";
import { showNativeAlert } from "../../src/components/ui/nativeDialog";
import { nativeMultipartFetch } from "../../src/lib/nativeMultipartFetch";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../src/utils/mobileActionFailure";
import {
  normalizePodcastSubscriptionImportReport,
  PODCAST_SUBSCRIPTION_IMPORT_FAILED_FEEDBACK,
} from "../../src/features/podcast/podcastSubscriptionImportFlow";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";

const OPML_DOCUMENT_PLACEHOLDER = '<?xml version="1.0" ...>';

export default function PodcastOpmlScreen() {
  const {
    STYLE_BORDER_BOTTOM_DEFAULT,
    STYLE_BORDER_DEFAULT,
    STYLE_TINT_PRIMARY,
    STYLE_TINT_INFO,
  } = usePodcastStyles();
  const { colors, surfaces } = useMobileTheme();
  const { formatter, t } = useI18n();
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
            titleDescriptor: describeMessage("podcast:export.failedTitle"),
            messageDescriptor: describeMessage(
              "podcast:transfer.prepareFailedMessage",
            ),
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
      setImportMessage(t("podcast:transfer.pasteFirst"));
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
        await podcastApi.importOPMLFromFile(
          fileUri,
          undefined,
          Platform.OS === "web" ? undefined : nativeMultipartFetch,
        ),
      );
      podcastActivity.subscriptionsImported({
        sourceId: "mobile:podcast-opml",
        resource: {
          type: "podcast_subscription_collection",
          id: "subscriptions",
          title: t("podcast:import.importingA11y"),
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
        `${formatPodcastImportSummary(report, { formatter, t })}${
          report.failed > 0
            ? ` ${t("podcast:transfer.retainedAfterPartial")}`
            : ""
        }`,
      );
    } catch (error) {
      void showNativeAlert(
        getMobileActionFailureFeedback(
          error,
          PODCAST_SUBSCRIPTION_IMPORT_FAILED_FEEDBACK,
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
      style={surfaces.page}
      testID="podcast-opml-screen"
    >
      <View
        className="h-14 flex-row items-center px-4 border-b border-border-default bg-surface-card"
        style={STYLE_BORDER_BOTTOM_DEFAULT}
      >
        <TouchableOpacity
          accessibilityLabel={t("common:actions.back")}
          accessibilityRole="button"
          onPress={() => router.back()}
          className="p-2 -ml-2"
        >
          <ChevronLeft size={24} color={colors.text.primary} />
        </TouchableOpacity>
        <Text
          accessibilityRole="header"
          className="text-text-primary font-bold ml-2"
        >
          {t("podcast:transfer.title")}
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
            <Upload size={16} color={colors.text.primary} />
            <Text className="text-text-primary font-bold ml-2">
              {t("podcast:transfer.importTitle")}
            </Text>
          </View>
          <Text className="text-text-muted text-xs mb-3">
            {t("podcast:transfer.importDescription")}
          </Text>
          <TextInput
            accessibilityLabel={t("podcast:transfer.importInput")}
            accessibilityHint={t("podcast:transfer.importHint")}
            value={importText}
            onChangeText={(value) => {
              setImportText(value);
              if (importMessage) setImportMessage("");
            }}
            multiline
            className="bg-surface-canvas border border-border-default rounded-lg p-3 text-text-primary min-h-[180px]"
            style={STYLE_BORDER_DEFAULT}
            placeholder={OPML_DOCUMENT_PLACEHOLDER}
            placeholderTextColor={colors.text.muted}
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
            accessibilityLabel={t("podcast:transfer.importPasted")}
            testID="podcast-opml-import-action"
            accessibilityRole="button"
            onPress={handleImport}
            disabled={importing}
            accessibilityState={{ busy: importing, disabled: importing }}
            className="mt-3 py-2 rounded-lg border items-center"
            style={STYLE_TINT_PRIMARY}
          >
            {importing ? (
              <ActivityIndicator
                accessibilityLabel={t("podcast:transfer.importing")}
                size="small"
                color={colors.text.primary}
              />
            ) : (
              <Text className="text-action-primary-bg text-xs font-bold uppercase">
                {t("podcast:transfer.importAction")}
              </Text>
            )}
          </TouchableOpacity>
        </View>

        <View
          className="bg-surface-card border border-border-default rounded-xl p-4"
          style={STYLE_BORDER_DEFAULT}
        >
          <View className="flex-row items-center mb-2">
            <Download size={16} color={colors.status.info} />
            <Text className="text-text-primary font-bold ml-2">
              {t("podcast:transfer.exportTitle")}
            </Text>
          </View>
          <TouchableOpacity
            accessibilityLabel={t("podcast:transfer.generateExport")}
            testID="podcast-opml-export-action"
            accessibilityRole="button"
            onPress={handleExport}
            disabled={exporting}
            accessibilityState={{ busy: exporting, disabled: exporting }}
            className="py-2 rounded-lg border items-center mb-3"
            style={STYLE_TINT_INFO}
          >
            {exporting ? (
              <ActivityIndicator
                accessibilityLabel={t("podcast:transfer.preparingExport")}
                size="small"
                color={colors.status.info}
              />
            ) : (
              <Text className="text-action-info-bg text-xs font-bold uppercase">
                {t("podcast:transfer.prepareAction")}
              </Text>
            )}
          </TouchableOpacity>

          <TextInput
            accessibilityLabel={t("podcast:transfer.exportOutput")}
            value={exportText}
            editable={false}
            multiline
            className="bg-surface-canvas border border-border-default rounded-lg p-3 text-text-secondary min-h-[180px]"
            style={STYLE_BORDER_DEFAULT}
            placeholder={t("podcast:transfer.exportPlaceholder")}
            placeholderTextColor={colors.text.muted}
          />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
