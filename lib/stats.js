'use strict';
// An optional daily tally: pages opened, skies checked, Alicante flights.
// It counts events, not people. Nothing about a visitor is written down.
const fs = require('node:fs');
const path = require('node:path');

class Stats {
  constructor(dir, timeZone = 'UTC') {
    this.file = path.join(dir, 'stats.json');
    this.timeZone = timeZone;
    this.days = {};
    this.timer = null;
    try {
      this.days = JSON.parse(fs.readFileSync(this.file, 'utf8')).days || {};
    } catch (err) {
      if (err.code !== 'ENOENT') {
        console.error(`stats: couldn't read ${this.file}: ${err.message}`);
        // Keep an unreadable file rather than writing over it.
        try { fs.renameSync(this.file, `${this.file}.unreadable`); } catch { /* nothing to keep */ }
      }
    }
  }

  today() {
    const date = new Date().toLocaleDateString('en-CA', { timeZone: this.timeZone });
    this.days[date] ||= { pages: 0, skies: 0, alicante: [] };
    return this.days[date];
  }

  page() { this.today().pages++; this.saveSoon(); }
  sky() { this.today().skies++; this.saveSoon(); }

  // Each flight counts once a day, however many people see it.
  alicante(planes) {
    for (const p of planes || []) {
      if (p.route.status !== 'known' || !p.route.stops.some((s) => s.code === 'ALC')) continue;
      const list = this.today().alicante;
      if (!list.includes(p.callsign)) { list.push(p.callsign); this.saveSoon(); }
    }
  }

  saveSoon() {
    this.timer ||= setTimeout(() => this.save(), 5000).unref();
  }

  save() {
    clearTimeout(this.timer);
    this.timer = null;
    try {
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify({ days: this.days }));
      fs.renameSync(`${this.file}.tmp`, this.file);
    } catch (err) {
      console.error(`stats: couldn't save: ${err.message}`);
    }
  }

  html() {
    const rows = Object.entries(this.days).sort(([a], [b]) => (a < b ? 1 : -1));
    const sum = (f) => rows.reduce((n, [, d]) => n + f(d), 0);
    const n = (v) => v.toLocaleString('en-GB');
    const day = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    const total = (v, label) => `<div><dd>${n(v)}</dd><dt>${label}</dt></div>`;
    return `<!DOCTYPE html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>In Plane Sight: the tally</title>
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/style.css">
</head>
<body>
<main class="wrap stats">
<p class="name">In Plane Sight</p>
<h1>The tally</h1>
<dl class="totals">${total(sum((d) => d.skies), 'skies checked')}${total(sum((d) => d.pages), 'pages opened')}${total(sum((d) => d.alicante.length), 'Alicante flights')}</dl>
${rows.length ? `<table>
<thead><tr><th scope="col">Day</th><th scope="col">Skies</th><th scope="col">Pages</th><th scope="col">Alicante</th></tr></thead>
<tbody>${rows.slice(0, 90).map(([d, v]) => `<tr><th scope="row">${day(d)}</th><td>${n(v.skies)}</td><td>${n(v.pages)}</td><td>${n(v.alicante.length)}</td></tr>`).join('')}</tbody>
</table>` : '<p>Nothing counted yet.</p>'}
<p class="small">These are visits, not people. An Alicante flight counts once a day, however many people see it. This page only opens on your own network.</p>
</main>
</body>
</html>`;
  }
}

module.exports = { Stats };
