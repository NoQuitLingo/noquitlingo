/** Bundled CLDR time-unit patterns. Only used when a native Intl formatter
 * converts the requested unit/number instead of honoring it. Capture source:
 * repository Node Intl.NumberFormat; no runtime provider or translation call. */
export const durationUnitPatterns = {
  "en-US": {
    long: {
      hour: {
        other: "{value} hours",
        one: "{value} hour",
      },
      minute: {
        other: "{value} minutes",
        one: "{value} minute",
      },
      second: {
        other: "{value} seconds",
        one: "{value} second",
      },
    },
    short: {
      hour: {
        other: "{value} hr",
      },
      minute: {
        other: "{value} min",
      },
      second: {
        other: "{value} sec",
      },
    },
    narrow: {
      hour: {
        other: "{value}h",
      },
      minute: {
        other: "{value}m",
      },
      second: {
        other: "{value}s",
      },
    },
  },
  "zh-CN": {
    long: {
      hour: {
        other: "{value}小时",
      },
      minute: {
        other: "{value}分钟",
      },
      second: {
        other: "{value}秒钟",
      },
    },
    short: {
      hour: {
        other: "{value}小时",
      },
      minute: {
        other: "{value}分钟",
      },
      second: {
        other: "{value}秒",
      },
    },
    narrow: {
      hour: {
        other: "{value}小时",
      },
      minute: {
        other: "{value}分钟",
      },
      second: {
        other: "{value}秒",
      },
    },
  },
  "zh-TW": {
    long: {
      hour: {
        other: "{value} 小時",
      },
      minute: {
        other: "{value} 分鐘",
      },
      second: {
        other: "{value} 秒",
      },
    },
    short: {
      hour: {
        other: "{value} 小時",
      },
      minute: {
        other: "{value} 分鐘",
      },
      second: {
        other: "{value} 秒",
      },
    },
    narrow: {
      hour: {
        other: "{value} 小時",
      },
      minute: {
        other: "{value} 分鐘",
      },
      second: {
        other: "{value} 秒",
      },
    },
  },
  "ja-JP": {
    long: {
      hour: {
        other: "{value} 時間",
      },
      minute: {
        other: "{value} 分",
      },
      second: {
        other: "{value} 秒",
      },
    },
    short: {
      hour: {
        other: "{value} 時間",
      },
      minute: {
        other: "{value} 分",
      },
      second: {
        other: "{value} 秒",
      },
    },
    narrow: {
      hour: {
        other: "{value}h",
      },
      minute: {
        other: "{value}m",
      },
      second: {
        other: "{value}s",
      },
    },
  },
  "ko-KR": {
    long: {
      hour: {
        other: "{value}시간",
      },
      minute: {
        other: "{value}분",
      },
      second: {
        other: "{value}초",
      },
    },
    short: {
      hour: {
        other: "{value}시간",
      },
      minute: {
        other: "{value}분",
      },
      second: {
        other: "{value}초",
      },
    },
    narrow: {
      hour: {
        other: "{value}시간",
      },
      minute: {
        other: "{value}분",
      },
      second: {
        other: "{value}초",
      },
    },
  },
  "es-419": {
    long: {
      hour: {
        other: "{value} horas",
        one: "{value} hora",
      },
      minute: {
        other: "{value} minutos",
        one: "{value} minuto",
      },
      second: {
        other: "{value} segundos",
        one: "{value} segundo",
      },
    },
    short: {
      hour: {
        other: "{value} h",
      },
      minute: {
        other: "{value} min",
      },
      second: {
        other: "{value} s",
      },
    },
    narrow: {
      hour: {
        other: "{value}h",
      },
      minute: {
        other: "{value}min",
      },
      second: {
        other: "{value}s",
      },
    },
  },
  "pt-BR": {
    long: {
      hour: {
        other: "{value} horas",
        one: "{value} hora",
      },
      minute: {
        other: "{value} minutos",
        one: "{value} minuto",
      },
      second: {
        other: "{value} segundos",
        one: "{value} segundo",
      },
    },
    short: {
      hour: {
        other: "{value} h",
      },
      minute: {
        other: "{value} min",
      },
      second: {
        other: "{value} s",
      },
    },
    narrow: {
      hour: {
        other: "{value} h",
      },
      minute: {
        other: "{value} min",
      },
      second: {
        other: "{value} s",
      },
    },
  },
  "fr-FR": {
    long: {
      hour: {
        other: "{value} heures",
        one: "{value} heure",
      },
      minute: {
        other: "{value} minutes",
        one: "{value} minute",
      },
      second: {
        other: "{value} secondes",
        one: "{value} seconde",
      },
    },
    short: {
      hour: {
        other: "{value} h",
      },
      minute: {
        other: "{value} min",
      },
      second: {
        other: "{value} s",
      },
    },
    narrow: {
      hour: {
        other: "{value}h",
      },
      minute: {
        other: "{value}min",
      },
      second: {
        other: "{value}s",
      },
    },
  },
  "de-DE": {
    long: {
      hour: {
        other: "{value} Stunden",
        one: "{value} Stunde",
      },
      minute: {
        other: "{value} Minuten",
        one: "{value} Minute",
      },
      second: {
        other: "{value} Sekunden",
        one: "{value} Sekunde",
      },
    },
    short: {
      hour: {
        other: "{value} Std.",
      },
      minute: {
        other: "{value} Min.",
      },
      second: {
        other: "{value} Sek.",
      },
    },
    narrow: {
      hour: {
        other: "{value}h",
      },
      minute: {
        other: "{value} Min.",
      },
      second: {
        other: "{value} Sek.",
      },
    },
  },
  "ru-RU": {
    long: {
      hour: {
        other: "{value} часов",
        one: "{value} час",
        few: "{value} часа",
      },
      minute: {
        other: "{value} минут",
        one: "{value} минута",
        few: "{value} минуты",
      },
      second: {
        other: "{value} секунд",
        one: "{value} секунда",
        few: "{value} секунды",
      },
    },
    short: {
      hour: {
        other: "{value} ч",
      },
      minute: {
        other: "{value} мин",
      },
      second: {
        other: "{value} с",
      },
    },
    narrow: {
      hour: {
        other: "{value} ч",
      },
      minute: {
        other: "{value} мин",
      },
      second: {
        other: "{value} с",
      },
    },
  },
  "ar-SA": {
    long: {
      hour: {
        other: "{value} ساعة",
        one: "ساعة",
        two: "ساعتان",
        few: "{value} ساعات",
      },
      minute: {
        other: "{value} دقيقة",
        one: "دقيقة",
        two: "دقيقتان",
        few: "{value} دقائق",
      },
      second: {
        other: "{value} ثانية",
        one: "ثانية",
        two: "ثانيتان",
        few: "{value} ثوانٍ",
      },
    },
    short: {
      hour: {
        other: "{value} س",
      },
      minute: {
        other: "{value} د",
      },
      second: {
        other: "{value} ث",
      },
    },
    narrow: {
      hour: {
        other: "{value} س",
      },
      minute: {
        other: "{value} د",
      },
      second: {
        other: "{value} ث",
      },
    },
  },
  "hi-IN": {
    long: {
      hour: {
        other: "{value} घंटे",
        one: "{value} घंटा",
      },
      minute: {
        other: "{value} मिनट",
      },
      second: {
        other: "{value} सेकंड",
      },
    },
    short: {
      hour: {
        other: "{value} घं॰",
      },
      minute: {
        other: "{value} मि॰",
      },
      second: {
        other: "{value} से॰",
      },
    },
    narrow: {
      hour: {
        other: "{value} घं",
      },
      minute: {
        other: "{value} मि",
      },
      second: {
        other: "{value} से",
      },
    },
  },
  "id-ID": {
    long: {
      hour: {
        other: "{value} jam",
      },
      minute: {
        other: "{value} menit",
      },
      second: {
        other: "{value} detik",
      },
    },
    short: {
      hour: {
        other: "{value} j",
      },
      minute: {
        other: "{value} mnt",
      },
      second: {
        other: "{value} dtk",
      },
    },
    narrow: {
      hour: {
        other: "{value} j",
      },
      minute: {
        other: "{value} mnt",
      },
      second: {
        other: "{value} dtk",
      },
    },
  },
  "vi-VN": {
    long: {
      hour: {
        other: "{value} giờ",
      },
      minute: {
        other: "{value} phút",
      },
      second: {
        other: "{value} giây",
      },
    },
    short: {
      hour: {
        other: "{value} giờ",
      },
      minute: {
        other: "{value} phút",
      },
      second: {
        other: "{value} giây",
      },
    },
    narrow: {
      hour: {
        other: "{value} giờ",
      },
      minute: {
        other: "{value} phút",
      },
      second: {
        other: "{value} giây",
      },
    },
  },
  "th-TH": {
    long: {
      hour: {
        other: "{value} ชั่วโมง",
      },
      minute: {
        other: "{value} นาที",
      },
      second: {
        other: "{value} วินาที",
      },
    },
    short: {
      hour: {
        other: "{value} ชม.",
      },
      minute: {
        other: "{value} นาที",
      },
      second: {
        other: "{value} วิ",
      },
    },
    narrow: {
      hour: {
        other: "{value}ชม.",
      },
      minute: {
        other: "{value}นาที",
      },
      second: {
        other: "{value}วิ",
      },
    },
  },
  ar: {
    long: {
      hour: {
        other: "{value} ساعة",
        one: "ساعة",
        two: "ساعتان",
        few: "{value} ساعات",
      },
      minute: {
        other: "{value} دقيقة",
        one: "دقيقة",
        two: "دقيقتان",
        few: "{value} دقائق",
      },
      second: {
        other: "{value} ثانية",
        one: "ثانية",
        two: "ثانيتان",
        few: "{value} ثوان",
      },
    },
    short: {
      hour: {
        other: "{value} س",
      },
      minute: {
        other: "{value} د",
      },
      second: {
        other: "{value} ث",
      },
    },
    narrow: {
      hour: {
        other: "{value} س",
      },
      minute: {
        other: "{value} د",
      },
      second: {
        other: "{value} ث",
      },
    },
  },
} as const;
