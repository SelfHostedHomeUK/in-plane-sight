'use strict';
const $ = (id) => document.getElementById(id);
const SVG = 'http://www.w3.org/2000/svg';

const TRAIL = {
  linger: 'Long trail, likely to linger',
  maybe: 'Trail that might linger',
  short: 'Short trail that soon fades',
  none: 'No trail expected',
};
const KEY = { linger: 'Lingering', maybe: 'Might linger', short: 'Short', none: 'None' };
const OUTLOOK = {
  linger: 'Expect long trails that hang about',
  maybe: 'Some trails might hang about',
  short: 'Short trails that soon fade',
  none: 'Few trails, if any',
};
const WHY = {
  linger: 'cold and damp enough for the ice to last',
  maybe: 'cold, and close to damp enough for the ice to last',
  short: 'cold enough to make a trail, but too dry to keep it',
  none: 'not cold enough to make a trail',
};
const DIRS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const compass = (deg) => DIRS[Math.round(deg / 45) % 8];

let place = null;
let timer = null;
let refreshes = 0;
let request = 0;
const seen = new Map(); // plane id + callsign -> was the route known?

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}
function svg(tag, attrs, text) {
  const n = document.createElementNS(SVG, tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  if (text !== undefined) n.textContent = text;
  return n;
}
async function post(url, body) {
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    throw new Error('Couldn’t reach the server. Check your connection.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again shortly.');
  return data;
}
const say = (text) => { $('status').textContent = text; };
function busy(on) { for (const b of $('find').querySelectorAll('button')) b.disabled = on; }

function heightInSky(deg) {
  if (deg >= 70) return 'Almost straight up';
  if (deg >= 45) return 'High in the ';
  if (deg >= 20) return 'Partway up in the ';
  return 'Low in the ';
}
function whereToLook(p) {
  const h = heightInSky(p.elevation);
  return deg70(p) ? h : h + compass(p.bearing);
}
const deg70 = (p) => p.elevation >= 70;

function drawDome(planes) {
  const d = $('dome');
  d.replaceChildren(
    svg('circle', { r: 96, class: 'd-sky' }),
    svg('circle', { r: 64, class: 'd-ring' }),
    svg('circle', { r: 32, class: 'd-ring' }),
  );
  for (const [t, x, y] of [['N', 0, -103], ['E', 103, 0], ['S', 0, 103], ['W', -103, 0]]) d.append(svg('text', { x, y, class: 'd-dir' }, t));
  const spots = planes.map((p, i) => {
    const r = (96 * (90 - Math.max(p.elevation, 2))) / 90;
    const a = (p.bearing * Math.PI) / 180;
    return { p, i, x: r * Math.sin(a), y: -r * Math.cos(a) };
  });
  const len = { linger: 46, maybe: 30, short: 14 };
  for (const { p, x, y } of spots) {
    if (!p.trail || !len[p.trail.code] || p.track === null) continue;
    const a = (p.track * Math.PI) / 180;
    // Trails stop at the horizon.
    let l = len[p.trail.code];
    while (l > 0 && Math.hypot(x - l * Math.sin(a), y + l * Math.cos(a)) > 94) l -= 2;
    if (l > 5) d.append(svg('line', { x1: x, y1: y, x2: x - l * Math.sin(a), y2: y + l * Math.cos(a), class: `d-trail ${p.trail.code}` }));
  }
  for (const { p, i, x, y } of spots) {
    d.append(svg('path', { d: 'M0-6 1.2-2 6 1.4V2.8L1.2 1.6.8 4.6 2.4 6V7L0 6.3-2.4 7V6L-.8 4.6-1.2 1.6-6 2.8V1.4L-1.2-2Z', transform: `translate(${x} ${y}) rotate(${p.track || 0})`, class: 'd-plane' }));
    const side = x > 78 ? -1 : 1;
    d.append(svg('circle', { cx: x + 10 * side, cy: y - 6, r: 5, class: 'd-tag' }), svg('text', { x: x + 10 * side, y: y - 5.7, class: 'd-num' }, i + 1));
  }
}

function drawWeather(w) {
  const show = Boolean(w);
  for (const id of ['why', 'hours-h', 'hours', 'key']) $(id).hidden = !show;
  $('cloud').hidden = true;
  if (!show) {
    $('outlook').textContent = 'The forecast isn’t available right now';
    return;
  }
  const c = w.cruise;
  $('outlook').textContent = OUTLOOK[c.code];
  $('why').textContent = `At ${c.ft.toLocaleString('en-GB')} feet it’s about ${String(c.tempC).replace('-', '−')}°C. That’s ${WHY[c.code]}.`;
  if (w.cloud >= 60) {
    $('cloud').hidden = false;
    $('cloud').textContent = 'There’s a lot of lower cloud about, so you may not see any of it.';
  }
  $('hours').replaceChildren(...w.hours.map((h) => {
    const li = el('li');
    const i = el('i', h.code);
    i.setAttribute('aria-hidden', 'true');
    const hour = String(new Date(h.time * 1000).getHours()).padStart(2, '0');
    li.append(i, el('span', '', hour), el('span', 'sr', `:00, ${KEY[h.code]}`));
    return li;
  }));
}

function planeRow(p, i) {
  const li = el('li');
  li.append(el('span', 'num', i + 1));
  const main = el('div');
  if (p.route.status === 'known') {
    main.append(el('p', 'route', p.route.stops.map((s) => s.place).join(' to ')));
  } else {
    main.append(el('p', 'route unknown', p.route.status === 'unavailable' ? 'Route lookup not answering' : p.military ? 'Military, route not listed' : p.helicopter ? 'Helicopter, route not listed' : 'Route not listed'));
  }
  main.append(el('p', 'who', [p.airline, p.callsign || p.reg || 'No callsign', p.type].filter(Boolean).join(', ')));
  if (p.route.status === 'known' && p.route.stops.some((s) => s.code === 'ALC')) main.append(el('span', 'holiday', 'An actual Alicante flight'));
  const detail = el('div', 'detail');
  detail.append(el('p', 'trail', p.trail ? TRAIL[p.trail.code] : 'No trail forecast available'));
  detail.append(el('p', 'see', `${whereToLook(p)}, ${p.altFt.toLocaleString('en-GB')} feet up, ${p.miles < 1 ? 'under a mile' : p.miles === 1 ? '1 mile' : `${p.miles} miles`} away`));
  li.append(main, detail);
  return li;
}

function draw(data) {
  $('demo').hidden = !data.demo;
  drawWeather(data.weather);
  // The plane at the top wears whatever trail the forecast gives it.
  if (data.weather) $('hero').dataset.trail = data.weather.cruise.code;
  else delete $('hero').dataset.trail;
  const planes = data.planes || [];
  drawDome(planes);
  $('where').textContent = `Within ${data.radiusMiles} miles of ${place.name}`;
  $('planes').replaceChildren(...planes.map(planeRow));
  $('none').hidden = planes.length > 0;
  $('none').textContent = data.planes
    ? 'No planes that we can see. There may be some that no receiver is picking up.'
    : 'The plane tracker isn’t answering. It’s run by volunteers, so give it a minute and try again.';

  for (const p of planes) {
    if (p.route.status === 'unavailable') continue;
    const key = `${p.id}|${p.callsign}`;
    seen.set(key, seen.get(key) || p.route.status === 'known');
  }
  const total = seen.size;
  const known = [...seen.values()].filter(Boolean).length;
  const parts = [];
  if (data.routesDown) parts.push('The route list isn’t fully answering, so some destinations are missing for now.');
  if (total) parts.push(`Checked since you opened this page: ${total}. Route listed: ${known}. Not listed: ${total - known}.`);
  $('tally').textContent = parts.join(' ');
  $('results').hidden = false;
}

async function check(first) {
  clearTimeout(timer);
  const mine = ++request;
  if (first) { say('Looking up…'); busy(true); refreshes = 0; seen.clear(); }
  try {
    const data = await post('/api/sky', { lat: place.lat, lon: place.lon, first });
    if (mine !== request) return;
    draw(data);
    say(`Checked at ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}.`);
  } catch (err) {
    if (mine !== request) return;
    if (first) $('results').hidden = true;
    say(err.message);
  } finally {
    if (mine === request) {
      busy(false);
      // Refresh every 30 seconds for ten minutes, then stop being a nuisance.
      if (refreshes++ < 20) timer = setTimeout(tick, 30000);
      else say('Updates have paused. Tap “Check my sky” to carry on.');
    }
  }
}
function tick() {
  if (document.hidden) timer = setTimeout(tick, 5000);
  else check(false);
}

const round2 = (n) => Math.round(n * 100) / 100;
const TYPE_INSTEAD = 'Type a town or postcode instead.';

$('locate').addEventListener('click', () => {
  if (!window.isSecureContext || !navigator.geolocation) return say(`Your browser only shares location over HTTPS. ${TYPE_INSTEAD}`);
  say('Finding you…');
  busy(true);
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      place = { name: 'you', lat: round2(pos.coords.latitude), lon: round2(pos.coords.longitude) };
      check(true);
    },
    (err) => {
      busy(false);
      say(err.code === 1 ? `Location is switched off for this site. ${TYPE_INSTEAD}` : `Couldn’t get your location. ${TYPE_INSTEAD}`);
    },
    { maximumAge: 300000, timeout: 10000 },
  );
});

$('find').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('q').value.trim();
  if (q.length < 2) return say('Type a town or postcode.');
  say('Looking up…');
  busy(true);
  try {
    place = await post('/api/place', { q });
    check(true);
  } catch (err) {
    busy(false);
    say(err.message);
  }
});

$('key').replaceChildren(...Object.entries(KEY).map(([code, text]) => {
  const li = el('li');
  const i = el('i', code);
  i.setAttribute('aria-hidden', 'true');
  li.append(i, text);
  return li;
}));

fetch('/api/config').then((r) => r.json()).then((c) => {
  $('tally-note').hidden = !c.tally;
  if (c.demo) place = { name: 'Baildon', lat: 53.85, lon: -1.76 };
  else if (c.home) place = c.home;
  if (place) check(true);
}).catch(() => {});
