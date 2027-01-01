'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Stats } = require('../lib/stats');

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ips-'));
const plane = (callsign, ...codes) => ({ callsign, route: { status: 'known', stops: codes.map((code) => ({ code })) } });

test('counts survive a restart', () => {
  const dir = temp();
  const a = new Stats(dir);
  a.page(); a.page(); a.sky(); a.save();
  const b = new Stats(dir);
  assert.equal(b.today().pages, 2);
  assert.equal(b.today().skies, 1);
});

test('an Alicante flight counts once a day, either direction', () => {
  const s = new Stats(temp());
  s.alicante([plane('RYR1', 'LBA', 'ALC'), plane('RYR2', 'ALC', 'EDI'), plane('BAW1', 'LHR', 'JFK'), { callsign: 'X', route: { status: 'unlisted' } }]);
  s.alicante([plane('RYR1', 'LBA', 'ALC')]);
  s.alicante(null);
  assert.deepEqual(s.today().alicante, ['RYR1', 'RYR2']);
});

test('nothing but dates, counts and callsigns is stored', () => {
  const dir = temp();
  const s = new Stats(dir);
  s.page(); s.sky(); s.alicante([{ ...plane('RYR1', 'ALC', 'LBA'), lat: 53.8, lon: -1.7 }]); s.save();
  const day = Object.values(JSON.parse(fs.readFileSync(path.join(dir, 'stats.json'), 'utf8')).days)[0];
  assert.deepEqual(day, { pages: 1, skies: 1, alicante: ['RYR1'] });
});

test('a damaged file is set aside, not overwritten', () => {
  const dir = temp();
  fs.writeFileSync(path.join(dir, 'stats.json'), '{oops');
  const s = new Stats(dir);
  s.page(); s.save();
  assert.equal(fs.readFileSync(path.join(dir, 'stats.json.unreadable'), 'utf8'), '{oops');
});
