'use strict';
const fs = require('node:fs');
const path = require('node:path');
const C = require('./contrail');

const airlines = require('../data/airlines.json');
const types = require('../data/types.json');

const DEMO = process.env.DEMO === '1';
const RADIUS_NM = Math.min(Math.max(Number(process.env.RADIUS_NM) || 25, 5), 100);
const RECEIVER_URL = process.env.RECEIVER_URL || '';
const USER_AGENT = process.env.USER_AGENT || 'in-plane-sight/1.0 (self-hosted)';
const MAX_PLANES = 100;

class UpstreamError extends Error {}

// ---------- small helpers ----------

class Cache {
  constructor(max = 500) { this.max = max; this.map = new Map(); }
  get(key, maxAgeMs) {
    const hit = this.map.get(key);
    return hit && Date.now() - hit.at < maxAgeMs ? hit.value : undefined;
  }
  set(key, value) {
    this.map.delete(key);
    this.map.set(key, { at: Date.now(), value });
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    return value;
  }
}

// Requests for the same thing at the same moment share one upstream call.
const inFlight = new Map();
function once(key, fn) {
  if (!inFlight.has(key)) inFlight.set(key, fn().finally(() => inFlight.delete(key)));
  return inFlight.get(key);
}

// A ceiling on calls to each free service, however busy the page gets.
const budgets = new Map();
function spend(name, perMinute) {
  const now = Date.now();
  const recent = (budgets.get(name) || []).filter((t) => now - t < 60000);
  if (recent.length >= perMinute) throw new UpstreamError(`${name} budget used up`);
  recent.push(now);
  budgets.set(name, recent);
}

async function getJson(url, options = {}) {
  let res;
  try {
    res = await fetch(url, {
      ...options,
      headers: { 'user-agent': USER_AGENT, accept: 'application/json', ...options.headers },
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    throw new UpstreamError(`${new URL(url).host}: ${err.name}`);
  }
  if (!res.ok) throw new UpstreamError(`${new URL(url).host}: HTTP ${res.status}`);
  try { return await res.json(); } catch { throw new UpstreamError(`${new URL(url).host}: bad JSON`); }
}

const demo = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'demo', name), 'utf8'));

const rad = (d) => (d * Math.PI) / 180;
function distanceBearing(lat1, lon1, lat2, lon2) {
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  const nm = 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(h)));
  const y = Math.sin(dLon) * Math.cos(rad(lat2));
  const x = Math.cos(rad(lat1)) * Math.sin(rad(lat2)) - Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(dLon);
  return { nm, bearing: ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360 };
}

// ---------- planes ----------

const planeCache = new Cache();
async function getAircraft(lat, lon) {
  if (DEMO) return demo('planes.json').ac;
  const key = RECEIVER_URL ? 'receiver' : `${lat},${lon}`;
  const hit = planeCache.get(key, 15000);
  if (hit) return hit;
  return once(`planes:${key}`, async () => {
    if (RECEIVER_URL) return planeCache.set(key, (await getJson(RECEIVER_URL)).aircraft || []);
    spend('adsb.lol', 60);
    const body = await getJson(`https://api.adsb.lol/v2/point/${lat}/${lon}/${RADIUS_NM}`);
    return planeCache.set(key, body.ac || []);
  });
}

// ---------- routes ----------

// One small file per callsign, or a 404 if nobody has listed it.
const ROUTE_FILES = 'https://vrs-standing-data.adsb.lol/routes';
const routeCache = new Cache(5000);
const looksLikeAirline = (cs) => /^[A-Z]{3}\d[A-Z0-9]*$/.test(cs);

async function getRoute(callsign) {
  if (DEMO) return demo('routes.json').find((r) => r.callsign === callsign) || null;
  const hit = routeCache.get(callsign, 12 * 3600000);
  if (hit) return hit.route;
  return once(`route:${callsign}`, async () => {
    spend('route files', 300);
    let route = null;
    try {
      route = await getJson(`${ROUTE_FILES}/${callsign.slice(0, 2)}/${callsign}.json`);
    } catch (err) {
      if (!/HTTP 404$/.test(err.message)) throw err;
    }
    routeCache.set(callsign, { route });
    return route;
  });
}

