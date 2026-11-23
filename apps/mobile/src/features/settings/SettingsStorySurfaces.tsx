import type { ComponentType } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { getServerHostLabel } from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  ArrowLeftRight,
  Bell,
  BookOpen,
  Cloud,
  Gauge,
  Key,
  Palette,
  RefreshCw,
  Trash2,
  Upload,
  Volume2,
} from "lucide-react-native";

import { rgbaToken } from "../../styles/tokens";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";
import { ForwardChevronIcon } from "../../components/ui/DirectionalIcons";

type IconComponent = ComponentType<{ size?: number; color?: string }>;

export type SettingsStoryAccount = {
  id: string;
  email: string;
  backendBaseUrl: string;
  active?: boolean;
  switching?: boolean;
  removing?: boolean;
};

export type SettingsStoryWordbook = {
  id: number;
  name: string;
  wordCount: number;
  active?: boolean;
};

export type SettingsStoryCacheInfo = {
  available: boolean;
  sizeBytes: number;
  maxSizeBytes: number;
  busy?: boolean;
  message?: string;
};

export function SettingsGeneralSurface() {
  const { formatter, t } = useI18n();
  return (
    <SettingsFrame title={t("settings:screen.title")}>
      <SettingsSection title={t("settings:screen.categories.preferences")}>
        <SettingsRow
          icon={Palette}
          label={t("settings:theme.title")}
          value={t("settings:theme.system")}
        />
        <SettingsRow
          icon={Volume2}
          label={t("settings:preferences.autoPronounce")}
          switchValue
        />
        <SettingsRow
          icon={Gauge}
          label={t("settings:preferences.speechSpeed")}
          value={t("settings:preferences.speedValue", {
            speed: formatter.formatNumber(1.25),
          })}
        />
        <SettingsRow
          icon={Bell}
          label={t("settings:notifications.dailyReminder")}
          switchValue={false}
        />
      </SettingsSection>
      <SettingsSection title={t("settings:learning.sectionTitle")}>
        <SettingsRow
          icon={Gauge}
          label={t("settings:learning.markerPrefetch")}
          switchValue
        />
        <SettingsRow
          icon={Gauge}
          label={t("settings:learning.collocationLevel")}
          value={t("settings:learning.collocation.core")}
        />
        <SettingsRow
          icon={Gauge}
          label={t("settings:learning.podcastShortcutMode")}
          value={t("settings:learning.shortcut.vim")}
        />
        <Text className="text-text-muted text-xs leading-5 px-4 pt-2 pb-1">
          {t("settings:story.learningHelp")}
        </Text>
      </SettingsSection>
    </SettingsFrame>
  );
}

export function SettingsAccountsSurface({
  accounts,
}: {
  accounts: SettingsStoryAccount[];
}) {
  const { t } = useI18n();
  const { nativeWindFallbacks } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const activeAccount = accounts.find((account) => account.active);

  return (
    <SettingsFrame title={t("settings:story.accountManager")}>
      <SettingsSection title={t("settings:account.title")}>
        <View
          className="flex-row items-center p-4 rounded-xl"
          style={themedStyles.rowShell}
        >
          <View style={themedStyles.avatarCircle}>
            <Text style={themedStyles.avatarText}>
              {activeAccount?.email[0]?.toUpperCase() || "U"}
            </Text>
          </View>
          <View className="ml-4 flex-1">
            <Text className="text-text-primary font-bold text-lg">
              {activeAccount
                ? t("settings:story.primaryLearner")
                : t("settings:story.user")}
            </Text>
            <Text className="text-text-muted text-sm">
              {activeAccount?.email || t("auth:account.noActiveSession")}
            </Text>
            {activeAccount?.backendBaseUrl ? (
              <Text className="text-text-muted text-xs mt-1">
                {getServerHostLabel(
                  activeAccount.backendBaseUrl,
                  t("auth:account.unknownServer"),
                )}
              </Text>
            ) : null}
          </View>
        </View>
        <SettingsRow
          icon={Key}
          label={t("auth:account.actions.changePassword")}
          value={t("settings:story.secure")}
        />
        <View className="px-2 pb-2">
          {accounts.map((account) => (
            <View
              key={account.id}
              className="flex-row items-center justify-between rounded-xl px-3 py-3 mb-2"
              style={themedStyles.rowShell}
            >
              <View className="flex-1 pr-3">
                <Text className="text-text-primary font-medium">
                  {account.email}
                </Text>
                <Text className="text-text-muted text-xs mt-1">
                  {getServerHostLabel(
                    account.backendBaseUrl,
                    t("auth:account.unknownServer"),
                  )}
                </Text>
              </View>
              <View className="flex-row items-center gap-2">
                {account.active ? (
                  <View
                    className="rounded-full px-2.5 py-1"
                    style={nativeWindFallbacks.primarySoft}
                  >
                    <Text className="text-action-primary-bg text-[10px] font-bold uppercase">
                      {t("settings:story.active")}
                    </Text>
                  </View>
                ) : (
                  <ActionPill
                    icon={ArrowLeftRight}
                    label={
                      account.switching
                        ? t("settings:account.switching")
                        : t("settings:story.switch")
                    }
                  />
                )}
                <ActionPill
                  icon={Trash2}
                  label={
                    account.removing
                      ? t("settings:story.deleting")
                      : t("common:actions.delete")
                  }
                  danger
                />
              </View>
            </View>
          ))}
        </View>
      </SettingsSection>
    </SettingsFrame>
  );
}

