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
import { getMobileActionFailureFeedback } from "../../src/utils/mobileActionFailure";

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
        getMobileActionFailureFeedback(error, {
          title: "Export failed",
          message: "Could not export podcast subscriptions.",
        }),
      );
    } finally {
      setExporting(false);
    }
  };

  const handleImport = async () => {
    const content = importText.trim();
    if (!content) {
      setImportMessage("Paste OPML XML first.");
      return;
    }

    setImportMessage("");
    setImporting(true);
    try {
      const fileUri = `${cacheDirectory || ""}podcasts-import.opml`;
      await writeAsStringAsync(fileUri, content, {
        encoding: EncodingType.UTF8,
      });
      const result = await podcastApi.importOPMLFromFile(fileUri);
      podcastActivity.subscriptionsImported({
        sourceId: "mobile:podcast-opml",
        resource: {
          type: "podcast_subscription_collection",
          id: "subscriptions",
          title: "Podcast subscriptions",
        },
        imported: result?.imported ?? 0,
        skipped: result?.skipped,
        failed: result?.failed,
        total: result?.total,
      });
      setImportMessage(
        `Imported ${result?.imported ?? 0}, skipped ${result?.skipped ?? 0}, failed ${result?.failed ?? 0}.`,
      );
    } catch (error) {
      void showNativeAlert(
        getMobileActionFailureFeedback(error, {
          title: "Import failed",
          message: "Could not import podcast subscriptions.",
        }),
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
        <TouchableOpacity onPress={() => router.back()} className="p-2 -ml-2">
          <ChevronLeft size={24} color={ICON_PRIMARY} />
        </TouchableOpacity>
        <Text className="text-text-primary font-bold ml-2">
          OPML Import/Export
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
              Import OPML
            </Text>
          </View>
          <Text className="text-text-muted text-xs mb-3">
            Paste OPML XML and import subscriptions.
          </Text>
          <TextInput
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
              className="mt-2 text-xs text-text-secondary"
              testID="opml-import-message"
            >
              {importMessage}
            </Text>
          ) : null}
          <TouchableOpacity
            onPress={handleImport}
            disabled={importing}
            className="mt-3 py-2 rounded-lg border items-center"
            style={STYLE_TINT_PRIMARY}
          >
            {importing ? (
              <ActivityIndicator size="small" color={ICON_PRIMARY} />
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
              Export OPML
            </Text>
          </View>
          <TouchableOpacity
            onPress={handleExport}
            disabled={exporting}
            className="py-2 rounded-lg border items-center mb-3"
            style={STYLE_TINT_INFO}
          >
            {exporting ? (
              <ActivityIndicator size="small" color={ICON_INFO} />
            ) : (
              <Text className="text-action-info-bg text-xs font-bold uppercase">
                Generate Export
              </Text>
            )}
          </TouchableOpacity>

          <TextInput
            value={exportText}
            editable={false}
            multiline
            className="bg-surface-canvas border border-border-default rounded-lg p-3 text-text-secondary min-h-[180px]"
            style={STYLE_BORDER_DEFAULT}
            placeholder="Exported XML will appear here"
            placeholderTextColor={ICON_MUTED}
          />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
