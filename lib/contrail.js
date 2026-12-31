'use strict';
// Will a jet leave a trail in this air, and will it hang about?
//
// 1. Does one form at all? The Schmidt-Appleman criterion, using the
//    approximation in Schumann (1996).
// 2. Does it linger? Only if the air is at or near saturation over ice.
//
// Humidity is expected in the ECMWF convention: measured against liquid water
// at 0C and above, against ice at -23C and below, and a blend in between.

const LEVELS = [700, 600, 500, 400, 300, 250, 200, 150]; // hPa

const EI_H2O = 1.25;   // kg of water made per kg of jet fuel burned
const CP = 1004;       // J/kg/K, specific heat of air
const EPS = 0.622;     // ratio of molar masses, water / air
const Q_FUEL = 43.2e6; // J/kg, energy in jet fuel
const ETA = 0.35;      // typical efficiency of a modern jet engine

// Forecasts tend to run dry up there, so 98% counts as saturated.
const LINGER_RHI = 98;
const MAYBE_RHI = 85;

const eWater = (c) => 611.21 * Math.exp((17.502 * (c - 0.01)) / (c + 240.96));
const eIce = (c) => 611.21 * Math.exp((22.587 * (c - 0.01)) / (c + 273.85));

function eMixed(c) {
  if (c <= -23) return eIce(c);
  if (c >= 0) return eWater(c);
  const f = ((c + 23) / 23) ** 2;
  return f * eWater(c) + (1 - f) * eIce(c);
}

// Aircraft report pressure altitude, so the standard atmosphere converts it
// back to pressure exactly. No need to know the real height.
function feetToHpa(ft) {
  const m = ft * 0.3048;
  if (m <= 11000) return 1013.25 * (1 - 2.25577e-5 * m) ** 5.25588;
  return 226.32 * Math.exp(-(m - 11000) / 6341.62);
}

// Warmest air (in C) in which a jet can leave a trail.
function thresholdTemp(hpa, rhWaterFraction) {
  const G = (EI_H2O * CP * hpa * 100) / (EPS * Q_FUEL * (1 - ETA));
  const l = Math.log(G - 0.053);
  const tMax = -46.46 + 9.43 * l + 0.72 * l * l;
  const u = Math.min(Math.max(rhWaterFraction, 0), 1);
  // Solve T = tMax - (e(tMax) - u*e(T)) / G by bisection.
  let lo = tMax - 40;
  let hi = tMax;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (mid - tMax + (eWater(tMax) - u * eWater(mid)) / G > 0) hi = mid;
    else lo = mid;
  }
  return (lo + hi) / 2;
}

function assess(hpa, tempC, rh) {
  if (![hpa, tempC, rh].every(Number.isFinite)) return null;
  const e = (rh / 100) * eMixed(tempC);
  const rhIce = (100 * e) / eIce(tempC);
  const threshold = thresholdTemp(hpa, e / eWater(tempC));
  let code = 'none';
  if (tempC < threshold) {
    code = rhIce >= LINGER_RHI ? 'linger' : rhIce >= MAYBE_RHI ? 'maybe' : 'short';
  }
  return { code, tempC: Math.round(tempC), rhIce: Math.round(rhIce), threshold: Math.round(threshold) };
}

// profile: { 300: { t, rh }, 250: { t, rh }, ... }
function assessAt(profile, hpa) {
  const have = LEVELS.filter((l) => profile[l] && Number.isFinite(profile[l].t) && Number.isFinite(profile[l].rh));
  if (!have.length) return null;
  const below = have.filter((l) => l >= hpa).pop() ?? have[0];
  const above = have.find((l) => l <= hpa) ?? have[have.length - 1];
  const a = profile[below];
  const b = profile[above];
  const f = below === above ? 0 : Math.log(below / hpa) / Math.log(below / above);
  return assess(hpa, a.t + f * (b.t - a.t), a.rh + f * (b.rh - a.rh));
}

const RANK = { none: 0, short: 1, maybe: 2, linger: 3 };

// The headline: the most trail-friendly answer across normal cruising heights.
function assessCruise(profile) {
  let best = null;
  for (const ft of [30000, 32000, 34000, 36000, 38000, 40000]) {
    const r = assessAt(profile, feetToHpa(ft));
    if (r && (!best || RANK[r.code] > RANK[best.code])) best = { ...r, ft };
  }
  return best;
}

module.exports = { LEVELS, feetToHpa, thresholdTemp, assess, assessAt, assessCruise, eIce, eWater };
