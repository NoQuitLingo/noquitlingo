// Spoken-form normalization adapted from KittenML/KittenTTS's tts_norm.py (Apache-2.0).
// Keep sentence punctuation: it carries prosody into the acoustic model.
import { cardinal, ordinal, year } from "./vendor/num2words-en";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const DIGITS = "zero one two three four five six seven eight nine".split(" ");
const MAG: Record<string, string> = {
  k: "thousand",
  m: "million",
  b: "billion",
  t: "trillion",
};
const UNITS: Record<string, string> = {
  km: "kilometres",
  mi: "miles",
  cm: "centimetres",
  mm: "millimetres",
  kg: "kilograms",
  lb: "pounds",
  lbs: "pounds",
  oz: "ounces",
  ml: "millilitres",
  l: "litres",
  ft: "feet",
  in: "inches",
  hr: "hours",
  hrs: "hours",
  min: "minutes",
  mins: "minutes",
  sec: "seconds",
  secs: "seconds",
  ms: "milliseconds",
  gb: "gigabytes",
  mb: "megabytes",
  kb: "kilobytes",
  tb: "terabytes",
  hz: "hertz",
  khz: "kilohertz",
  mhz: "megahertz",
  ghz: "gigahertz",
  kw: "kilowatts",
  mph: "miles per hour",
  kph: "kilometres per hour",
};
const ABBREVIATIONS: Record<string, string> = {
  mr: "Mister",
  mrs: "Missus",
  ms: "Miss",
  dr: "Doctor",
  prof: "Professor",
  rev: "Reverend",
  hon: "Honourable",
  ext: "extension",
  approx: "approximately",
  vs: "versus",
  est: "estimated",
  dept: "department",
  univ: "university",
  fig: "figure",
  eq: "equation",
  ref: "reference",
  vol: "volume",
  incl: "including",
  excl: "excluding",
  min: "minimum",
  max: "maximum",
  avg: "average",
  mt: "mount",
  ft: "fort",
  appt: "appointment",
  pp: "pages",
  jr: "Junior",
  sr: "Senior",
  inc: "Incorporated",
  ltd: "Limited",
  corp: "Corporation",
  mins: "minutes",
  hrs: "hours",
  wks: "weeks",
  yrs: "years",
};
const DATES: Record<string, string> = {
  Mon: "Monday",
  Tue: "Tuesday",
  Tues: "Tuesday",
  Wed: "Wednesday",
  Weds: "Wednesday",
  Thu: "Thursday",
  Thur: "Thursday",
  Thurs: "Thursday",
  Fri: "Friday",
  Sat: "Saturday",
  Sun: "Sunday",
  Jan: "January",
  Feb: "February",
  Mar: "March",
  Apr: "April",
  Jun: "June",
  Jul: "July",
  Aug: "August",
  Sep: "September",
  Sept: "September",
  Oct: "October",
  Nov: "November",
  Dec: "December",
};
const SYMBOLS: Record<string, string> = {
  "%": "percent",
  "&": "and",
  "@": "at",
  "+": "plus",
  "=": "equals",
  "×": "times",
  "÷": "divided by",
  "<": "less than",
  ">": "greater than",
  "~": "about",
  "°": "degrees",
  "€": "euros",
  "£": "pounds",
  "¥": "yen",
  "©": "copyright",
  "™": "trademark",
  "§": "section",
};
const ROMAN: Record<string, number> = {
  i: 1,
  ii: 2,
  iii: 3,
  iv: 4,
  v: 5,
  vi: 6,
  vii: 7,
  viii: 8,
  ix: 9,
  x: 10,
  xi: 11,
  xii: 12,
};
function card(raw: string | number): string {
  const text = String(raw).replace(/,/g, "");
  try {
    return cardinal(BigInt(text));
  } catch {
    return [...text].map((c) => DIGITS[Number(c)] ?? "").join(" ");
  }
}
function spokenYear(value: number): string {
  return value >= 1100 && value <= 2099 ? year(value) : card(value);
}
function decimal(raw: string): string {
  const [whole = "0", fraction] = raw.replace(/,/g, "").split(".");
  return fraction === undefined
    ? card(whole)
    : `${card(whole || "0")} point ${[...fraction].map((c) => DIGITS[Number(c)]).join(" ")}`;
}
function finalDot(match: string, tail: string, spoken: string): string {
  return match.endsWith(".") &&
    (!tail.trim() || (/^\s/.test(tail) && /^[A-Z]/.test(tail.trim())))
    ? spoken + "."
    : spoken;
}
function date(month: number, day: number, y: number, original: string): string {
  return month >= 1 && month <= 12 && day >= 1 && day <= 31
    ? `${MONTHS[month - 1]} ${ordinal(day)}, ${spokenYear(y)}`
    : original;
}

