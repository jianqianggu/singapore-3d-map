// Custom mobile-friendly date picker (quick month jumps + calendar) and
// 15-minute departure time picker with inline surcharge indicators.

import { CONFIG } from "./config.js";
import { classifyDepartureTime } from "./pricing.js";

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

export const TIME_PERIODS = [
  { id: "morning", label: "Morning", range: "06:00–11:45", hours: [6, 7, 8, 9, 10, 11] },
  { id: "afternoon", label: "Afternoon", range: "12:00–16:45", hours: [12, 13, 14, 15, 16] },
  { id: "evening", label: "Evening", range: "17:00–22:45", hours: [17, 18, 19, 20, 21, 22] },
  { id: "night", label: "Late night", range: "23:00–05:45", hours: [23, 0, 1, 2, 3, 4, 5] },
];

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

export function slotsForPeriod(periodId) {
  const period = TIME_PERIODS.find((p) => p.id === periodId) ?? TIME_PERIODS[0];
  const slots = [];
  for (const h of period.hours) {
    const hh = String(h).padStart(2, "0");
    for (const m of ["00", "15", "30", "45"]) {
      slots.push(`${hh}:${m}`);
    }
  }
  return slots;
}

export function periodForTime(timeStr) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(timeStr ?? "").trim());
  if (!match) return "morning";
  const h = Number(match[1]);
  for (const p of TIME_PERIODS) {
    if (p.hours.includes(h)) return p.id;
  }
  return "morning";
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

export function renderTimePicker({ value, period, target }) {
  const sym = CONFIG.currencySymbol;
  const tabs = TIME_PERIODS.map(
    (p) =>
      `<button type="button" class="time-period-btn" data-time-period="${p.id}" aria-pressed="${p.id === period}">${p.label}</button>`
  ).join("");

  const slots = slotsForPeriod(period)
    .map((slot) => {
      const info = classifyDepartureTime(slot);
      const tag = info.surcharge > 0 ? `+${sym}${info.surcharge}` : "Std";
      return `
        <button type="button" class="time-slot time-slot--${info.band}" data-pick-time="${slot}" aria-pressed="${slot === value}">
          <span>${slot}</span>
          <small>${tag}</small>
        </button>
      `;
    })
    .join("");

  return `
    <div class="picker-panel" data-picker-target="${target}" role="dialog" aria-label="Choose 15-minute departure time">
      <div class="time-periods" role="tablist" aria-label="Time of day">${tabs}</div>
      <div class="time-grid">${slots}</div>
    </div>
  `;
}