export function SettingsServerConnectionSurface({
  enabled = true,
  backendBaseUrl = "https://api.lumoralingo.local",
}: {
  enabled?: boolean;
  backendBaseUrl?: string;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  return (
    <SettingsFrame title={t("settings:story.connection")}>
      <SettingsSection title={t("settings:server.title")}>
        <SettingsRow
          icon={Cloud}
          label={t("settings:server.customToggle")}
          switchValue={enabled}
        />
        {enabled ? (
          <View className="p-4 gap-3">
            <View>
              <Text className="text-text-muted text-xs uppercase mb-2 font-bold">
                {t("settings:server.address")}
              </Text>
              <TextInput
                editable={false}
                value={backendBaseUrl}
                className="rounded-xl p-3 text-text-primary"
                style={themedStyles.textInputShell}
                placeholder={t("settings:server.addressPlaceholder")}
                placeholderTextColor={colors.text.muted}
              />
              <Text className="text-text-muted text-xs mt-2">
                {t("settings:server.addressExample")}
              </Text>
            </View>
          </View>
        ) : null}
      </SettingsSection>
    </SettingsFrame>
  );
}

export function SettingsPlaybackCacheSurface({
  cacheInfo,
}: {
  cacheInfo: SettingsStoryCacheInfo;
}) {
  const { formatter, t } = useI18n();
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const usagePercent =
    cacheInfo.available && cacheInfo.maxSizeBytes > 0
      ? Math.min(100, (cacheInfo.sizeBytes / cacheInfo.maxSizeBytes) * 100)
      : 0;
  const summary = cacheInfo.busy
    ? t("settings:podcast.cache.checking")
    : cacheInfo.available
      ? t("settings:podcast.cache.usage", {
          maximum: formatter.formatFileSize(cacheInfo.maxSizeBytes),
          used: formatter.formatFileSize(cacheInfo.sizeBytes),
        })
      : t("settings:podcast.cache.unavailable");

  return (
    <SettingsFrame title={t("settings:story.podcastCache")}>
      <SettingsSection title={t("settings:podcast.title")}>
        <SettingsRow
          icon={Gauge}
          label={t("settings:podcast.speed")}
          value={t("settings:preferences.speedValue", {
            speed: formatter.formatNumber(1.5),
          })}
        />
        <SettingsRow
          icon={Cloud}
          label={t("settings:podcast.proxyAudio")}
          switchValue
        />
        <View className="p-4 rounded-xl" style={themedStyles.rowShell}>
          <View className="flex-row items-start justify-between gap-3">
            <View className="flex-1">
              <View className="flex-row items-center">
                <Cloud size={20} color={colors.text.muted} />
                <Text className="text-text-primary ml-3 font-semibold">
                  {t("settings:podcast.cache.title")}
                </Text>
              </View>
              <Text className="text-text-muted text-xs leading-5 mt-2">
                {t("settings:podcast.cache.description")}
              </Text>
            </View>
            <Text className="text-text-secondary text-xs font-bold text-right mt-1">
              {summary}
            </Text>
          </View>
          <View className="mt-4" style={themedStyles.cacheProgressTrack}>
            <View
              style={[
                themedStyles.cacheProgressFill,
                { width: `${usagePercent}%` },
              ]}
            />
          </View>
          <View className="flex-row gap-2 mt-4">
            <CacheButton
              icon={cacheInfo.busy ? undefined : RefreshCw}
              label={t("common:actions.refresh")}
              busy={cacheInfo.busy}
            />
            <CacheButton
              icon={Trash2}
              label={t("common:actions.clear")}
              disabled={!cacheInfo.available}
              danger={cacheInfo.available}
            />
          </View>
          {cacheInfo.message ? (
            <Text className="text-text-muted text-xs leading-5 mt-3">
              {cacheInfo.message}
            </Text>
          ) : null}
        </View>
      </SettingsSection>
    </SettingsFrame>
  );
}

export function SettingsWordbooksSurface({
  wordbooks,
  activeWordCount = 143,
}: {
  wordbooks: SettingsStoryWordbook[];
  activeWordCount?: number;
}) {
  const { formatter, t } = useI18n();
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const activeWordbooks = wordbooks.filter((book) => book.active);

  return (
    <SettingsFrame title={t("settings:wordbooks.title")}>
      <SettingsSection title={t("settings:wordbooks.title")}>
        <View className="p-4 gap-3">
          <View className="flex-row gap-2">
            <View
              className="flex-1 rounded-xl border px-3 py-3"
              style={nativeWindFallbacks.primarySoft}
            >
              <View className="flex-row items-center justify-center">
                <Upload size={14} color={colors.action.primaryBg} />
                <Text className="ml-2 text-action-primary-bg text-xs font-bold uppercase">
                  {t("settings:wordbooks.importFile")}
                </Text>
              </View>
            </View>
            <View
              className="rounded-xl border border-border-subtle bg-surface-canvas px-3 py-3"
              style={nativeWindFallbacks.borderSubtle}
            >
              <RefreshCw size={14} color={colors.text.muted} />
            </View>
          </View>
          <Text className="text-text-muted text-xs leading-5">
            {t("settings:story.wordbooksDescription")}
          </Text>
          {activeWordbooks.length > 0 ? (
            <View
              className="rounded-xl border border-border-subtle bg-surface-canvas px-3 py-2"
              style={nativeWindFallbacks.borderSubtle}
            >
              <Text className="text-text-secondary text-xs leading-5">
                {t("settings:story.activeWordbooks", {
                  count: activeWordbooks.length,
                  formattedCount: formatter.formatNumber(
                    activeWordbooks.length,
                  ),
                  names: formatter.formatList(
                    activeWordbooks.map((book) => book.name),
                  ),
                })}
              </Text>
            </View>
          ) : null}
          <View
            className="rounded-xl border border-border-subtle bg-surface-canvas overflow-hidden"
            style={nativeWindFallbacks.borderSubtle}
          >
            {wordbooks.map((book, index) => (
              <View
                key={book.id}
                className="px-3 py-3"
                style={
                  index < wordbooks.length - 1
                    ? nativeWindFallbacks.borderBottomSubtle
                    : undefined
                }
              >
                <View className="flex-row items-start justify-between gap-3">
                  <View className="flex-1">
                    <View className="flex-row items-center">
                      <BookOpen
                        size={14}
                        color={
                          book.active
                            ? colors.action.primaryBg
                            : colors.text.muted
                        }
                      />
                      <Text className="ml-2 text-text-primary font-medium">
                        {book.name}
                      </Text>
                    </View>
                    <Text className="text-text-muted text-xs mt-1">
                      {t(
                        book.active
                          ? "settings:story.wordSummaryActive"
                          : "settings:story.wordSummary",
                        {
                          count: book.wordCount,
                          formattedCount: formatter.formatNumber(
                            book.wordCount,
                          ),
                        },
                      )}
                    </Text>
                  </View>
                  <View className="flex-row items-center gap-2">
                    <View
                      className="rounded-lg border px-2.5 py-1.5"
                      style={
                        book.active
                          ? nativeWindFallbacks.primarySoft
                          : nativeWindFallbacks.borderSubtle
                      }
                    >
                      <Text
                        className={`text-[10px] font-bold uppercase ${book.active ? "text-action-primary-bg" : "text-text-secondary"}`}
                      >
                        {book.active
                          ? t("settings:story.enabled")
                          : t("settings:story.enable")}
                      </Text>
                    </View>
                    <View
                      className="rounded-lg border border-border-subtle bg-surface-card px-2.5 py-1.5"
                      style={nativeWindFallbacks.borderSubtle}
                    >
                      <Trash2 size={12} color={colors.text.muted} />
                    </View>
                  </View>
                </View>
              </View>
            ))}
          </View>
          <Text className="text-text-muted text-xs">
            {t("settings:story.activeHighlightedWords", {
              formattedCount: formatter.formatNumber(activeWordCount),
            })}
          </Text>
        </View>
      </SettingsSection>
    </SettingsFrame>
  );
}

function SettingsFrame({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  const { surfaces } = useMobileTheme();
  return (
    <View className="bg-surface-canvas p-4" style={surfaces.page}>
      <Text className="text-text-primary text-3xl font-serif font-bold mb-8">
        {title}
      </Text>
      {children}
    </View>
  );
}

function SettingsSection({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  const themedStyles = useThemedStyles(styles);
  return (
    <View className="mb-8">
      <Text className="text-text-muted text-xs font-bold uppercase tracking-wider mb-2 ml-4">
        {title}
      </Text>
      <View className="bg-surface-card" style={themedStyles.sectionShell}>
        {children}
      </View>
    </View>
  );
}

function SettingsRow({
  icon: Icon,
  label,
  value,
  switchValue,
}: {
  icon: IconComponent;
  label: string;
  value?: string;
  switchValue?: boolean;
}) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  return (
    <View
      className="flex-row items-center justify-between p-4 rounded-xl"
      style={themedStyles.rowShell}
    >
      <View className="flex-row items-center flex-1 pr-3">
        <Icon size={20} color={colors.text.muted} />
        <Text className="text-text-primary ml-3 font-medium">{label}</Text>
      </View>
      {typeof switchValue === "boolean" ? (
        <Switch
          trackColor={{
            false: colors.border.default,
            true: colors.text.primary,
          }}
          thumbColor={switchValue ? colors.text.inverse : colors.surface.raised}
          value={switchValue}
          disabled
        />
      ) : (
        <View className="flex-row items-center">
          {value ? (
            <Text className="text-text-secondary text-sm me-2">{value}</Text>
          ) : null}
          <ForwardChevronIcon size={16} color={colors.text.muted} />
        </View>
      )}
    </View>
  );
}

function ActionPill({
  icon: Icon,
  label,
  danger = false,
}: {
  icon: IconComponent;
  label: string;
  danger?: boolean;
}) {
  const { nativeWindFallbacks, colors } = useMobileTheme();
  return (
    <View
      className="rounded-full border border-border-default bg-surface-canvas px-2.5 py-1"
      style={nativeWindFallbacks.borderDefault}
    >
      <View className="flex-row items-center">
        <Icon
          size={12}
          color={danger ? colors.status.error : colors.text.primary}
        />
        <Text
          className={`text-[10px] font-bold uppercase ml-1 ${danger ? "text-action-destructive-bg" : "text-text-primary"}`}
        >
          {label}
        </Text>
      </View>
    </View>
  );
}

function CacheButton({
  icon: Icon,
  label,
  busy = false,
  disabled = false,
  danger = false,
}: {
  icon?: IconComponent;
  label: string;
  busy?: boolean;
  disabled?: boolean;
  danger?: boolean;
}) {
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  return (
    <Pressable
      className="flex-1 rounded-xl border border-border-subtle bg-surface-canvas px-3 py-3"
      style={[
        nativeWindFallbacks.borderSubtle,
        disabled ? themedStyles.disabledControl : null,
      ]}
    >
      <View className="flex-row items-center justify-center">
        {busy ? (
          <ActivityIndicator size="small" color={colors.text.primary} />
        ) : Icon ? (
          <Icon
            size={14}
            color={danger ? colors.status.error : colors.text.primary}
          />
        ) : null}
        <Text
          className={`ml-2 text-xs font-bold uppercase ${danger ? "text-action-destructive-bg" : disabled ? "text-text-muted" : "text-text-primary"}`}
        >
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = createThemedStyles(({ colors, shadows }) => ({
  sectionShell: {
    backgroundColor: colors.surface.card,
    borderRadius: 24,
    padding: 6,
    borderWidth: 1,
    borderColor: colors.border.default,
    ...shadows.soft,
  },
  rowShell: {
    backgroundColor: rgbaToken(colors.surface.raisedRgb, 0.6),
    borderRadius: 12,
    marginBottom: 6,
    borderWidth: 1,
    borderColor: colors.border.subtle,
  },
  textInputShell: {
    backgroundColor: rgbaToken(colors.surface.raisedRgb, 0.8),
    borderWidth: 1,
    borderColor: colors.border.subtle,
  },
  avatarCircle: {
    alignItems: "center",
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.16),
    borderRadius: 999,
    height: 48,
    justifyContent: "center",
    width: 48,
  },
  avatarText: {
    color: colors.action.primaryBg,
    fontSize: 18,
    fontWeight: "800",
  },
  cacheProgressFill: {
    backgroundColor: colors.text.primary,
    borderRadius: 999,
    height: "100%",
  },
  cacheProgressTrack: {
    backgroundColor: colors.border.default,
    borderRadius: 999,
    height: 8,
    overflow: "hidden",
  },
  disabledControl: { opacity: 0.5 },
}));
