import * as Device from "expo-device";
import type * as ExpoNotifications from "expo-notifications";
import { Appearance, Platform } from "react-native";
import { resolveThemePreference } from "@noquitlingo/shared/theme";
import { useSettingsStore } from "@noquitlingo/store";
import type { MessageKey } from "@noquitlingo/i18n";
import { mobileRoutes } from "../navigation/routes";
import { getMobileTheme } from "../theme/mobileTheme";
import { reportMobileActionFailure } from "../utils/mobileActionFailure";
import { getMobileI18nRuntime } from "../i18n/mobileI18n";

type NotificationsModule = typeof ExpoNotifications;

let notificationsModulePromise: Promise<NotificationsModule | null> | null =
  null;
let notificationHandlerConfigured = false;

const translateNotificationMessage = (id: MessageKey, fallback: string) => {
  try {
    return getMobileI18nRuntime().t(id);
  } catch {
    return fallback;
  }
};

const configureNotificationHandler = (Notifications: NotificationsModule) => {
  if (notificationHandlerConfigured) return;
  notificationHandlerConfigured = true;

  try {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: true,
        // Expo SDK 54 NotificationBehavior includes banner/list flags
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
    });
  } catch (error) {
    reportMobileActionFailure(error, {
      operation: "notifications.handler.configure",
      severity: "warning",
    });
  }
};

const getNotificationsModule = async () => {
  if (!notificationsModulePromise) {
    notificationsModulePromise = import("expo-notifications")
      .then((Notifications) => {
        configureNotificationHandler(Notifications);
        return Notifications;
      })
      .catch((error) => {
        reportMobileActionFailure(error, {
          operation: "notifications.module.load",
          severity: "warning",
        });
        return null;
      });
  }

  return notificationsModulePromise;
};

class NotificationService {
  async isSupported() {
    try {
      const Notifications = await getNotificationsModule();
      if (!Notifications) return false;

      await Notifications.getPermissionsAsync();
      return true;
    } catch {
      return false;
    }
  }

  async registerForPushNotificationsAsync() {
    try {
      const Notifications = await getNotificationsModule();
      if (!Notifications) return false;

      if (Platform.OS === "android") {
        const theme = resolveThemePreference(
          useSettingsStore.getState().theme,
          Appearance.getColorScheme(),
        );
        const { colors } = getMobileTheme(theme);
        await Notifications.setNotificationChannelAsync("daily-reminder", {
          name: translateNotificationMessage(
            "settings:notifications.channelName",
            "Daily reminder",
          ),
          importance: Notifications.AndroidImportance.MAX,
          vibrationPattern: [0, 250, 250, 250],
          lightColor: colors.action.infoBg,
        });
      }

      if (!Device.isDevice) {
        return false;
      }

      const { status: existingStatus } =
        await Notifications.getPermissionsAsync();
      let finalStatus = existingStatus;

      if (existingStatus !== "granted") {
        const { status } = await Notifications.requestPermissionsAsync();
        finalStatus = status;
      }

      return finalStatus === "granted";
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "notifications.permission.request",
        severity: "warning",
      });
      return false;
    }
  }

  async scheduleDailyReminder(
    hour: number,
    minute: number,
    isEnabled: boolean,
  ) {
    const Notifications = await getNotificationsModule();
    if (!Notifications) return false;

    // 1. Cancel all existing first to avoid duplicates
    try {
      await Notifications.cancelAllScheduledNotificationsAsync();
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "notifications.schedule.clear",
        severity: "warning",
      });
      return false;
    }

    if (!isEnabled) {
      return true;
    }

    // 2. Schedule new
    const trigger = {
      hour,
      minute,
      repeats: true,
      type: Notifications.SchedulableTriggerInputTypes.DAILY,
    } as ExpoNotifications.DailyTriggerInput;

    // Fix for type safety if needed, but 'type' is explicit above
    try {
      await Notifications.scheduleNotificationAsync({
        content: {
          title: translateNotificationMessage(
            "settings:notifications.title",
            "Time to practice! 🧠",
          ),
          body: translateNotificationMessage(
            "settings:notifications.body",
            "Keep your streak alive. Fifteen minutes of practice can move you forward.",
          ),
          sound: true,
          data: { url: mobileRoutes.tabReview() },
        },
        trigger,
      });
      return true;
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "notifications.schedule.create",
        severity: "warning",
      });
      return false;
    }
  }

  async syncDailyReminder(reminderTime: string, isEnabled: boolean) {
    const [hourRaw, minuteRaw] = reminderTime.split(":");
    const hour = Number(hourRaw);
    const minute = Number(minuteRaw);

    if (!Number.isInteger(hour) || !Number.isInteger(minute)) {
      return false;
    }

    if (!isEnabled) {
      return this.scheduleDailyReminder(hour, minute, false);
    }

    const isGranted = await this.registerForPushNotificationsAsync();
    if (!isGranted) {
      return false;
    }

    return this.scheduleDailyReminder(hour, minute, true);
  }
}

export const notificationService = new NotificationService();
