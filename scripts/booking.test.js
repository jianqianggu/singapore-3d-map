import { test } from "node:test";
import assert from "node:assert/strict";
import { singaporeNow, scheduleError, passengerError, stopsReady } from "../src/validation.js";
import { fetchRoute, findCheapestPickup } from "../src/routing.js";
import { estimateFare } from "../src/pricing.js";
import { resolveContact } from "../src/config.js";
import { fetchJSON } from "../src/request.js";
import {
  describeTimingRate,
  formatDisplayTime,
  formatShortDate,
  from12HourParts,
  renderTimePicker,
  to12HourParts,
} from "../src/datetimePicker.js";

test("Singapore calendar rolls over at 16:00 UTC and returns must be later", () => {
  const now = singaporeNow(Date.parse("2026-12-31T16:01:00Z"));
  assert.equal(now, "2027-01-01T00:01");
  const trip = { mode: "twoway", date: "2027-01-01", time: "09:00", returnDate: "2027-01-01", returnTime: "09:00" };
  assert.ok(scheduleError(trip, now));
  assert.ok(scheduleError({ ...trip, returnTime: "08:00" }, now));
  assert.equal(scheduleError({ ...trip, returnDate: "2027-01-02", returnTime: "02:00" }, now), "");
  assert.ok(scheduleError({ ...trip, mode: "oneway", time: "00:00" }, now));
});

test("require whole passenger counts within the selected vehicle's capacity", () => {
  for (const n of [0, -1, "", 1.2, 14, NaN]) assert.ok(passengerError(n, 13));
  assert.equal(passengerError(13, 13), "");
  assert.equal(passengerError(14, 23), "");
});

const points = [[103.85, 1.29], [103.99, 1.355]];
test("all stops must be resolved except an empty hourly drop-off", () => {
  const a = {role: "pickup", lngLat: points[0]};
  const b = {role: "dropoff", label:"", lngLat: null};
  assert.ok(stopsReady([a,b], "disposal"));
  assert.ok(!stopsReady([a,{...b, label:"Changi"}], "disposal"));
  assert.ok(!stopsReady([a,b], "oneway"));
  assert.ok(!stopsReady([a,{role:"stop"}, {...b,lngLat:points[1]}], "multistop"));
});

test("each fare adds the correct time bands, stops, and hourly minimum", () => {
  const base = {vehicleId:"minibus13",distanceKm:10,pickupTime:"09:00",returnTime:"23:15"};
  for (const [mode,total] of [["oneway",85],["twoway",180],["multistop",115],["disposal",210]]) {
    const fare = estimateFare({...base,mode,hours:1,stopCount:mode === "multistop" ? 2 : 0});
    assert.equal(fare.total,total);
    assert.equal(fare.items.reduce((sum,item)=>sum+item.amount,0),total);
  }
});

test("malformed and unavailable routes produce an explicitly marked estimate", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({routes:[{geometry:{},distance:-2}]}));
  const route = await fetchRoute(points);
  assert.ok(route.fallback && route.distanceKm > 0);
  assert.deepEqual(route.geometry.coordinates,points);
  assert.equal(await findCheapestPickup(...points),null);
});

test("network deadlines trigger fallback while obsolete lookups stay cancelled", async t => {
  t.mock.method(globalThis, "fetch", async (_, {signal}) => new Promise((_,reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
  }));
  const controller = new AbortController();
  const job = fetchRoute(points,controller.signal);
  controller.abort();
  await assert.rejects(job, {name:"AbortError"});
  await assert.rejects(fetchJSON("test",undefined,5), /timed out/);
});

test("a URL cannot redirect a booking to a different operator", () => {
  const original = resolveContact();
  globalThis.location = {search:"?wa=12345678&email=example@example.org"};
  try { assert.deepEqual(resolveContact(), original); }
  finally { delete globalThis.location; }
});

test("scrollable clock wheel converts 12-hour parts cleanly and describes timing surcharges", () => {
  assert.equal(formatDisplayTime("00:00"), "12:00 AM");
  assert.equal(formatDisplayTime("09:00"), "9:00 AM");
  assert.equal(formatDisplayTime("12:30"), "12:30 PM");
  assert.equal(formatDisplayTime("23:15"), "11:15 PM");

  assert.deepEqual(to12HourParts("00:15"), { hour12: 12, minute: 15, period: "AM" });
  assert.deepEqual(to12HourParts("09:00"), { hour12: 9, minute: 0, period: "AM" });
  assert.deepEqual(to12HourParts("12:45"), { hour12: 12, minute: 45, period: "PM" });
  assert.deepEqual(to12HourParts("14:30"), { hour12: 2, minute: 30, period: "PM" });

  assert.equal(from12HourParts(12, 0, "AM"), "00:00");
  assert.equal(from12HourParts(9, 15, "AM"), "09:15");
  assert.equal(from12HourParts(12, 30, "PM"), "12:30");
  assert.equal(from12HourParts(11, 45, "PM"), "23:45");

  assert.equal(describeTimingRate("09:00").surcharge, 15);
  assert.equal(describeTimingRate("14:30").surcharge, 0);
  assert.equal(describeTimingRate("23:15").surcharge, 25);

  assert.ok(!formatShortDate("2026-12-21", "2026-12-20").includes("2026"));
  assert.ok(formatShortDate("2027-02-15", "2026-12-20").includes("'27"));

  const wheelHtml = renderTimePicker({ value: "09:00", target: "pickup-time" });
  assert.ok(wheelHtml.includes('data-wheel-col="hour"'));
  assert.ok(wheelHtml.includes('data-wheel-col="minute"'));
  assert.ok(wheelHtml.includes('data-wheel-col="period"'));
  assert.ok(wheelHtml.includes("+S$15 added to fare"));
});
