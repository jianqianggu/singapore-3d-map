// Custom mobile-friendly date picker (quick month jumps + calendar),
// intuitive AM/PM + Hour + 15-minute departure time picker, and 24-hour rate bar.

import { CONFIG } from "./config.js";
import { classifyDepartureTime } from "./pricing.js";

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const QUARTERS = ["00", "15", "30", "45"];

// Pricing segments across the 24-hour day (widths sum to 100%).
const TIMELINE_SEGMENTS = [
  { band: "midnight", startMin: 0, endMin: 420, label: "Late-night 12:00 AM–7:00 AM" },
  { band: "peak", startMin: 420, endMin: 570, label: "Morning peak 7:00 AM–9:30 AM" },
  { band: "offpeak", startMin: 570, endMin: 1020, label: "Off-peak 9:30 AM–5:00 PM" },
  { band: "peak", startMin: 1020, endMin: 1200, label: "Evening peak 5:00 PM–8:00 PM" },
  { band: "offpeak", startMin: 1200, endMin: 1380, label: "Off-peak 8:00 PM–11:00 PM" },
  { band: "midnight", startMin: 1380, endMin: 1440, label: "Late-night 11:00 PM–12:00 AM" },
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

/** Human-friendly 12-hour format, e.g. "9:00 AM", "2:30 PM", "12:15 AM". */
export function formatDisplayTime(timeStr) {
  const { hour, minute } = parseTime(timeStr);
  const suffix = hour < 12 ? "AM" : "PM";
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}:${String(minute).padStart(2, "0")} ${suffix}`;
}

export function meridiemForTime(timeStr) {
  return parseTime(timeStr).hour < 12 ? "am" : "pm";
}

/** Snap a 0..1 ratio across the 24-hour bar to the nearest 15-minute slot ("00:00".."23:45"). */
export function ratioToQuarterTime(ratio) {
  const clamped = Math.min(Math.max(Number(ratio) || 0, 0), 1);
  const slotIdx = Math.min(95, Math.max(0, Math.round(clamped * 95)));
  const totalMin = slotIdx * 15;
  return formatTime24(Math.floor(totalMin / 60), totalMin % 60);
}

/**
 * Find the nearest cheaper 15-minute departure slot within 2 hours of `timeStr`
 * so users in a peak or late-night window get a helpful 1-tap saver option.
 */
export function findCheaperNearbySlot(timeStr) {
  const current = classifyDepartureTime(timeStr);
  if (current.surcharge <= 0) return null;
  const { totalMin } = parseTime(timeStr);

  let best = null;
  for (let delta = 15; delta <= 120; delta += 15) {
    for (const dir of [1, -1]) {
      const candidateMin = (totalMin + dir * delta + 1440) % 1440;
      const slot = formatTime24(Math.floor(candidateMin / 60), candidateMin % 60);
      const info = classifyDepartureTime(slot);
      const savings = current.surcharge - info.surcharge;
      if (savings <= 0) continue;
      if (!best || (info.surcharge === 0 && best.surcharge > 0 && delta <= best.delta + 30)) {
        best = { time: slot, savings, surcharge: info.surcharge, delta };
        if (info.surcharge === 0) return best;
      }
    }
  }
  return best;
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

/**
 * Compact 24-hour visual pricing timeline showing Off-peak, Peak, and Late-night windows,
 * live pin(s) for selected departure/return time, and a 1-tap off-peak saver chip when applicable.
 */
export function renderRateTimeline({ pickupTime, returnTime, mode, activeTarget }) {
  const sym = CONFIG.currencySymbol;
  const pickupTiming = classifyDepartureTime(pickupTime);
  const returnTiming = mode === "twoway" && returnTime ? classifyDepartureTime(returnTime) : null;
  const pickupPct = ((parseTime(pickupTime).totalMin + 7.5) / 1440) * 100;
  const returnPct = returnTiming ? ((parseTime(returnTime).totalMin + 7.5) / 1440) * 100 : null;

  const segmentsHtml = TIMELINE_SEGMENTS.map((seg) => {
    const widthPct = ((seg.endMin - seg.startMin) / 1440) * 100;
    return `<span class="rate-seg rate-seg--${seg.band}" style="width:${widthPct.toFixed(4)}%" title="${seg.label}"></span>`;
  }).join("");

  const targetTime = activeTarget === "return-time" && returnTime ? returnTime : pickupTime;
  const targetField = activeTarget === "return-time" && returnTime ? "return" : "pickup";
  const tip = findCheaperNearbySlot(targetTime);

  let statusHtml;
  if (mode === "twoway" && returnTiming) {
    const pText = pickupTiming.surcharge > 0 ? `+${sym}${pickupTiming.surcharge}` : "Std";
    const rText = returnTiming.surcharge > 0 ? `+${sym}${returnTiming.surcharge}` : "Std";
    statusHtml = `<span class="rate-status-text">Depart <strong>${pText}</strong> · Return <strong>${rText}</strong></span>`;
  } else if (pickupTiming.surcharge > 0) {
    statusHtml = `<span class="rate-status-text"><i class="rate-dot rate-dot--${pickupTiming.band}"></i><strong>${pickupTiming.shortLabel}</strong> (+${sym}${pickupTiming.surcharge})</span>`;
  } else {
    statusHtml = `<span class="rate-status-text"><i class="rate-dot rate-dot--offpeak"></i><strong>Off-peak</strong> · standard rate</span>`;
  }

  const tipBtn = tip
    ? `<button type="button" class="rate-saver-chip" data-quick-time="${tip.time}" data-quick-target="${targetField}">${formatDisplayTime(tip.time)} saves ${sym}${tip.savings}</button>`
    : "";

  return `
    <div class="rate-timeline" id="timing-notice">
      <div class="rate-timeline-top">
        ${statusHtml}
        ${tipBtn}
      </div>
      <div class="rate-bar-wrap" data-rate-scrub="${targetField}" role="slider" tabindex="0" aria-label="Departure time pricing across 24 hours" aria-valuemin="0" aria-valuemax="1425" aria-valuenow="${parseTime(targetTime).totalMin}" aria-valuetext="${formatDisplayTime(targetTime)}">
        <div class="rate-bar">${segmentsHtml}</div>
        <span class="rate-pin rate-pin--${pickupTiming.band}" style="left:${pickupPct.toFixed(2)}%" title="Pickup ${formatDisplayTime(pickupTime)}"></span>
        ${
          returnPct !== null
            ? `<span class="rate-pin rate-pin--return rate-pin--${returnTiming.band}" style="left:${returnPct.toFixed(2)}%" title="Return ${formatDisplayTime(returnTime)}"></span>`
            : ""
        }
      </div>
      <div class="rate-ticks" aria-hidden="true">
        <span>12am</span><span>6am</span><span>12pm</span><span>6pm</span><span>12am</span>
      </div>
    </div>
  `;
}

/**
 * Zero-scroll 15-minute departure time picker:
 * AM/PM toggle -> 4x3 Hour grid (color-coded by pricing band) -> 4 quarter-hour (:00/:15/:30/:45) pills.
 */
export function renderTimePicker({ value, meridiem, target }) {
  const sym = CONFIG.currencySymbol;
  const { hour: selectedHour, minute: selectedMin } = parseTime(value);
  const selectedMeridiem = selectedHour < 12 ? "am" : "pm";
  const viewMeridiem = meridiem === "pm" ? "pm" : "am";
  const currentInfo = classifyDepartureTime(value);
  const baseHour = viewMeridiem === "am" ? 0 : 12;

  const badgeText = currentInfo.surcharge > 0 ? `+${sym}${currentInfo.surcharge}` : "Std";

  const hoursHtml = Array.from({ length: 12 }, (_, idx) => {
    const h24 = baseHour + idx;
    const h12 = idx === 0 ? 12 : idx;
    const label = `${h12} ${viewMeridiem.toUpperCase()}`;
    const startInfo = classifyDepartureTime(formatTime24(h24, 0));
    const endInfo = classifyDepartureTime(formatTime24(h24, 45));
    const isMixed = startInfo.band !== endInfo.band;
    const isSelected = h24 === selectedHour;
    const dotCls = isMixed ? "hour-dot--mixed" : `hour-dot--${startInfo.band}`;
    const rateHint =
      startInfo.surcharge > 0 && endInfo.surcharge === 0
        ? `Peak / Std`
        : startInfo.surcharge > 0
          ? `+${sym}${startInfo.surcharge}`
          : "Standard";

    return `
      <button type="button" class="time-hour-btn" data-pick-hour="${h24}" aria-pressed="${isSelected}" title="${label} (${rateHint})">
        <span class="hour-label">${label}</span>
        <span class="hour-dot ${dotCls}" aria-hidden="true"></span>
      </button>
    `;
  }).join("");

  const displayHour12 = selectedHour % 12 === 0 ? 12 : selectedHour % 12;
  const quartersHtml = QUARTERS.map((q) => {
    const mNum = Number(q);
    const slot = formatTime24(selectedHour, mNum);
    const info = classifyDepartureTime(slot);
    const isSelected = mNum === selectedMin;
    const tag = info.surcharge > 0 ? `+${sym}${info.surcharge}` : "Std";
    return `
      <button type="button" class="time-quarter-btn time-quarter--${info.band}" data-pick-time="${slot}" aria-pressed="${isSelected}">
        <strong>${displayHour12}:${q}</strong>
        <small>${tag}</small>
      </button>
    `;
  }).join("");

  return `
    <div class="picker-panel time-picker" data-picker-target="${target}" role="dialog" aria-label="Choose 15-minute departure time">
      <div class="time-picker-head">
        <div class="time-picker-current">
          <strong>${formatDisplayTime(value)}</strong>
          <span class="picker-band picker-band--${currentInfo.band}">${badgeText}</span>
        </div>
        <div class="time-head-controls">
          <div class="time-meridiem" role="tablist" aria-label="AM or PM">
            <button type="button" class="meridiem-btn" data-time-meridiem="am" aria-pressed="${viewMeridiem === "am"}">AM</button>
            <button type="button" class="meridiem-btn" data-time-meridiem="pm" aria-pressed="${viewMeridiem === "pm"}">PM</button>
          </div>
          <button type="button" class="time-done-btn" data-close-picker="1">Done</button>
        </div>
      </div>

      <div class="time-hour-grid" role="group" aria-label="Hour (${viewMeridiem.toUpperCase()})">${hoursHtml}</div>

      <div class="time-quarter-divider" aria-hidden="true"><span>15-min intervals</span></div>
      <div class="time-quarter-grid" role="group" aria-label="15-minute intervals for ${displayHour12} ${selectedMeridiem.toUpperCase()}">${quartersHtml}</div>

      <div class="time-legend" aria-label="Pricing bands">
        <span><i class="rate-dot rate-dot--offpeak"></i>Std (${sym}0)</span>
        <span><i class="rate-dot rate-dot--peak"></i>Peak (+${sym}${CONFIG.timing.peakSurcharge})</span>
        <span><i class="rate-dot rate-dot--midnight"></i>Late (+${sym}${CONFIG.timing.midnightSurcharge})</span>
      </div>
    </div>
  `;
}
