export const BUSINESS_TIMEZONE = "Asia/Dhaka";

export const DHAKA_MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export interface BusinessDateRanges {
  timezone: typeof BUSINESS_TIMEZONE;
  todayLabel: string;
  thisMonthLabel: string;
  lastMonthLabel: string;
  todayStart: Date;
  todayEnd: Date;
  thisMonthStart: Date;
  thisMonthEnd: Date;
  lastMonthStart: Date;
  lastMonthEnd: Date;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * Extracts calendar year, month (1-12), and day (1-31) in Asia/Dhaka regardless of host OS timezone.
 */
export function getAsiaDhakaDateParts(referenceDate: Date = new Date()): {
  year: number;
  month: number;
  day: number;
} {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: BUSINESS_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(referenceDate);
  const year = Number(parts.find((p) => p.type === "year")?.value);
  const month = Number(parts.find((p) => p.type === "month")?.value);
  const day = Number(parts.find((p) => p.type === "day")?.value);
  return { year, month, day };
}

/**
 * Computes exact UTC Date boundaries for today, this month, and last month in Asia/Dhaka (UTC+06:00).
 */
export function getAsiaDhakaDateRanges(
  referenceDate: Date = new Date()
): BusinessDateRanges {
  const { year, month, day } = getAsiaDhakaDateParts(referenceDate);
  const yearStr = String(year);
  const monthStr = pad2(month);
  const dayStr = pad2(day);

  const todayStart = new Date(`${yearStr}-${monthStr}-${dayStr}T00:00:00.000+06:00`);
  const todayEnd = new Date(`${yearStr}-${monthStr}-${dayStr}T23:59:59.999+06:00`);

  const thisMonthStart = new Date(`${yearStr}-${monthStr}-01T00:00:00.000+06:00`);
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextMonthStart = new Date(
    `${nextYear}-${pad2(nextMonth)}-01T00:00:00.000+06:00`
  );
  const thisMonthEnd = new Date(nextMonthStart.getTime() - 1);

  const prevYear = month === 1 ? year - 1 : year;
  const prevMonth = month === 1 ? 12 : month - 1;
  const lastMonthStart = new Date(
    `${prevYear}-${pad2(prevMonth)}-01T00:00:00.000+06:00`
  );
  const lastMonthEnd = new Date(thisMonthStart.getTime() - 1);

  return {
    timezone: BUSINESS_TIMEZONE,
    todayLabel: `${yearStr}-${monthStr}-${dayStr}`,
    thisMonthLabel: `${DHAKA_MONTH_NAMES[month - 1]} ${year}`,
    lastMonthLabel: `${DHAKA_MONTH_NAMES[prevMonth - 1]} ${prevYear}`,
    todayStart,
    todayEnd,
    thisMonthStart,
    thisMonthEnd,
    lastMonthStart,
    lastMonthEnd,
  };
}

export function formatCurrencyAmount(amount: number, currency = "usd"): string {
  const normalized = (currency || "usd").toUpperCase();
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: normalized,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(safeAmount);
  } catch {
    return `${safeAmount.toFixed(2)} ${normalized}`;
  }
}
