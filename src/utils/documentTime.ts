import { dateLocale } from "../i18n/language";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// Labels are rendered for many sidebar rows on cursor changes. Reuse ICU's
// formatter instead of constructing one for every row on every keystroke.
const preciseFormatter = new Intl.DateTimeFormat(dateLocale, { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit", hour12: false });

/** The same buckets are used by typing, receipts, reloads and visible time labels. */
export function documentModifiedTime(timestamp: number, now = Date.now()): {
  label: string; nextChangeAt?: number; precise?: string;
} {
  const date = new Date(timestamp);
  const today = new Date(now);
  if (!Number.isFinite(date.getTime()) || !Number.isFinite(today.getTime())) return { label: "时间未知" };
  const precise = preciseFormatter.format(date);
  const age = Math.max(0, now - timestamp);
  if (age < 5 * MINUTE) return { label: "刚刚", precise, nextChangeAt: timestamp + 5 * MINUTE };
  if (age < 24 * HOUR) {
    const step = age < 30 * MINUTE ? 5 * MINUTE : age < HOUR ? 15 * MINUTE : age < 6 * HOUR ? HOUR : 3 * HOUR;
    const bucket = Math.floor(age / step) * step;
    return {
      label: age < HOUR ? `${bucket / MINUTE} 分钟前` : `${bucket / HOUR} 小时前`,
      precise, nextChangeAt: timestamp + bucket + step
    };
  }
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (date.getFullYear() === yesterday.getFullYear() && date.getMonth() === yesterday.getMonth() && date.getDate() === yesterday.getDate()) {
    return { label: "昨天", precise, nextChangeAt: new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).getTime() };
  }
  return { label: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`, precise };
}

export function documentModifiedLabel(timestamp: number, now = Date.now()): string {
  return documentModifiedTime(timestamp, now).label;
}