export function normalizeNanoEnglish(text: string): string {
  let s = text
    .normalize("NFKC")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/—/g, " - ")
    .replace(/–/g, "-")
    .replace(/…/g, "...");
  s = s
    .replace(/https?:\/\/\S+|www\.\S+/g, " link ")
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.]+\b/g, " email address ");
  s = s
    .replace(/\be\.\s?g\./gi, "for example,")
    .replace(/\bi\.\s?e\./gi, "that is,")
    .replace(/\betc\./gi, "etcetera")
    .replace(/\bvs\.?\b/gi, "versus");
  s = s.replace(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g, (m, y, mo, d) =>
    date(+mo, +d, +y, m),
  );
  s = s.replace(/\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/g, (m, mo, d, y) =>
    date(+mo, +d, +y < 100 ? +y + (+y < 50 ? 2000 : 1900) : +y, m),
  );
  s = s.replace(
    new RegExp(`\\b(${MONTHS.join("|")})\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`, "gi"),
    (_, month, day, y) => `${month} ${ordinal(+day)}, ${spokenYear(+y)}`,
  );
  s = s.replace(
    /\b(\d{1,2}):(\d{2})(?:\s*([ap]\.?m\.?))?/gi,
    (m, h0, minutes, ampm, offset, whole) => {
      let h = +h0;
      const mi = +minutes;
      if (h > 23 || mi > 59) return m;
      let suffix = ampm ? (/^a/i.test(ampm) ? " AM" : " PM") : "";
      if (!ampm && h === 0) {
        h = 12;
        suffix = " AM";
      }
      const hour = h <= 12 || !suffix ? h : h - 12;
      const spoken =
        mi === 0
          ? `${card(hour)}${suffix ? "" : " o'clock"}`
          : `${card(hour)} ${mi < 10 ? "oh " : ""}${card(mi)}`;
      return finalDot(m, whole.slice(offset + m.length), spoken + suffix);
    },
  );
  s = s.replace(
    /\b(\d{1,2})\s*([ap])\.?m\.?(?![a-z])/gi,
    (m, h, a, offset, whole) =>
      +h < 1 || +h > 12
        ? m
        : finalDot(
            m,
            whole.slice(offset + m.length),
            `${card(h)} ${a.toLowerCase() === "a" ? "AM" : "PM"}`,
          ),
  );
  s = s.replace(
    /\b(?:\+?1[-.\s]?)?(?:\(\d{3}\)|\d{3})[-.\s]\d{3}[-.\s]?\d{0,4}\b/g,
    (m) => {
      const digits = m.replace(/\D/g, "");
      if (digits.length < 7 || digits.length > 11) return m;
      const start = digits.length === 11 && digits[0] === "1" ? 1 : 0;
      const groups = start ? ["one"] : [];
      for (const [a, b] of [
        [start, start + 3],
        [start + 3, start + 6],
        [start + 6, digits.length],
      ])
        if (a < digits.length)
          groups.push([...digits.slice(a, b)].map((n) => DIGITS[+n]).join(" "));
      return groups.join(", ");
    },
  );
  s = s.replace(
    /\$\s?(\d[\d,]*(?:\.\d+)?)(?:\s?([KkMmBbTt])\b)?/g,
    (_, raw, magnitude) => {
      const amount = raw.replace(/,/g, "");
      if (magnitude)
        return `${decimal(amount)} ${MAG[magnitude.toLowerCase()]} dollars`;
      const [whole, fraction] = amount.split(".");
      const cents = Number(((fraction ?? "") + "00").slice(0, 2));
      return `${card(whole)} dollar${BigInt(whole) === 1n ? "" : "s"}${cents ? ` and ${card(cents)} cent${cents === 1 ? "" : "s"}` : ""}`;
    },
  );
  s = s.replace(/\b(\d+)\.(\d+)\.(\d+)\b/g, (_, a, b, c) =>
    [a, b, c].map(card).join(" point "),
  );
  s = s.replace(/\b(\d{1,3})\/(\d{1,3})\b/g, (m, a, b) => {
    const common: Record<string, string> = {
      "1/2": "a half",
      "1/3": "a third",
      "2/3": "two thirds",
      "1/4": "a quarter",
      "3/4": "three quarters",
      "1/8": "an eighth",
    };
    return (
      common[`${+a}/${+b}`] ??
      (+b === 0 ? m : `${card(a)} ${ordinal(+b)}${+a === 1 ? "" : "s"}`)
    );
  });
  s = s.replace(
    /\b(\d[\d,]*(?:\.\d+)?)\s*([KMBT])\b/g,
    (_, n, mag) => `${decimal(n)} ${MAG[mag.toLowerCase()]}`,
  );
  s = s.replace(
    new RegExp(
      `\\b(\\d[\\d,]*(?:\\.\\d+)?)\\s?(${Object.keys(UNITS)
        .sort((a, b) => b.length - a.length)
        .join("|")})\\b`,
      "gi",
    ),
    (_, n, unit) => {
      let word = UNITS[unit.toLowerCase()];
      if (["1", "1.0"].includes(n.replace(/,/g, "")))
        word = word.replace(/s$/, "");
      return `${decimal(n)} ${word}`;
    },
  );
  s = s.replace(
    /([-−]?[\d.]+)\s?°\s?([CF])\b/gi,
    (_, n, unit) =>
      `${/^[-−]/.test(n) ? "minus " : ""}${decimal(n.replace(/^[-−]/, ""))} degrees ${unit.toUpperCase() === "C" ? "Celsius" : "Fahrenheit"}`,
  );
  s = s
    .replace(/\bSt\.\s+(?=[A-Z])/g, "Saint ")
    .replace(/\bSt\.(?=\s*$|\s*["')])/g, "Street.")
    .replace(/\bSt\.(?!\s+[A-Z])/g, "Street");
  s = s
    .replace(/\bAve\./g, "Avenue")
    .replace(/\bRd\./g, "Road")
    .replace(/\bBlvd\./g, "Boulevard")
    .replace(/\bNo\.\s*(?=\d)/g, "number ")
    .replace(/\bNos\.\s*(?=\d)/g, "numbers ");
  for (const [abbr, word] of Object.entries(DATES))
    s = s.replace(new RegExp(`\\b${abbr}\\.`, "g"), word);
  for (const [abbr, word] of Object.entries(ABBREVIATIONS))
    s = s.replace(new RegExp(`\\b${abbr}\\.`, "gi"), word);
  s = s.replace(
    /\b(chapter|section|part|volume|book|act|phase|appendix|world war|type|class|figure|table|step|stage)\s+([IVX]{1,4})\b/gi,
    (m, context, roman) =>
      ROMAN[roman.toLowerCase()]
        ? `${context} ${card(ROMAN[roman.toLowerCase()])}`
        : m,
  );
  s = s.replace(/\b(\d+)(?:st|nd|rd|th)\b/gi, (_, n) => ordinal(BigInt(n)));
  s = s.replace(
    /\b(\d+)\s?[-–—]\s?(\d+)\b/g,
    (_, a, b) => `${card(a)} to ${card(b)}`,
  );
  for (const [symbol, word] of Object.entries(SYMBOLS))
    s = s.split(symbol).join(` ${word} `);
  s = s.replace(/(?<![\w.])[-−](\d)/g, "minus $1");
  s = s.replace(/\b\d[\d,]*(?:\.\d+)?\b/g, (n) =>
    /^\d{4}$/.test(n) && +n >= 1100 && +n <= 2099 ? spokenYear(+n) : decimal(n),
  );
  return s
    .replace(/:/g, ",")
    .replace(/[_*`^|\\/\[\]{}<>]/g, " ")
    .replace(/\s+([.,!?;])/g, "$1")
    .replace(/([.,!?;])(?=[^\s"',.!?;])/g, "$1 ")
    .replace(/\s{2,}/g, " ")
    .trim();
}