async function getRoutes(planes) {
  const wanted = [...new Set(planes.map((p) => p.callsign).filter(looksLikeAirline))];
  const found = {};
  const failed = new Set();
  // A few at a time, to be polite.
  const worker = async () => {
    for (let cs = wanted.pop(); cs; cs = wanted.pop()) {
      try { found[cs] = await getRoute(cs); } catch (err) {
        if (!failed.size) console.error('upstream:', err.message);
        failed.add(cs);
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return { found, failed };
}

// Does going via this plane's position make sense for a trip from a to b?
// Allows a 15% detour, or 80 nautical miles on short hops.
function onTheWay(p, a, b) {
  if (![a.lat, a.lon, b.lat, b.lon].every(Number.isFinite)) return true;
  const direct = distanceBearing(a.lat, a.lon, b.lat, b.lon).nm;
  const via = distanceBearing(a.lat, a.lon, p.lat, p.lon).nm + distanceBearing(p.lat, p.lon, b.lat, b.lon).nm;
  return via - direct <= Math.max(80, direct * 0.15);
}

function tidyRoute(r, plane) {
  const stops = r && Array.isArray(r._airports) ? r._airports : [];
  if (stops.length < 2) return { status: 'unlisted' };
  // The listed route goes nowhere near where the plane actually is.
  if (!stops.slice(1).some((b, i) => onTheWay(plane, stops[i], b))) return { status: 'mismatch' };
  return { status: 'known', stops: stops.map((a) => ({ code: a.iata || a.icao, place: a.location || a.name, country: a.countryiso2 })) };
}

// ---------- weather ----------

const weatherCache = new Cache();
async function getWeather(lat, lon) {
  if (DEMO) return demo('weather.json');
  const la = lat.toFixed(1);
  const lo = lon.toFixed(1);
  const key = `${la},${lo}`;
  const hit = weatherCache.get(key, 60 * 60000);
  if (hit) return hit;
  return once(`weather:${key}`, async () => {
    try {
      spend('open-meteo', 30);
      const vars = C.LEVELS.flatMap((l) => [`temperature_${l}hPa`, `relative_humidity_${l}hPa`]);
      vars.push('cloud_cover_low', 'cloud_cover_mid');
      // ECMWF is named on purpose: its humidity is measured against ice in
      // cold air, which is what the trail sum needs.
      const q = `latitude=${la}&longitude=${lo}&hourly=${vars.join(',')}&models=ecmwf_ifs025&forecast_days=2&timeformat=unixtime`;
      return weatherCache.set(key, await getJson(`https://api.open-meteo.com/v1/forecast?${q}`));
    } catch (err) {
      const stale = weatherCache.get(key, 6 * 3600000);
      if (stale) return stale;
      throw err;
    }
  });
}

function profileAt(hourly, i) {
  const p = {};
  for (const l of C.LEVELS) {
    p[l] = { t: hourly[`temperature_${l}hPa`]?.[i] ?? NaN, rh: hourly[`relative_humidity_${l}hPa`]?.[i] ?? NaN };
  }
  return p;
}

function readWeather(w) {
  const h = w && w.hourly;
  if (!h || !Array.isArray(h.time)) return null;
  const now = DEMO ? h.time[0] : Date.now() / 1000;
  let i = 0;
  while (i < h.time.length - 1 && Math.abs(h.time[i + 1] - now) < Math.abs(h.time[i] - now)) i++;
  const profile = profileAt(h, i);
  const cruise = C.assessCruise(profile);
  if (!cruise) return null;
  const hours = [];
  for (let k = i; k < Math.min(i + 12, h.time.length); k++) {
    const r = C.assessCruise(profileAt(h, k));
    if (r) hours.push({ time: h.time[k], code: r.code });
  }
  const cloud = Math.max(h.cloud_cover_low?.[i] ?? 0, h.cloud_cover_mid?.[i] ?? 0);
  return { profile, cruise, hours, cloud };
}

// ---------- the answer ----------

async function look(lat, lon) {
  const [acResult, wxResult] = await Promise.allSettled([getAircraft(lat, lon), getWeather(lat, lon)]);
  for (const r of [acResult, wxResult]) if (r.status === 'rejected') console.error('upstream:', r.reason.message);

  let wx = null;
  if (wxResult.status === 'fulfilled') wx = readWeather(wxResult.value);

  let planes = null;
  let routesDown = false;
  if (acResult.status === 'fulfilled') {
    planes = acResult.value
      .filter((a) => Number.isFinite(a.lat) && Number.isFinite(a.lon) && Number.isFinite(a.alt_baro) && a.alt_baro > 0 && (a.seen_pos ?? 0) < 60)
      .map((a) => {
        const { nm, bearing } = distanceBearing(lat, lon, a.lat, a.lon);
        const type = types[a.t];
        const callsign = (a.flight || '').trim().toUpperCase();
        return {
          id: a.hex,
          callsign,
          reg: a.r || '',
          type: type ? type[0] : a.t || '',
          helicopter: type ? type[1] === 'H' : a.category === 'A7',
          military: Boolean((a.dbFlags || 0) & 1),
          airline: looksLikeAirline(callsign) ? airlines[callsign.slice(0, 3)] || '' : '',
          altFt: a.alt_baro,
          track: Number.isFinite(a.track) ? Math.round(a.track) : null,
          lat: a.lat,
          lon: a.lon,
          miles: Math.round(nm * 1.15078),
          nm,
          bearing: Math.round(bearing),
          elevation: Math.round((Math.atan2(a.alt_baro / 6076.12, nm) * 180) / Math.PI),
          trail: wx ? C.assessAt(wx.profile, C.feetToHpa(a.alt_baro)) : null,
        };
      })
      .filter((p) => p.nm <= RADIUS_NM)
      .sort((x, y) => y.elevation - x.elevation)
      .slice(0, MAX_PLANES);

    const { found, failed } = await getRoutes(planes);
    routesDown = failed.size > 0;
    planes = planes.map((p) => {
      const route = failed.has(p.callsign) ? { status: 'unavailable' } : tidyRoute(found[p.callsign], p);
      const { lat: _a, lon: _b, nm: _c, ...rest } = p;
      return { ...rest, route };
    });
  }

  return {
    demo: DEMO,
    radiusMiles: Math.round(RADIUS_NM * 1.15078),
    planes,
    routesDown,
    weather: wx && { cruise: wx.cruise, hours: wx.hours, cloud: wx.cloud },
  };
}

// ---------- finding a place by name or postcode ----------

const placeCache = new Cache();
async function findPlace(q) {
  const key = q.toLowerCase();
  const hit = placeCache.get(key, 24 * 3600000);
  if (hit) return hit;
  const pc = q.toUpperCase().replace(/\s+/g, '');
  // Only the first half of a UK postcode is ever used or sent on.
  const m = pc.match(/^([A-Z]{1,2}\d[A-Z\d]?)(\d[A-Z]{2})?$/);
  let place = null;
  if (m) {
    spend('postcodes.io', 60);
    try {
      const { result: r } = await getJson(`https://api.postcodes.io/outcodes/${m[1]}`);
      if (r) place = { name: m[1], lat: r.latitude, lon: r.longitude };
    } catch (err) {
      if (!/HTTP 404/.test(err.message)) throw err;
    }
  }
  if (!place) {
    spend('open-meteo geocoding', 60);
    const body = await getJson(`https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&name=${encodeURIComponent(q)}`);
    const r = body.results && body.results[0];
    if (r) place = { name: [r.name, r.admin1, r.country].filter(Boolean).join(', '), lat: r.latitude, lon: r.longitude };
  }
  return place && placeCache.set(key, place);
}

module.exports = { look, findPlace, tidyRoute, distanceBearing, readWeather, UpstreamError, DEMO };
