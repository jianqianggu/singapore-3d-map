// Optional Playwright check. Serve the booking modules from disk and stub every
// network request, the map renderer and the clipboard. No public endpoints.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const origin = "https://charter.invalid";
const root = new URL("../", import.meta.url);
const html = await readFile(new URL("index.html", root), "utf8");
const panel = html.slice(html.indexOf("<body>"), html.indexOf("</aside>") + 8);
const bootstrap = `
  import { initBooking } from "./src/booking.js";
  const noop = () => {};
  initBooking({
    map: { on: noop, getCanvas: () => document.querySelector("#map") },
    routeLayer: {
      setRoute: route => { window.drawnRoute = route; },
      setMarkers: stops => { window.pins = stops.map(stop => stop.lngLat); },
      fitRoute: noop, resetView: noop, beginPick: noop,
    },
    sheetEl: document.querySelector("#booking-sheet"),
    pickBannerEl: document.querySelector("#pick-banner"),
  });
`;

const browser = await chromium.launch({ channel: "chrome" });
try {
  const context = await browser.newContext({ timezoneId: "America/New_York", serviceWorkers: "block" });
  const page = await context.newPage();
  const unexpected = [];
  page.on("pageerror", error => unexpected.push(error.message));
  page.setDefaultTimeout(5000);
  await context.route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.origin === origin) {
      if (url.pathname === "/") {
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><meta charset="utf-8">${panel}<script type="module">${bootstrap}</script></body>`,
        });
      }
      if (url.pathname === "/bus.svg" || /^\/src\/[\w-]+\.js$/.test(url.pathname)) {
        return route.fulfill({ path: new URL(url.pathname.slice(1), root).pathname });
      }
    }
    if (request.method() === "GET" && url.origin === "https://router.project-osrm.org") {
      const coordinates = url.pathname.split("/").at(-1).split(";").map(pair => pair.split(",").map(Number));
      if (url.pathname.startsWith("/table/")) return route.fulfill({ json: {
        distances: [[4000], [3300]], sources: [{ location: coordinates[0] }, { location: coordinates[1] }],
      } });
      if (url.pathname.startsWith("/route/")) {
        const original = coordinates[0][0] === 103.8571 && coordinates[0][1] === 1.2936;
        return route.fulfill({ json: { routes: [
          { distance: original ? 4000 : 3300, duration: original ? 600 : 420, geometry: { type: "LineString", coordinates } },
        ] } });
      }
    }
    unexpected.push(request.method() + " " + url.origin + url.pathname);
    return route.abort();
  });
  await page.addInitScript(() => {
    window.copies = [];
    Object.defineProperty(navigator, "clipboard", { value: {
      async writeText(text) {
        if (window.permission === "deny") throw new Error("Permission denied");
        if (window.permission === "wait") await new Promise(resolve => { window.resume = resolve; });
        window.copies.push(text);
      },
    } });
  });

  await page.clock.setFixedTime(new Date("2026-12-31T15:59:00Z"));
  await page.goto(origin + "/?example=outing");
  await page.waitForSelector("#to-step-2:enabled");
  const requested = [[103.8571, 1.2936], [103.8637, 1.2816]];
  assert.deepEqual(await page.evaluate(() => window.drawnRoute.coordinates), requested);
  assert.deepEqual(await page.evaluate(() => window.pins), requested);
  assert.equal(await page.innerText(".live-estimate-price"), "S$60");
  assert.doesNotMatch(await page.innerText("#sheet-body"), /alternative|keep exact pin|walk/i);
  for (const next of ['.step-pill[data-step="2"]', "#to-step-2"]) {
    await page.click('[data-action="pick"][data-index="0"]');
    assert.ok(await page.isVisible("#pick-banner"));
    await page.click(next);
    assert.ok(await page.isHidden("#pick-banner"));
    assert.notEqual(await page.evaluate(() => document.querySelector("#map").style.cursor), "crosshair");
    if (next !== "#to-step-2") await page.click("#back-step-1");
  }
  assert.equal(await page.innerText(".fare-total strong"), "S$60");
  assert.match(await page.innerText(".fare-box"), /Distance discount\s*−S\$1/);
  await page.fill("#notes-input", "Sample group A");
  await page.click("#to-step-3");
  assert.equal(await page.innerText(".confirm-price"), "S$60");
  assert.equal(await page.locator(".handoff-btn").count(), 0);
  assert.deepEqual(await page.evaluate(() => window.copies), []);

  await page.evaluate(() => { window.permission = "deny"; });
  await page.click("#copy-summary");
  assert.match(await page.inputValue("#manual-summary"), /Sample group A/);
  await page.evaluate(() => { window.permission = "allow"; });
  await page.click("#copy-summary");
  await page.waitForSelector("#manual-summary", { state: "detached" });
  const summary = await page.evaluate(() => window.copies[0]);
  assert.match(summary, /Estimated fare: S\$60/);
  assert.match(summary, /Pickup \(A\): Suntec Convention Centre \(1\.29360, 103\.85710\)/);
  assert.match(summary, /Route: 4\.0 km \(~10 min driving\)/);
  assert.doesNotMatch(summary, /alternative|walk|3\.3 km/i);

  // A permission response for a previous passenger must not change the next review.
  await page.evaluate(() => { window.permission = "wait"; });
  await page.click("#copy-summary");
  await page.waitForFunction(() => !!window.resume);
  await page.click("#new-booking");
  await page.click("#sample-trip");
  await page.click("#to-step-2");
  assert.equal(await page.inputValue("#notes-input"), "");
  await page.click("#to-step-3");
  await page.evaluate(() => { window.permission = "allow"; window.resume(); });
  await page.waitForFunction(() => window.copies.length === 2);
  assert.equal(await page.innerText("#copy-summary"), "Copy request");

  // Advance wall time without firing timers, as in a suspended tab.
  await page.clock.setFixedTime(new Date("2026-12-31T16:00:00Z"));
  await page.click("#copy-summary");
  assert.equal(await page.evaluate(() => window.copies.length), 2);
  assert.match(await page.innerText("#step1-problem"), /tomorrow/);
  assert.ok(await page.isDisabled("#to-step-2"));
  await page.click('[data-open-picker="pickup-date"]');
  assert.ok(await page.isDisabled('.cal-day[data-pick-date="2027-01-01"]'));
  await page.click('.cal-day[data-pick-date="2027-01-02"]');
  assert.ok(await page.isEnabled("#to-step-2"));

  // Clearing the optional address should restore the current hourly quote.
  const dropoff = page.locator('.stop-input[data-index="1"]');
  const originalInput = await dropoff.elementHandle();
  await dropoff.fill("");
  assert.ok(await originalInput.evaluate(input => input === document.activeElement));
  assert.ok(await page.isDisabled("#to-step-2"));
  await page.click('.mode-btn[data-mode="disposal"]');
  await dropoff.fill("X");
  await page.selectOption("#disposal-hours", "3");
  assert.ok(await page.isDisabled("#to-step-2"));
  assert.ok(await page.isDisabled('.step-pill[data-step="2"]'));
  await dropoff.fill("");
  assert.ok(await page.isEnabled("#to-step-2"));
  assert.ok(await page.isEnabled('.step-pill[data-step="2"]'));
  const price = await page.innerText(".live-estimate-price");
  assert.equal(await page.innerText("#to-step-2"), `Compare fares from ${price} →`);
  await page.click("#to-step-2");
  assert.match(await page.innerText(".summary-bar"), /Hourly hire · 3 h/);
  assert.equal(await page.innerText(".fare-total strong"), price);
  assert.deepEqual(unexpected, []);
  assert.equal(context.pages().length, 1);
  console.log("Review, clipboard, reset and Singapore midnight checks passed.");
} finally {
  await browser.close();
}
