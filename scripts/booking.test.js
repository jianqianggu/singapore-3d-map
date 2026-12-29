import { test } from "node:test";
import assert from "node:assert/strict";
import { singaporeNow, scheduleError, passengerError, stopsReady } from "../src/validation.js";
import { fetchRoute, fetchQuoteRoute } from "../src/routing.js";
import { estimateFare } from "../src/pricing.js";
import { resolveContact } from "../src/config.js";
import { fetchJSON } from "../src/request.js";
import { inSingapore } from "../src/border.js";
import { searchPlaces, reverseGeocode } from "../src/geocode.js";
import {
  describeTimingRate,
  formatDisplayTime,
  formatShortDate,
  from12HourParts,
  renderTimePicker,
  to12HourParts,
} from "../src/datetimePicker.js";

test("all pickup modes close at Singapore midnight, even for a late departure", () => {
  const before = singaporeNow(Date.parse("2026-12-31T15:59:59Z"));
  const midnight = singaporeNow(Date.parse("2026-12-31T16:00:00Z"));
  assert.equal(midnight, "2027-01-01T00:00");
  for (const mode of ["oneway", "twoway", "multistop", "disposal"]) {
    const trip = { mode, date: "2027-01-01", time: "00:00", returnDate: "2027-01-02", returnTime: "01:00" };
    assert.equal(scheduleError(trip, before), "");
    assert.match(scheduleError(trip, midnight), /tomorrow/);
    assert.match(scheduleError({ ...trip, time: "23:45" }, midnight), /tomorrow/);
    assert.equal(scheduleError({ ...trip, date: "2027-01-02" }, midnight), "");
  }
});

test("return can be later on the pickup day or on another day", () => {
  const now = "2026-12-31T23:59";
  const trip = { mode: "twoway", date: "2027-01-01", time: "09:00", returnDate: "2027-01-01", returnTime: "09:00" };
  assert.ok(scheduleError(trip, now));
  assert.ok(scheduleError({ ...trip, returnTime: "08:00" }, now));
  assert.equal(scheduleError({ ...trip, returnDate: "2027-01-02", returnTime: "02:00" }, now), "");
  assert.equal(scheduleError({ ...trip, returnTime: "09:15" }, now), "");
});

test("require whole passenger counts within the selected vehicle's capacity", () => {
  for (const n of [0, -1, "", 1.2, 14, NaN]) assert.ok(passengerError(n, 13));
  assert.equal(passengerError(13, 13), "");
  assert.equal(passengerError(14, 23), "");
});

const points = [[103.85, 1.29], [103.99, 1.355]];
test("public map lookups omit credentials and only send the required search or route data", async t => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push(new Request(url, options));
    return Response.json({ features: [], routes: [] });
  });
  await searchPlaces("Sample Hall");
  await reverseGeocode(points[0]);
  await fetchRoute(points);
  assert.deepEqual(requests.map(r => new URL(r.url).origin), [
    "https://photon.komoot.io", "https://nominatim.openstreetmap.org", "https://router.project-osrm.org",
  ]);
  assert.deepEqual(requests.map(r => [...new URL(r.url).searchParams.keys()].sort()), [
    ["bbox", "lat", "limit", "lon", "q"], ["format", "lat", "lon", "zoom"], ["geometries", "overview"],
  ]);
  for (const req of requests) {
    assert.equal(req.credentials, "omit");
    assert.equal(req.referrerPolicy, "strict-origin");
    assert.equal(req.method, "GET");
    assert.equal(req.body, null);
  }
});

test("all stops must be resolved except an empty hourly drop-off", () => {
  const a = {role: "pickup", lngLat: points[0]};
  const b = {role: "dropoff", label:"", lngLat: null};
  assert.ok(stopsReady([a,b], "disposal"));
  assert.ok(!stopsReady([a,{...b, label:"Changi"}], "disposal"));
  assert.ok(!stopsReady([a,b], "oneway"));
  assert.ok(!stopsReady([a,{role:"stop"}, {...b,lngLat:points[1]}], "multistop"));
});

