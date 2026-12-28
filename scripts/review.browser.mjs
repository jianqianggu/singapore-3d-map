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
    routeLayer: { setRoute: noop, setMarkers: noop, setPickupZone: noop, fitRoute: noop, resetView: noop },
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
      if (url.pathname.startsWith("/table/")) return route.fulfill({ json: {} });
      if (url.pathname.startsWith("/route/")) {
        const coordinates = [[103.8571, 1.2936], [103.8637, 1.2816]];
        return route.fulfill({ json: { routes: [
          { distance: 4000, duration: 600, geometry: { type: "LineString", coordinates } },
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
  await page.click("#to-step-2");
  await page.fill("#notes-input", "Sample group A");
  await page.click("#to-step-3");
  assert.equal(await page.innerText(".confirm-price"), "S$61");
  assert.equal(await page.locator(".handoff-btn").count(), 0);
  assert.deepEqual(await page.evaluate(() => window.copies), []);

  await page.evaluate(() => { window.permission = "deny"; });
  await page.click("#copy-summary");
  assert.match(await page.inputValue("#manual-summary"), /Sample group A/);
  await page.evaluate(() => { window.permission = "allow"; });
  await page.click("#copy-summary");
  await page.waitForSelector("#manual-summary", { state: "detached" });
  assert.match(await page.evaluate(() => window.copies[0]), /Estimated fare: S\$61/);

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
  assert.deepEqual(unexpected, []);
  assert.equal(context.pages().length, 1);
  console.log("Review, clipboard, reset and Singapore midnight checks passed.");
} finally {
  await browser.close();
}
