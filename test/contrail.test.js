'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('../lib/contrail');
const { tidyRoute, distanceBearing } = require('../lib/sky');

test('flight levels convert to the right pressure', () => {
  assert.ok(Math.abs(C.feetToHpa(0) - 1013.25) < 0.1);
  assert.ok(Math.abs(C.feetToHpa(18000) - 506) < 2);
  assert.ok(Math.abs(C.feetToHpa(34000) - 250) < 2);
  assert.ok(Math.abs(C.feetToHpa(38662) - 200) < 2);
});

test('trail threshold sits where the published charts put it', () => {
  const wet = C.thresholdTemp(250, 1);
  const dry = C.thresholdTemp(250, 0);
  assert.ok(wet > -44 && wet < -39, `wet ${wet}`);
  assert.ok(dry > -54 && dry < -48, `dry ${dry}`);
  assert.ok(C.thresholdTemp(200, 0.5) < C.thresholdTemp(300, 0.5));
});

test('the four outcomes', () => {
  assert.equal(C.assess(250, -55, 100).code, 'linger');
  assert.equal(C.assess(250, -55, 90).code, 'maybe');
  assert.equal(C.assess(250, -55, 30).code, 'short');
  assert.equal(C.assess(250, -35, 100).code, 'none');
  assert.equal(C.assess(250, NaN, 50), null);
});

test('levels are interpolated, clamped, and gaps survived', () => {
  const p = { 300: { t: -45, rh: 50 }, 200: { t: -60, rh: 50 } };
  const mid = C.assessAt(p, 250);
  assert.ok(mid.tempC < -45 && mid.tempC > -60);
  assert.equal(C.assessAt(p, 900).tempC, -45);
  assert.equal(C.assessAt(p, 100).tempC, -60);
  assert.equal(C.assessAt({}, 250), null);
});

test('routes that do not fit are not claimed as known', () => {
  const ALC = { iata: 'ALC', location: 'Alicante', lat: 38.2822, lon: -0.558156 };
  const EDI = { iata: 'EDI', location: 'Edinburgh', lat: 55.95, lon: -3.3725 };
  const LHR = { iata: 'LHR', location: 'London', lat: 51.4706, lon: -0.461941 };
  const PHX = { iata: 'PHX', location: 'Phoenix', lat: 33.4343, lon: -112.012 };
  const IST = { iata: 'IST', location: 'Istanbul', lat: 41.263889, lon: 28.705556 };
  const MAN = { iata: 'MAN', location: 'Manchester', lat: 53.353699, lon: -2.27495 };
  const LIS = { iata: 'LIS', location: 'Lisbon', lat: 38.77, lon: -9.13 };
  const baildon = { lat: 53.85, lon: -1.76 };
  const status = (...stops) => tidyRoute({ _airports: stops }, baildon).status;
  assert.equal(status(ALC, EDI), 'known');
  assert.equal(status(LHR, PHX), 'known');
  assert.equal(status(IST, MAN), 'known');
  assert.equal(status(LIS, ALC), 'mismatch');
  assert.equal(status(ALC, LIS, ALC, EDI), 'known');
  assert.equal(status(), 'unlisted');
  assert.equal(tidyRoute(null, baildon).status, 'unlisted');
});

test('distance and bearing agree with the tracker', () => {
  // adsb.lol gave 22.984 nm at 289.6 degrees for this one.
  const r = distanceBearing(53.85, -1.76, 53.977295, -2.374224);
  assert.ok(Math.abs(r.nm - 22.984) < 0.1);
  assert.ok(Math.abs(r.bearing - 289.6) < 0.5);
});
