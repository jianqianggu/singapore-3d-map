// Custom mobile-friendly date picker (quick month jumps + calendar) and
// scrollable 3-column clock wheel (Hour : 15-min : AM/PM) with post-selection rate display.

import { CONFIG } from "./config.js?v=distance-1";
import { classifyDepartureTime } from "./pricing.js?v=distance-1";

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

export const WHEEL_HOURS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
export const WHEEL_MINUTES = [0, 15, 30, 45];
export const WHEEL_PERIODS = ["AM", "PM"];

export function parseIsoDate(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? "").trim());
  if (!match) {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
  }
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

export function formatIsoDate(year, month, day) {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function daysInMonth(year, month) {
  return new Date(year, month, 0).getDate();
}

export function addDays(iso, days) {
  const { year, month, day } = parseIsoDate(iso);
  const d = new Date(year, month - 1, day + days, 12);
  return formatIsoDate(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

export function addMonthsClamped(iso, months) {
  const { year, month, day } = parseIsoDate(iso);
  const total = year * 12 + (month - 1) + months;
  const ty = Math.floor(total / 12);
  const tm = (total % 12) + 1;
  const td = Math.min(day, daysInMonth(ty, tm));
  return formatIsoDate(ty, tm, td);
}

export function formatDisplayDate(iso) {
  const { year, month, day } = parseIsoDate(iso);
  return new Date(year, month - 1, day, 12).toLocaleDateString("en-SG", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** Compact date label for the picker trigger (omits current year to avoid truncation). */
export function formatShortDate(iso, todayIso) {
  const { year, month, day } = parseIsoDate(iso);
  const baseYear = parseIsoDate(todayIso).year;
  const d = new Date(year, month - 1, day, 12);
  const core = d.toLocaleDateString("en-SG", { weekday: "short", day: "numeric", month: "short" });
  return year === baseYear ? core : `${core} '${String(year).slice(-2)}`;
}

export function parseTime(timeStr) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(timeStr ?? "").trim());
  if (!match) return { hour: 9, minute: 0, totalMin: 540 };
  const hour = Math.min(23, Math.max(0, Number(match[1])));
  const minute = Math.min(59, Math.max(0, Number(match[2])));
  return { hour, minute, totalMin: hour * 60 + minute };
}

export function formatTime24(hour, minute) {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** Convert "HH:MM" into 12-hour wheel parts: { hour12: 1..12, minute: 0|15|30|45, period: "AM"|"PM" }. */
export function to12HourParts(timeStr) {
  const { hour, minute } = parseTime(timeStr);
  const period = hour < 12 ? "AM" : "PM";
  const hour12 = hour % 12 || 12;
  const snappedMin = WHEEL_MINUTES.reduce((best, m) => (Math.abs(m - minute) < Math.abs(best - minute) ? m : best), 0);
  return { hour12, minute: snappedMin, period };
}

/** Convert 12-hour wheel parts back to 24-hour "HH:MM". */
export function from12HourParts(hour12, minute, period) {
  const h12 = Math.min(12, Math.max(1, Number(hour12) || 12));
  const h24 = (h12 % 12) + (String(period).toUpperCase() === "PM" ? 12 : 0);
  const m = Math.min(45, Math.max(0, Number(minute) || 0));
  return formatTime24(h24, m);
}

/** Human-friendly 12-hour format, e.g. "9:00 AM", "2:30 PM", "12:15 AM". */
export function formatDisplayTime(timeStr) {
  const { hour, minute } = parseTime(timeStr);
  const suffix = hour < 12 ? "AM" : "PM";
  const h12 = hour % 12 || 12;
  return `${h12}:${String(minute).padStart(2, "0")} ${suffix}`;
}

/** Concise post-selection rate description for a chosen departure time. */
export function describeTimingRate(timeStr) {
  const info = classifyDepartureTime(timeStr);
  const sym = CONFIG.currencySymbol;
  if (info.surcharge > 0) {
    return {
      band: info.band,
      surcharge: info.surcharge,
      label: info.shortLabel,
      text: `${info.label} · +${sym}${info.surcharge} added to fare`,
    };
  }
  return {
    band: "offpeak",
    surcharge: 0,
    label: "Off-peak",
    text: "Off-peak · standard rate (no surcharge)",
  };
}

export function renderDatePicker({ value, minDate, viewYear, viewMonth, todayIso, target }) {
  const minParsed = parseIsoDate(minDate);
  const todayParsed = parseIsoDate(todayIso);
  const minYM = minParsed.year * 12 + (minParsed.month - 1);
  const maxYM = todayParsed.year * 12 + (todayParsed.month - 1) + 12;
  const viewYM = viewYear * 12 + (viewMonth - 1);

  // 4 quick-jump month pills starting from minDate's month (this month, +1, +2, +3).
  const quickMonths = [];
  for (let offset = 0; offset < 4; offset++) {
    const ym = minYM + offset;
    if (ym > maxYM) break;
    const y = Math.floor(ym / 12);
    const m = (ym % 12) + 1;
    const label = y !== minParsed.year || m === 1 ? `${MONTHS_SHORT[m - 1]} '${String(y).slice(-2)}` : MONTHS_SHORT[m - 1];
    const ymKey = `${y}-${String(m).padStart(2, "0")}`;
    quickMonths.push(
      `<button type="button" class="picker-month-chip" data-cal-month="${ymKey}" aria-pressed="${y === viewYear && m === viewMonth}">${label}</button>`
    );
  }

  const shortcuts = [
    { label: "Tomorrow", iso: addDays(todayIso, 1) },
    { label: "+1 wk", iso: addDays(todayIso, 7) },
    { label: "+1 mo", iso: addMonthsClamped(todayIso, 1) },
    { label: "+2 mo", iso: addMonthsClamped(todayIso, 2) },
  ]
    .filter((s) => s.iso >= minDate)
    .map(
      (s) =>
        `<button type="button" class="picker-shortcut" data-pick-date="${s.iso}" aria-pressed="${s.iso === value}">${s.label}</button>`
    )
    .join("");

  const firstDow = (new Date(viewYear, viewMonth - 1, 1, 12).getDay() + 6) % 7;
  const totalDays = daysInMonth(viewYear, viewMonth);
  const cells = [];
  for (let i = 0; i < firstDow; i++) cells.push('<span class="cal-pad" aria-hidden="true"></span>');
  for (let d = 1; d <= totalDays; d++) {
    const iso = formatIsoDate(viewYear, viewMonth, d);
    const disabled = iso < minDate;
    const cls = [
      "cal-day",
      iso === todayIso ? "is-today" : "",
      iso === value ? "is-selected" : "",
    ]
      .filter(Boolean)
      .join(" ");
    cells.push(
      `<button type="button" class="${cls}" data-pick-date="${iso}" ${disabled ? "disabled" : ""} aria-pressed="${iso === value}">${d}</button>`
    );
  }

  return `
    <div class="picker-panel" data-picker-target="${target}" role="dialog" aria-label="Choose date">
      ${target === "pickup-date" ? '<p class="fare-note">Book by the day before pickup (Singapore time).</p>' : ""}
      <div class="picker-months">${quickMonths.join("")}</div>
      ${shortcuts ? `<div class="picker-shortcuts">${shortcuts}</div>` : ""}
      <div class="picker-month-bar">
        <button type="button" class="cal-nav" data-cal-nav="-1" aria-label="Previous month" ${viewYM <= minYM ? "disabled" : ""}>‹</button>
        <strong>${MONTHS_LONG[viewMonth - 1]} ${viewYear}</strong>
        <button type="button" class="cal-nav" data-cal-nav="1" aria-label="Next month" ${viewYM >= maxYM ? "disabled" : ""}>›</button>
      </div>
      <div class="cal-weekdays" aria-hidden="true">${WEEKDAYS.map((w) => `<span>${w}</span>`).join("")}</div>
      <div class="cal-grid">${cells.join("")}</div>
    </div>
  `;
}

/**
 * Scrollable 3-column clock drum (Hour : 15-min : AM/PM).
 * Keeps timing selection uncluttered; resulting rate surcharge is displayed below after scrolling.
 */
export function renderTimePicker({ value, target, label = "Pickup time" }) {
  const { hour12, minute, period } = to12HourParts(value);
  const rate = describeTimingRate(value);

  const hourItems = WHEEL_HOURS.map(
    (h, idx) =>
      `<button type="button" class="wheel-item ${h === hour12 ? "is-selected" : ""}" data-wheel-idx="${idx}" data-wheel-val="${h}" tabindex="-1">${h}</button>`
  ).join("");

  const minItems = WHEEL_MINUTES.map((m, idx) => {
    const text = String(m).padStart(2, "0");
    return `<button type="button" class="wheel-item ${m === minute ? "is-selected" : ""}" data-wheel-idx="${idx}" data-wheel-val="${m}" tabindex="-1">${text}</button>`;
  }).join("");

  const periodItems = WHEEL_PERIODS.map(
    (p, idx) =>
      `<button type="button" class="wheel-item ${p === period ? "is-selected" : ""}" data-wheel-idx="${idx}" data-wheel-val="${p}" tabindex="-1">${p}</button>`
  ).join("");

  return `
    <div class="picker-panel clock-picker" data-picker-target="${target}" role="dialog" aria-label="Scroll to choose ${label.toLowerCase()}">
      <div class="clock-head">
        <span class="clock-title">${label}</span>
        <button type="button" class="clock-done-btn" data-close-picker="1">Done</button>
      </div>

      <div class="clock-wheel">
        <div class="wheel-highlight" aria-hidden="true"></div>
        <div class="wheel-columns">
          <div class="wheel-col" data-wheel-col="hour" tabindex="0" role="listbox" aria-label="Hour">
            ${hourItems}
          </div>
          <span class="wheel-colon" aria-hidden="true">:</span>
          <div class="wheel-col" data-wheel-col="minute" tabindex="0" role="listbox" aria-label="Minute (15-minute intervals)">
            ${minItems}
          </div>
          <div class="wheel-col wheel-col--period" data-wheel-col="period" tabindex="0" role="listbox" aria-label="AM or PM">
            ${periodItems}
          </div>
        </div>
      </div>

      <div class="clock-rate-foot clock-rate-foot--${rate.band}" data-clock-rate aria-live="polite">
        ${rate.text}
      </div>
    </div>
  `;
}