test("time bands apply per departure and extra stops remain itemised", () => {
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
  assert.deepEqual(await fetchQuoteRoute(points, "oneway"), route);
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

test("transfer fares scale with distance and hourly hire retains its minimum", () => {
  const rates = [["minibus13",55,1.5,65],["midibus23",75,2,85],["coach45",110,2.8,115]];
  for (const [vehicleId,base,perKm,perHour] of rates) {
    for (const distanceKm of [1, 3.3, 10, 30, 31, 80]) {
      const trip = { vehicleId, distanceKm };
      const amount = base + Math.round(distanceKm * perKm);
      assert.equal(estimateFare({ ...trip, mode:"oneway" }).total, amount);
      assert.equal(estimateFare({ ...trip, mode:"twoway" }).total, 2 * amount);
      assert.equal(estimateFare({ ...trip, mode:"multistop" }).total, amount);
      assert.equal(estimateFare({ ...trip, mode:"disposal", hours:1 }).total, 3 * perHour);
      assert.equal(estimateFare({ ...trip, mode:"disposal", hours:4 }).total, 4 * perHour);
    }
  }
});

test("decimal half-dollar fares round up on every transfer leg", () => {
  const vehicleId = "midibus23";
  for (const [distanceKm, perKm, base, expected] of [
    [12.5, 2.28, 75, 104],
    [10, 2.85, 75, 104],
    [4.1, 5, 0, 21],
    [50, 0.29, 0, 15],
  ]) {
    const fleet = [{ id: vehicleId, base, perKm }];
    const trip = { vehicleId, distanceKm, pickupTime: "14:00" };
    assert.equal(estimateFare({ ...trip, mode: "oneway" }, fleet).total, expected);
    assert.equal(estimateFare({ ...trip, mode: "multistop" }, fleet).total, expected);
    assert.equal(estimateFare({ ...trip, mode: "twoway" }, fleet).total, 2 * expected);
  }
});

test("nearby discounts preserve route precision on either side of a half-dollar fare", () => {
  const vehicleId = "midibus23";
  const fleet = [{ id: vehicleId, base: 75, perKm: 2.28 }];
  for (const mode of ["oneway", "twoway", "multistop"]) {
    const legs = mode === "twoway" ? 2 : 1;
    const fare = (distanceKm, billableDistanceKm) =>
      estimateFare({ mode, vehicleId, distanceKm, billableDistanceKm }, fleet);
    assert.equal(fare(12.4999).total, 103 * legs);
    assert.equal(fare(12.5).total, 104 * legs);
    assert.equal(fare(12.5001).total, 104 * legs);
    const discounted = fare(13, 12.5);
    assert.equal(discounted.distanceDiscount, legs);
    assert.equal(discounted.total, 104 * legs);
    assert.equal(fare(12.5, 12.4999).distanceDiscount, legs);
  }
});

test("a shorter nearby fare leaves every stop, the map and travel time intact", async t => {
  const stops = [points[0], [103.86, 1.30], points[1]];
  const reference = [103.8504, 1.29];
  const requests = [];
  t.mock.method(globalThis, "fetch", async url => {
    if (url.includes("/table/")) {
      return Response.json({ distances: [[4000], [3300]], sources: [{ location: stops[0] }, { location: reference }] });
    }
    const coordinates = new URL(url).pathname.split("/").at(-1).split(";").map(p => p.split(",").map(Number));
    requests.push(coordinates);
    const original = requests.length === 1;
    return Response.json({ routes: [{
      geometry: { type: "LineString", coordinates },
      distance: original ? 14000 : 13300, duration: original ? 2100 : 1800,
    }] });
  });
  const route = await fetchQuoteRoute(stops, "multistop");
  assert.deepEqual(requests, [stops, [reference, ...stops.slice(1)]]);
  assert.deepEqual(route.geometry.coordinates, stops);
  assert.equal(route.durationMin, 35);
  assert.equal(route.distanceKm, 14);
  assert.equal(route.billableDistanceKm, 13.3);
  for (const vehicleId of ["minibus13", "midibus23", "coach45"]) {
    for (const mode of ["oneway", "twoway", "multistop", "disposal"]) {
      const trip = { mode, vehicleId, pickupTime: "08:00", returnTime: "23:00", stopCount: mode === "multistop" ? 1 : 0 };
      const fare = estimateFare({ ...trip, ...route });
      const regular = estimateFare({ ...trip, distanceKm: 14 });
      assert.equal(fare.total, estimateFare({ ...trip, distanceKm: 13.3 }).total);
      assert.equal(fare.items.reduce((sum, item) => sum + item.amount, 0), fare.total);
      assert.equal(fare.distanceDiscount, regular.total - fare.total);
      assert.equal(fare.distanceDiscount === 0, mode === "disposal");
    }
  }
});

test("longer, unavailable or out-of-area comparisons cannot change the original fare", async t => {
  const geometry = { type: "LineString", coordinates: points };
  const original = { geometry, distance: 4000, duration: 600 };
  const reference = [103.8504, 1.29];
  let candidate;
  let count = 0;
  t.mock.method(globalThis, "fetch", async url => {
    count++;
    if (url.includes("/table/")) {
      return Response.json({ distances: [[4000], [3200]], sources: [{ location: points[0] }, { location: reference }] });
    }
    return Response.json({ routes: [count === 1 ? original : candidate] });
  });
  for (candidate of [null, { ...original, distance: 4200 }, {
    ...original, distance: 3000, geometry: { ...geometry, coordinates: [reference, [103.7644, 1.4625]] },
  }]) {
    count = 0;
    const route = await fetchQuoteRoute(points, "oneway");
    assert.equal(count, 3);
    assert.equal(route.billableDistanceKm, undefined);
    assert.equal(estimateFare({ ...route, mode: "oneway" }).total, 61);
  }
  count = 0;
  await fetchQuoteRoute(points, "disposal");
  assert.equal(count, 1);
});

test("operator rate trials leave public prices alone", () => {
  const trip = { mode: "oneway", vehicleId: "midibus23", distanceKm: 10, pickupTime: "14:00" };
  const regular = estimateFare(trip);
  assert.equal(regular.total, 95);
  const preview = [{ ...regular.vehicle, base: 80, perKm: 2.5 }];
  assert.equal(estimateFare(trip, preview).total, 105);
  assert.equal(estimateFare({ ...trip, pickupTime: "08:00" }, preview).total, 120);
  assert.equal(estimateFare({ ...trip, pickupTime: "23:00" }, preview).total, 130);
  assert.equal(estimateFare(trip).total, 95);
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

test("Singapore border strictly allows Singapore locations and rejects Malaysia and Indonesia", async t => {
  const inside = [
    [103.8591, 1.2834], // Marina Bay
    [103.9915, 1.3644], // Changi Airport
    [103.7690, 1.4463], // Woodlands Checkpoint (SG)
    [103.7785, 1.4525], // Woodlands Waterfront
    [103.6363, 1.3484], // Tuas Checkpoint (SG)
    [103.8415, 1.2465], // Sentosa Cove
    [103.6980, 1.2660], // Jurong Island
    [103.9125, 1.4215], // Punggol Point
    [103.9630, 1.4125], // Pulau Ubin
  ];
  const outside = [
    [103.7644, 1.4625], // JB Sentral (Malaysia)
    [103.7689, 1.4545], // Causeway north side (Malaysia)
    [103.6299, 1.4272], // Iskandar Puteri (Malaysia)
    [103.6195, 1.3595], // Second Link MY side
    [103.9040, 1.4700], // Pasir Gudang (Malaysia)
    [104.1050, 1.3650], // Pengerang (Malaysia)
    [104.0530, 1.1300], // Batam Centre (Indonesia)
    [103.8890, 1.1530], // Pulau Belakang Padang (Indonesia)
  ];
  for (const pt of inside) assert.ok(inSingapore(pt), `expected inside SG: ${pt}`);
  for (const pt of outside) assert.ok(!inSingapore(pt), `expected outside SG: ${pt}`);

  // stopsReady rejects foreign stops
  assert.ok(!stopsReady([{ role: "pickup", lngLat: [103.85, 1.29] }, { role: "dropoff", lngLat: [103.7644, 1.4625] }], "oneway"));

  // fetchRoute rejects foreign endpoints and cross-border routes
  assert.equal(await fetchRoute([[103.85, 1.29], [103.7644, 1.4625]]), null);
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      routes: [{
        distance: 5000,
        duration: 400,
        geometry: { type: "LineString", coordinates: [[103.7690, 1.4463], [103.7644, 1.4625], [103.7785, 1.4525]] },
      }],
    })
  );
  assert.equal(await fetchRoute([[103.7690, 1.4463], [103.7785, 1.4525]]), null);

  // searchPlaces filters out Malaysian Photon hits even inside the search bbox
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      features: [
        { geometry: { coordinates: [103.7636, 1.4619] }, properties: { name: "JB City Square", countrycode: "MY" } },
        { geometry: { coordinates: [103.8566, 1.3114] }, properties: { name: "City Square Mall", countrycode: "SG", postcode: "208539" } },
      ],
    })
  );
  const hits = await searchPlaces("City Square");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, "City Square Mall");
});
