import { test } from "node:test";
import assert from "node:assert/strict";
import { singaporeNow, scheduleError, passengerError, stopsReady } from "../src/validation.js";
import { fetchRoute, findCheapestPickup } from "../src/routing.js";
import { estimateFare } from "../src/pricing.js";
import { resolveContact } from "../src/config.js";
import { fetchJSON } from "../src/request.js";
import { inSingapore } from "../src/border.js";
import { searchPlaces } from "../src/geocode.js";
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

test("time bands apply per departure and extra stops remain itemised", () => {
  const base = {vehicleId:"minibus13",distanceKm:10,pickupTime:"09:00",returnTime:"23:15"};
  for (const [mode,total] of [["oneway",80],["twoway",170],["multistop",110],["disposal",80]]) {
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

test("all transfers round up to hourly blocks and only charge distance once over the threshold", () => {
  for (const [durationMin,blocks] of [[1,1],[59,1],[60,1],[61,2],[120,2],[121,3]]) {
    for (const [distanceKm,fee] of [[2,0],[30,0],[30.1,20],[75,20]]) {
      for (const [vehicleId,rate] of [["minibus13",65],["midibus23",85],["coach45",115]]) {
        const fare = estimateFare({ mode: "oneway", vehicleId, durationMin, distanceKm });
        assert.equal(fare.blocksPerLeg,blocks);
        assert.equal(fare.distanceFee,fee);
        assert.equal(fare.total,blocks * rate + fee);
      }
    }
  }
});

test("separate return legs exclude the gap, hourly hire respects both route and booked hours", () => {
  const trip = { vehicleId:"midibus23", distanceKm:38, durationMin:65, pickupTime:"08:00", returnTime:"23:00" };
  const fare = estimateFare({ ...trip, mode:"twoway" });
  assert.equal(fare.total, 2 * (2 * 85 + 20) + 15 + 25);
  assert.equal(fare.items.reduce((sum, line) => sum + line.amount, 0),fare.total);
  assert.equal(estimateFare({ ...trip, mode:"multistop", stopCount:2 }).total,245);
  assert.equal(estimateFare({ ...trip, mode:"disposal", hours:1 }).total,205);
  assert.equal(estimateFare({ ...trip, mode:"disposal", hours:4 }).total,375);
  assert.equal(estimateFare({ mode:"disposal", hours:1 }).total,65);
});

test("operator rate trials leave public prices alone", () => {
  const trip = { mode:"oneway", vehicleId:"midibus23", durationMin:60, distanceKm:26, pickupTime:"14:00" };
  const regular = estimateFare(trip);
  const preview = [{ ...regular.vehicle, perHour: 80 }];
  assert.equal(regular.total,85);
  assert.equal(estimateFare({ ...trip, longTrip:{overKm:25,fee:12} },preview).total,92);
  assert.equal(estimateFare({ ...trip, longTrip:{overKm:10,fee:0} },preview).total,80);
  assert.equal(estimateFare({ ...trip, pickupTime:"08:00" },preview).total,95);
  assert.equal(estimateFare(trip).total,85);
});

test("schedule validation catches overlapping transfers and short hourly hire across midnight", () => {
  const now = "2026-12-30T00:00";
  const trip = { date:"2026-12-31", time:"23:45", mode:"twoway", returnDate:"2027-01-01", returnTime:"00:49", route:{ durationMin:65 } };
  assert.match(scheduleError(trip,now),/outbound/);
  assert.equal(scheduleError({ ...trip,returnTime:"00:50" },now),"");
  assert.match(scheduleError({ ...trip,mode:"disposal",hours:1 },now),/at least 2/);
  assert.equal(scheduleError({ ...trip,mode:"disposal",hours:2 },now),"");
});

test("route durations round up so a partial minute over an hour is billed consistently", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({routes:[{
    geometry:{type:"LineString",coordinates:points}, distance:26000, duration:3601
  }]}));
  const route = await fetchRoute(points);
  assert.equal(route.durationMin,61);
  assert.equal(estimateFare({mode:"oneway",...route}).blocksPerLeg,2);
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
