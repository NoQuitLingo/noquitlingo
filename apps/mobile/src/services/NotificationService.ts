import * as Device from "expo-device";
import type * as ExpoNotifications from "expo-notifications";
import { Platform } from "react-native";
import { mobileRoutes } from "../navigation/routes";
import { colorTokens } from "../styles/tokens";

type NotificationsModule = typeof ExpoNotifications;

let notificationsModulePromise: Promise<NotificationsModule | null> | null = null;
let notificationHandlerConfigured = false;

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
    console.warn("Failed to configure notification handler", error);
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
        console.warn(
          "expo-notifications is unavailable in this environment",
          error,
        );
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
        await Notifications.setNotificationChannelAsync("daily-reminder", {
          name: "Daily Reminder",
          importance: Notifications.AndroidImportance.MAX,
          vibrationPattern: [0, 250, 250, 250],
          lightColor: colorTokens.accent.infoHex,
        });
      }

      if (!Device.isDevice) {
        console.warn("Push notifications require a physical device");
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
      console.warn(
        "Push notifications are unavailable in this environment",
        error,
      );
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
      console.warn("Failed to clear existing notification schedule", error);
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
          title: "Time to Practice! 🧠",
          body: "Keep your streak alive. 15 minutes a day masters the tense.",
          sound: true,
          data: { url: mobileRoutes.tabReview() },
        },
        trigger,
      });
      return true;
    } catch (e) {
      console.warn("Failed to schedule notification", e);
      return false;
    }
  }

  // Debugging helper
  async checkScheduled() {
    const Notifications = await getNotificationsModule();
    if (!Notifications) return;

    const scheduled = await Notifications.getAllScheduledNotificationsAsync();
    console.log(
      "Scheduled Notifications:",
      scheduled.map((n) => n.trigger),
    );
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
