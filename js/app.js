{
'use strict';

/* ================= constants & helpers ================= */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const M_PER_MI = 1609.344, FT_PER_M = 3.28084;
const DIFFS = ['Easy', 'Moderate', 'Hard', 'Strenuous'];
const COLORS = { Easy: '#2b8a3e', Moderate: '#1864ab', Hard: '#212529', Strenuous: '#c92a2a' };
const ROUTE = '#c2255c';
const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
];
const NOMINATIM = 'https://nominatim.openstreetmap.org';
const ELEV = 'https://api.open-meteo.com/v1/elevation';
const LAYERS = {
  topo: { name: 'Topo', url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', sub: 'abc', max: 17, attr: 'Map © <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA), data © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors', plain: 'Map © OpenTopoMap (CC-BY-SA), data © OpenStreetMap contributors' },
  streets: { name: 'Streets', url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', sub: '', max: 19, attr: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors', plain: '© OpenStreetMap contributors' },
  satellite: { name: 'Satellite', url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', sub: '', max: 18, attr: 'Imagery © Esri, Maxar, Earthstar Geographics', plain: 'Imagery © Esri, Maxar, Earthstar Geographics; trail data © OpenStreetMap contributors' }
};
const STATE_RE = /\bstate\s+(park|forest|recreation|natural|nature|game|wildlife|preserve|beach|historic|trail|reserve|seashore|management|land|conservation|scenic)|\bstate\s+park\b|\bstate\s+forest\b|department of natural resources|\bdnr\b|\bdcnr\b|parks and wildlife|state parks|department of conservation|fish and game|wildlife resources|state of /i;

const hav = (a, b) => {
  const r = Math.PI / 180, dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
  return 12742017.6 * Math.asin(Math.min(1, Math.sqrt(h)));
};
const lineLen = l => { let d = 0; for (let i = 1; i < l.length; i++) d += hav(l[i - 1], l[i]); return d; };
const mi = m => m / M_PER_MI;
const fmtMi = m => { const v = mi(m); return (v < 10 ? v.toFixed(1) : Math.round(v)) + ' mi'; };
const fmtHrs = h => h < 1 ? Math.max(10, Math.round(h * 60 / 10) * 10) + ' min' : (Math.round(h * 2) / 2) + ' hr';
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'trail';
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } }
};

/* ================= app state ================= */
const S = {
  state: null, origin: null, originLabel: '', radiusM: 25 * M_PER_MI,
  trails: [], byId: new Map(), tab: 'day', shown: 30, filtered: [],
  map: null, trailLayer: null, originLayer: null,
  dMap: null, sel: null, trip: 'day', layer: store.get('hf:layer', 'topo')
};
const F = () => ({
  diffs: new Set([...document.querySelectorAll('.diffs input:checked')].map(i => i.value)),
  minLen: +$('#minLen').value, maxLen: +$('#maxLen').value,
  maxDist: +$('#maxDist').value, stateOnly: $('#stateOnly').checked,
  q: $('#q').value.trim().toLowerCase(), sort: $('#sort').value
});

/* ================= setup ================= */
const stateSel = $('#state');
stateSel.innerHTML = '<option value="">Choose a state</option>' + STATES.map(s => `<option value="${s.code}">${esc(s.name)}</option>`).join('');
$('#siteList').innerHTML = STATES.map(s => `<li><a href="${esc(s.site)}" target="_blank" rel="noopener">${esc(s.name)}</a></li>`).join('');

const last = store.get('hf:last', null);
if (last) { stateSel.value = last.state || ''; $('#city').value = last.city || ''; $('#radius').value = last.radius || 25; }
const syncRadius = () => { $('#radiusOut').textContent = $('#radius').value + ' mi'; };
syncRadius();
stateSel.addEventListener('change', () => {
  const st = STATES.find(s => s.code === stateSel.value);
  $('#city').placeholder = st ? `e.g. ${st.capital}` : 'City or town';
});
stateSel.dispatchEvent(new Event('change'));
$('#radius').addEventListener('input', syncRadius);

function setStatus(msg, kind) {
  const el = $('#status');
  el.className = 'status' + (kind === 'err' ? ' err' : '');
  el.innerHTML = msg ? esc(msg) + (kind === 'busy' ? '<span class="bar-p"><i></i></span>' : '') : '';
}

/* ================= network ================= */
async function getJSON(url, opts = {}, onBytes) {
  const res = await fetch(url, opts);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (!onBytes || !res.body) return res.json();
  const reader = res.body.getReader(); const chunks = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); n += value.length; onBytes(n);
  }
  const all = new Uint8Array(n); let o = 0;
  for (const c of chunks) { all.set(c, o); o += c.length; }
  return JSON.parse(new TextDecoder().decode(all));
}

async function geocode(city, st) {
  const q = new URLSearchParams({ format: 'jsonv2', countrycodes: 'us', limit: '5', addressdetails: '1', q: `${city}, ${st.name}` });
  const r = await getJSON(`${NOMINATIM}/search?${q}`, { headers: { 'Accept-Language': 'en' } });
  if (!r.length) throw new Error(`Couldn't find "${city}" in ${st.name}.`);
  const best = r.find(x => (x.address?.state || '') === st.name) || r[0];
  const a = best.address || {};
  const label = [a.city || a.town || a.village || a.hamlet || a.county || best.name, st.name].filter(Boolean).join(', ');
  return { lat: +best.lat, lon: +best.lon, label };
}

async function reverse(lat, lon) {
  const q = new URLSearchParams({ format: 'jsonv2', lat, lon, zoom: '10', addressdetails: '1' });
  const r = await getJSON(`${NOMINATIM}/reverse?${q}`, { headers: { 'Accept-Language': 'en' } });
  const a = r.address || {};
  return { state: a.state, city: a.city || a.town || a.village || a.county || '' };
}

function bboxAround(lat, lon, r) {
  const dLat = r / 111320, dLon = r / (111320 * Math.cos(lat * Math.PI / 180));
  return [lat - dLat, lon - dLon, lat + dLat, lon + dLon].map(v => v.toFixed(5)).join(',');
}

function overpassQuery(lat, lon, r) {
  const a = `(around:${Math.round(r)},${lat.toFixed(5)},${lon.toFixed(5)})`;
  const nopriv = '["access"!~"^(private|no)$"]';
  return `[out:json][timeout:150][maxsize:536870912];
(
  relation["route"~"^(hiking|foot)$"]${a};
  way["highway"="path"]["name"]${nopriv}${a};
  way["highway"~"^(footway|track|bridleway)$"]["name"~"[Tt]rail"]${nopriv}${a};
)->.t;
.t out geom(${bboxAround(lat, lon, r * 1.15)});
(
  way["boundary"~"^(protected_area|national_park)$"]["name"]${a};
  relation["boundary"~"^(protected_area|national_park)$"]["name"]${a};
  way["leisure"~"^(nature_reserve|park)$"]["name"]${a};
  relation["leisure"~"^(nature_reserve|park)$"]["name"]${a};
)->.p;
.p out tags bb;
(
  nwr["tourism"~"^(camp_site|camp_pitch|wilderness_hut|alpine_hut)$"]${a};
  nwr["amenity"="shelter"]["shelter_type"~"^(lean_to|basic_hut)$"]${a};
)->.c;
.c out center tags;`;
}

async function fetchTrails(lat, lon, r) {
  const body = new URLSearchParams({ data: overpassQuery(lat, lon, r) });
  let lastErr;
  for (const ep of OVERPASS) {
    try {
      return await getJSON(ep, { method: 'POST', body }, n => setStatus(`Downloading trails… ${(n / 1048576).toFixed(1)} MB`, 'busy'));
    } catch (e) { lastErr = e; setStatus('Trail server busy, trying another…', 'busy'); }
  }
  throw new Error('The trail servers are busy right now (' + (lastErr?.message || 'network error') + '). Try again in a minute or use a smaller radius.');
}

/* ================= geometry processing ================= */
function geomToSegs(geom) {
  const segs = []; let cur = [];
  for (const p of geom || []) {
    if (p && p.lat != null) cur.push([p.lat, p.lon]);
    else { if (cur.length > 1) segs.push(cur); cur = []; }
  }
  if (cur.length > 1) segs.push(cur);
  return segs;
}

function chain(segs) {
  const lines = segs.map(s => s.slice());
  const TOL = 25;
  for (let i = 0; i < lines.length; i++) {
    let again = true;
    while (again) {
      again = false;
      for (let j = i + 1; j < lines.length; j++) {
        const a = lines[i], b = lines[j];
        const a0 = a[0], a1 = a[a.length - 1], b0 = b[0], b1 = b[b.length - 1];
        let m = null;
        if (hav(a1, b0) < TOL) m = a.concat(b.slice(1));
        else if (hav(a1, b1) < TOL) m = a.concat(b.slice(0, -1).reverse());
        else if (hav(a0, b1) < TOL) m = b.concat(a.slice(1));
        else if (hav(a0, b0) < TOL) m = b.slice().reverse().concat(a.slice(1));
        if (m) { lines[i] = m; lines.splice(j, 1); again = true; break; }
      }
    }
  }
  return lines.map(l => ({ pts: l, len: lineLen(l) })).sort((x, y) => y.len - x.len);
}

function isLoop(lines) {
  const ends = [];
  lines.forEach(l => { ends.push(l.pts[0], l.pts[l.pts.length - 1]); });
  return ends.every((p, i) => ends.some((q, j) => j !== i && hav(p, q) < 40));
}

function resample(pts, k) {
  const L = lineLen(pts); if (k < 2 || L === 0) return [pts[0]];
  const out = [pts[0]]; let acc = 0, idx = 1, step = L / (k - 1), next = step;
  while (out.length < k - 1 && idx < pts.length) {
    const d = hav(pts[idx - 1], pts[idx]);
    if (acc + d >= next) {
      const f = (next - acc) / d, a = pts[idx - 1], b = pts[idx];
      out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
      next += step;
    } else { acc += d; idx++; }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

function buildTrails(elements, origin) {
  const areas = [], rels = [], ways = [], camps = [];
  for (const e of elements) {
    const t = e.tags || {};
    if (campKind(t)) {
      const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
      if (lat != null) camps.push({ id: e.type[0] + e.id, osm: `${e.type}/${e.id}`, p: [lat, lon], tags: t });
      continue;
    }
    if (e.type === 'relation' && (t.route === 'hiking' || t.route === 'foot')) rels.push(e);
    else if (e.type === 'way' && t.highway && e.geometry) ways.push(e);
    else if (e.bounds && t.name) {
      const b = e.bounds;
      areas.push({ name: t.name, tags: t, b, size: (b.maxlat - b.minlat) * (b.maxlon - b.minlon), state: STATE_RE.test(`${t.name} ${t.operator || ''} ${t.owner || ''}`) });
    }
  }
  const raw = [];
  const relWays = new Set();
  for (const r of rels) {
    const segs = [];
    for (const m of r.members || []) {
      if (m.type !== 'way') continue;
      relWays.add(m.ref);
      if (m.role && /^(alternate|alternative|excursion|approach|connection|link)$/.test(m.role)) continue;
      segs.push(...geomToSegs(m.geometry));
    }
    if (segs.length) raw.push({ id: 'r' + r.id, osm: `relation/${r.id}`, tags: r.tags || {}, segs, name: r.tags?.name || r.tags?.ref });
  }
  // group named ways that aren't part of a route relation
  const groups = new Map();
  for (const w of ways) {
    if (relWays.has(w.id)) continue;
    const n = (w.tags.name || '').trim();
    if (!n || /^(sidewalk|path|trail|footpath|footway|unnamed|bike path|bike trail)$/i.test(n)) continue;
    const k = n.toLowerCase();
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(w);
  }
  for (const arr of groups.values()) {
    const segsOf = arr.map(w => geomToSegs(w.geometry));
    const ends = segsOf.map(ss => ss.flatMap(s => [s[0], s[s.length - 1]]));
    const par = arr.map((_, i) => i);
    const find = i => par[i] === i ? i : (par[i] = find(par[i]));
    for (let i = 0; i < arr.length; i++) for (let j = i + 1; j < arr.length; j++) {
      if (find(i) === find(j)) continue;
      if (ends[i].some(p => ends[j].some(q => hav(p, q) < 150))) par[find(i)] = find(j);
    }
    const byRoot = new Map();
    arr.forEach((w, i) => { const r = find(i); if (!byRoot.has(r)) byRoot.set(r, []); byRoot.get(r).push(i); });
    for (const idxs of byRoot.values()) {
      const first = arr[idxs[0]];
      const tags = Object.assign({}, ...idxs.map(i => arr[i].tags));
      raw.push({ id: 'w' + first.id, osm: `way/${first.id}`, tags, segs: idxs.flatMap(i => segsOf[i]), name: first.tags.name });
    }
  }

  const out = [];
  for (const r of raw) {
    if (!r.name) continue;
    const lines = chain(r.segs);
    const lenM = lines.reduce((s, l) => s + l.len, 0);
    if (lenM < 400) continue;
    const loop = isLoop(lines);
    // nearest point to origin & trailhead (nearest line end)
    let distM = Infinity;
    for (const l of lines) { const step = Math.max(1, Math.floor(l.pts.length / 60)); for (let i = 0; i < l.pts.length; i += step) distM = Math.min(distM, hav(origin, l.pts[i])); }
    let head = lines[0].pts[0], hd = Infinity;
    for (const l of lines) for (const p of [l.pts[0], l.pts[l.pts.length - 1]]) { const d = hav(origin, p); if (d < hd) { hd = d; head = p; } }
    distM = Math.min(distM, hd);
    // orient the main line from the trailhead side
    const main = lines[0];
    if (hav(head, main.pts[main.pts.length - 1]) < hav(head, main.pts[0])) main.pts.reverse();
    let minLat = 90, minLon = 180, maxLat = -90, maxLon = -180;
    for (const l of lines) for (const p of l.pts) { if (p[0] < minLat) minLat = p[0]; if (p[0] > maxLat) maxLat = p[0]; if (p[1] < minLon) minLon = p[1]; if (p[1] > maxLon) maxLon = p[1]; }
    const mid = main.pts[Math.floor(main.pts.length / 2)];
    const inside = areas.filter(a => mid[0] >= a.b.minlat && mid[0] <= a.b.maxlat && mid[1] >= a.b.minlon && mid[1] <= a.b.maxlon).sort((x, y) => x.size - y.size);
    const park = inside[0]?.name || '';
    const statePark = inside.some(a => a.state) || STATE_RE.test(`${r.tags.operator || ''} ${r.tags.name || ''}`);
    const net = r.tags.network || '';
    const long = /^(nwn|rwn|iwn)$/.test(net);
    out.push({
      id: r.id, osm: r.osm, name: r.name, tags: r.tags, lines, lenM, loop,
      rtM: loop ? lenM : lenM * 2, distM, head, bbox: [[minLat, minLon], [maxLat, maxLon]],
      park, statePark, long, elev: null, profile: null,
      camps: nearCamps(camps, lines, [[minLat, minLon], [maxLat, maxLon]]), st: S.state?.code, originLabel: S.originLabel
    });
  }
  // dedupe identical names that overlap heavily (e.g. relation + stray way)
  const seen = new Map();
  return out.filter(t => {
    const k = t.name.toLowerCase() + '|' + t.head.map(v => v.toFixed(2)).join(',');
    if (seen.has(k)) return false; seen.set(k, 1); return true;
  });
}

/* ================= campsites ================= */
const CAMP_TYPES = { backcountry: 'Backcountry campsite', campground: 'Campground', pitch: 'Tent site', hut: 'Wilderness hut', alpine: 'Mountain hut', shelter: 'Trail shelter' };
function campKind(t) {
  if (t.tourism === 'camp_site') return t.backcountry === 'yes' || t.camp_site === 'basic' ? 'backcountry' : 'campground';
  if (t.tourism === 'camp_pitch') return 'pitch';
  if (t.tourism === 'wilderness_hut') return 'hut';
  if (t.tourism === 'alpine_hut') return 'alpine';
  if (t.amenity === 'shelter' && /^(lean_to|basic_hut)$/.test(t.shelter_type || '')) return 'shelter';
  return '';
}
const CAMP_TAGS = ['name', 'fee', 'reservation', 'capacity', 'drinking_water', 'toilets', 'website', 'operator', 'fireplace', 'access', 'tents', 'backcountry'];
function nearCamps(camps, lines, bb) {
  const pad = 0.012, out = [], main = lines[0].pts;
  for (const c of camps) {
    const [la, lo] = c.p;
    if (la < bb[0][0] - pad || la > bb[1][0] + pad || lo < bb[0][1] - pad * 1.4 || lo > bb[1][1] + pad * 1.4) continue;
    let off = Infinity;
    for (const l of lines) for (const q of l.pts) { const d = hav(c.p, q); if (d < off) off = d; }
    if (off > 800) continue;
    let acc = 0, best = Infinity, at = 0;
    for (let i = 0; i < main.length; i++) { if (i) acc += hav(main[i - 1], main[i]); const d = hav(c.p, main[i]); if (d < best) { best = d; at = acc; } }
    const tags = {}; CAMP_TAGS.forEach(k => { if (c.tags[k]) tags[k] = c.tags[k]; });
    out.push({ id: c.id, osm: c.osm, p: c.p, kind: campKind(c.tags), tags, offM: Math.round(off), atM: best <= 1000 ? Math.round(at) : null });
  }
  return out.sort((a, b) => (a.atM ?? 1e12) - (b.atM ?? 1e12));
}
const campName = c => c.tags.name || CAMP_TYPES[c.kind] || 'Campsite';
function campPlan(t) {
  const camps = (t.camps || []).filter(c => c.atM != null); if (!camps.length) return [];
  const n = nights(t), L = t.lines[0].len, plan = [];
  for (let k = 1; k <= n; k++) {
    const p = k * t.rtM / (n + 1);
    const along = (t.loop ? p : (p <= t.lenM ? p : 2 * t.lenM - p)) * L / t.lenM;
    const used = new Set(plan.map(x => x.camp.id));
    const pick = camps.slice().sort((a, b) => (used.has(a.id) - used.has(b.id)) || Math.abs(a.atM - along) - Math.abs(b.atM - along))[0];
    plan.push({ night: k, camp: pick, targetM: along });
  }
  return plan;
}
function campAmenities(c) {
  const t = c.tags, a = [];
  if (t.reservation === 'required') a.push('Reservation required'); else if (t.reservation === 'no') a.push('First come, first served');
  if (t.fee === 'yes') a.push('Fee'); else if (t.fee === 'no') a.push('Free');
  if (t.drinking_water === 'yes') a.push('Water'); else if (t.drinking_water === 'no') a.push('No water');
  if (t.toilets === 'yes') a.push('Toilets');
  if (t.fireplace === 'yes') a.push('Fire ring');
  if (t.capacity) a.push(`${t.capacity} sites`);
  if (t.access === 'private' || t.access === 'no') a.push('Private');
  return a;
}
const TENT_SVG = '<svg width="26" height="24" viewBox="0 0 26 24" aria-hidden="true"><path d="M13 2 L24 22 H2Z" fill="#e8742a" stroke="#fff" stroke-width="2.5" stroke-linejoin="round"/><path d="M13 10 L17 22 H9Z" fill="#fff"/></svg>';

/* ================= wish list ================= */
const SAVED_KEY = 'hf:saved';
const getSaved = () => { const v = store.get(SAVED_KEY, []); return Array.isArray(v) ? v : []; };
const isSaved = id => getSaved().some(x => x.id === id);
function snapshot(t) {
  const total = t.lines.reduce((n, l) => n + l.pts.length, 0), step = Math.max(1, Math.ceil(total / 800));
  const thin = pts => pts.filter((_, i) => i % step === 0 || i === pts.length - 1).map(p => [+p[0].toFixed(5), +p[1].toFixed(5)]);
  return {
    id: t.id, osm: t.osm, name: t.name,
    tags: { sac_scale: t.tags.sac_scale, network: t.tags.network, wikimedia_commons: t.tags.wikimedia_commons },
    lines: t.lines.map(l => ({ pts: thin(l.pts), len: l.len })), lenM: t.lenM, loop: t.loop, rtM: t.rtM, distM: t.distM,
    head: t.head, bbox: t.bbox, park: t.park, statePark: t.statePark, long: t.long, elev: t.elev,
    camps: t.camps || [], st: t.st, originLabel: t.originLabel
  };
}
function savedTrail(id) { const x = getSaved().find(v => v.id === id); return x ? Object.assign({ profile: null }, x.trail) : null; }
function toggleSave(id) {
  const list = getSaved(), i = list.findIndex(x => x.id === id);
  if (i >= 0) list.splice(i, 1);
  else {
    const t = S.byId.get(id) || (S.sel && S.sel.id === id ? S.sel : null); if (!t) return;
    list.unshift({ id, status: 'want', note: '', savedAt: Date.now(), trail: snapshot(t) });
  }
  store.set(SAVED_KEY, list); syncSaved();
}
function updateSaved(id, fn) {
  const list = getSaved(), x = list.find(v => v.id === id); if (!x) return;
  fn(x); store.set(SAVED_KEY, list);
}
const saveBtn = t => { const on = isSaved(t.id); return `<button type="button" class="save" data-save="${esc(t.id)}" aria-pressed="${on}" aria-label="Save ${esc(t.name)} to wish list"><svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7.5-4.6-9.6-9.2C.9 8.4 3 4.5 6.7 4.5c2.2 0 3.6 1.2 5.3 3.2 1.7-2 3.1-3.2 5.3-3.2 3.7 0 5.8 3.9 4.3 7.3C19.5 16.4 12 21 12 21z"/></svg><span>${on ? 'Saved' : 'Save'}</span></button>`; };
function syncSaved() {
  const list = getSaved();
  $('#nSaved').textContent = list.filter(x => x.status !== 'done').length;
  document.querySelectorAll('[data-save]').forEach(b => {
    const on = list.some(x => x.id === b.dataset.save);
    b.setAttribute('aria-pressed', String(on)); b.querySelector('span').textContent = on ? 'Saved' : 'Save';
  });
  if (sdlg.open) renderSaved();
}
const sdlg = $('#savedDlg');
let sTab = 'want';
function renderSaved() {
  const list = getSaved();
  $('#nWant').textContent = list.filter(x => x.status !== 'done').length;
  $('#nDone').textContent = list.filter(x => x.status === 'done').length;
  sdlg.querySelectorAll('[data-stab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.stab === sTab)));
  const items = list.filter(x => (x.status === 'done') === (sTab === 'done'));
  if (!items.length) {
    $('#slist').innerHTML = `<li class="empty">${sTab === 'done' ? 'Hikes you mark as done will show up here.' : 'No saved hikes yet. Press Save on any trail to add it to your wish list.'}</li>`;
    return;
  }
  $('#slist').innerHTML = items.map(x => {
    const t = Object.assign({ profile: null }, x.trail), d = difficulty(t), st = stOf(t), g = gainFt(t);
    const when = new Date(x.status === 'done' && x.doneAt ? x.doneAt : x.savedAt).toLocaleDateString();
    return `<li class="card sitem d-${d}"><i class="strip"></i><div class="body">
      <div class="ctop"><h3>${esc(t.name)}</h3><span class="dl">${d}</span></div>
      <div class="park">${esc([t.park, st ? st.name : ''].filter(Boolean).join(' · '))} · ${x.status === 'done' ? 'done' : 'saved'} ${esc(when)}</div>
      <div class="facts"><span>${fmtMi(t.rtM)} ${t.loop ? 'loop' : 'round trip'}</span>${g != null ? `<span>↑ ${g.toLocaleString()} ft</span>` : ''}<span>${(t.camps || []).length} campsite${(t.camps || []).length === 1 ? '' : 's'} nearby</span></div>
      <label class="nlabel">Notes<textarea data-note="${esc(x.id)}" rows="2" maxlength="1000" placeholder="Dates, who's coming, permits to get">${esc(x.note || '')}</textarea></label>
      <div class="sbtns">
        <button type="button" class="primary sm" data-sopen="${esc(x.id)}">Open trail</button>
        <button type="button" class="ghost sm" data-sstatus="${esc(x.id)}">${x.status === 'done' ? 'Move back to want to do' : 'Mark as done'}</button>
        <button type="button" class="link" data-sremove="${esc(x.id)}">Remove</button>
      </div></div></li>`;
  }).join('');
}
$('#savedBtn').addEventListener('click', () => { renderSaved(); sdlg.showModal(); });
sdlg.addEventListener('click', e => {
  if (e.target === sdlg || e.target.closest('[data-close]')) { sdlg.close(); return; }
  const tb = e.target.closest('[data-stab]'); if (tb) { sTab = tb.dataset.stab; renderSaved(); return; }
  const o = e.target.closest('[data-sopen]');
  if (o) { const t = S.byId.get(o.dataset.sopen) || savedTrail(o.dataset.sopen); sdlg.close(); if (t) openDetail(t); return; }
  const stb = e.target.closest('[data-sstatus]');
  if (stb) { updateSaved(stb.dataset.sstatus, x => { x.status = x.status === 'done' ? 'want' : 'done'; x.doneAt = Date.now(); }); syncSaved(); return; }
  const rm = e.target.closest('[data-sremove]');
  if (rm) { toggleSave(rm.dataset.sremove); }
});
sdlg.addEventListener('input', e => {
  const ta = e.target.closest('[data-note]'); if (!ta) return;
  updateSaved(ta.dataset.note, x => { x.note = ta.value; });
});

/* ================= difficulty & estimates ================= */
const rtMi = t => mi(t.rtM);
const stOf = t => STATES.find(x => x.code === t.st) || S.state || STATES[0];
const gainFt = t => t.elev ? t.elev.gain : null;
function difficulty(t) {
  const m = rtMi(t), g = t.elev ? t.elev.gain : m * 150;
  const r = Math.sqrt(Math.max(0, g) * 2 * m); // Shenandoah hiking difficulty rating
  let d = r < 50 ? 0 : r < 100 ? 1 : r < 150 ? 2 : 3;
  const sac = t.tags.sac_scale || '';
  if (/alpine/.test(sac)) d = 3; else if (/demanding_mountain/.test(sac)) d = Math.max(d, 2);
  return DIFFS[d];
}
const hours = t => rtMi(t) / 2 + (gainFt(t) ?? rtMi(t) * 150) / 2000;
const nights = t => Math.max(1, Math.ceil(rtMi(t) / 10) - 1);
const isDay = t => rtMi(t) <= 16;
const isBack = t => rtMi(t) >= 8 || t.long;

/* ================= elevation ================= */
const elevQueue = new Set(); let elevBusy = false;
function sampleTrail(t, budget) {
  const total = t.lenM; const parts = [];
  let used = 0;
  for (const l of t.lines) {
    if (l.len / total < 0.04 && parts.length) continue;
    const k = Math.max(2, Math.round(budget * l.len / total));
    if (used + k > budget && parts.length) break;
    parts.push({ len: l.len, pts: resample(l.pts, k) }); used += k;
  }
  return parts;
}
async function elevFor(coords) {
  const lat = coords.map(p => p[0].toFixed(5)).join(','), lon = coords.map(p => p[1].toFixed(5)).join(',');
  const r = await getJSON(`${ELEV}?latitude=${lat}&longitude=${lon}`);
  if (!Array.isArray(r.elevation)) throw new Error('elevation');
  return r.elevation;
}
function applyElev(t, parts, elevs) {
  let o = 0, up = 0, down = 0, sampled = 0, hi = -1e9, lo = 1e9;
  const prof = []; let dist = 0;
  for (const p of parts) {
    const raw = elevs.slice(o, o + p.pts.length); o += p.pts.length;
    // light 3-point smoothing so DEM noise doesn't inflate the climb
    const e = raw.length < 5 ? raw : raw.map((v, i) => i === 0 || i === raw.length - 1 ? v : (raw[i - 1] + v + raw[i + 1]) / 3);
    sampled += p.len;
    for (let i = 0; i < e.length; i++) {
      if (i) { const d = e[i] - e[i - 1]; if (d > 0) up += d; else down -= d; dist += hav(p.pts[i - 1], p.pts[i]); }
      hi = Math.max(hi, e[i]); lo = Math.min(lo, e[i]);
      prof.push([dist, e[i]]);
    }
  }
  const scale = sampled ? t.lenM / sampled : 1;
  up *= scale * FT_PER_M; down *= scale * FT_PER_M;
  t.elev = { gain: Math.round(t.loop ? up : up + down), hiFt: Math.round(hi * FT_PER_M), loFt: Math.round(lo * FT_PER_M) };
  return prof;
}
function queueElev(list) {
  for (const t of list.slice(0, 120)) if (!t.elev && !t._elevFail) elevQueue.add(t.id);
  if (!elevBusy) runElev();
}
let rerenderTimer = 0;
async function runElev() {
  elevBusy = true;
  while (elevQueue.size) {
    const batch = []; let coords = []; const metas = [];
    for (const id of elevQueue) {
      const t = S.byId.get(id); elevQueue.delete(id);
      if (!t || t.elev) continue;
      const parts = sampleTrail(t, 20); const n = parts.reduce((s, p) => s + p.pts.length, 0);
      if (coords.length + n > 100) { elevQueue.add(id); break; }
      metas.push({ t, parts, n }); coords = coords.concat(parts.flatMap(p => p.pts)); batch.push(id);
      if (coords.length >= 90) break;
    }
    if (!metas.length) break;
    try {
      const e = await elevFor(coords); let o = 0;
      for (const m of metas) { applyElev(m.t, m.parts, e.slice(o, o + m.n)); o += m.n; }
    } catch { metas.forEach(m => { m.t._elevFail = true; }); await new Promise(r => setTimeout(r, 1500)); }
    clearTimeout(rerenderTimer); rerenderTimer = setTimeout(() => render(false), 600);
  }
  elevBusy = false;
}

/* ================= search ================= */
async function runSearch(origin, label, st) {
  S.state = st; S.origin = origin; S.originLabel = label;
  S.radiusM = +$('#radius').value * M_PER_MI;
  setStatus(`Finding trails within ${$('#radius').value} mi of ${label}…`, 'busy');
  $('#go').disabled = true;
  try {
    const data = await fetchTrails(origin[0], origin[1], S.radiusM);
    setStatus('Matching trails to parks…', 'busy');
    await new Promise(r => setTimeout(r, 20));
    S.trails = buildTrails(data.elements || [], origin).filter(t => t.distM <= S.radiusM * 1.05);
    S.byId = new Map(S.trails.map(t => [t.id, t]));
    const md = $('#maxDist'); md.max = $('#radius').value; md.value = $('#radius').value;
    $('#results').hidden = false; $('#intro').hidden = true;
    initMap();
    S.originLayer.clearLayers();
    L.circle(origin, { radius: S.radiusM, color: '#e8742a', weight: 1.5, fill: false, dashArray: '6 6', interactive: false }).addTo(S.originLayer);
    L.marker(origin, { icon: L.divIcon({ className: '', html: '<div class="pin" style="width:26px;height:26px">★</div>', iconSize: [26, 26] }), title: label }).addTo(S.originLayer);
    S.shown = 30;
    render(true);
    setStatus(S.trails.length ? `${S.trails.length} trails within ${$('#radius').value} mi of ${label}.` : `No mapped trails found near ${label}. Try a larger radius or a nearby town.`);
    $('#results').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  } catch (e) {
    setStatus(e.message || 'Something went wrong.', 'err');
  } finally { $('#go').disabled = false; }
}

$('#search').addEventListener('submit', async ev => {
  ev.preventDefault();
  const st = STATES.find(s => s.code === stateSel.value);
  if (!st) { setStatus('Choose a state first.', 'err'); stateSel.focus(); return; }
  const city = $('#city').value.trim() || st.capital;
  store.set('hf:last', { state: st.code, city: $('#city').value.trim(), radius: $('#radius').value });
  setStatus(`Locating ${city}…`, 'busy');
  try {
    const g = await geocode(city, st);
    await runSearch([g.lat, g.lon], g.label, st);
  } catch (e) { setStatus(e.message || 'Could not find that city.', 'err'); }
});

$('#locate').addEventListener('click', () => {
  if (!navigator.geolocation) { setStatus('Location is not available in this browser.', 'err'); return; }
  setStatus('Getting your location…', 'busy');
  navigator.geolocation.getCurrentPosition(async pos => {
    const { latitude: lat, longitude: lon } = pos.coords;
    let st = STATES.find(s => s.code === stateSel.value), label = 'your location';
    try {
      const r = await reverse(lat, lon);
      const found = STATES.find(s => s.name === r.state);
      if (found) { st = found; stateSel.value = found.code; stateSel.dispatchEvent(new Event('change')); }
      if (r.city) { $('#city').value = r.city; label = `${r.city}, ${st ? st.name : ''}`.replace(/, $/, ''); }
    } catch { /* keep going without a place name */ }
    if (!st) { setStatus('Your location looks to be outside the 50 states. Pick a state and city instead.', 'err'); return; }
    runSearch([lat, lon], label, st);
  }, err => setStatus(err.code === 1 ? 'Location permission was denied. Type a city instead.' : 'Could not get your location.', 'err'), { timeout: 15000 });
});

/* ================= results rendering ================= */
function tileLayer(key) {
  const c = LAYERS[key];
  return L.tileLayer(c.url, { subdomains: c.sub || 'abc', maxZoom: c.max, maxNativeZoom: c.max, attribution: c.attr, crossOrigin: true });
}
function initMap() {
  if (S.map) { setTimeout(() => S.map.invalidateSize(), 50); return; }
  S.map = L.map('map', { preferCanvas: true, zoomControl: true });
  const base = { Topo: tileLayer('topo'), Streets: tileLayer('streets'), Satellite: tileLayer('satellite') };
  base.Topo.addTo(S.map);
  L.control.layers(base, null, { position: 'topright' }).addTo(S.map);
  L.control.scale({ imperial: true, metric: false }).addTo(S.map);
  S.trailLayer = L.layerGroup().addTo(S.map);
  S.originLayer = L.layerGroup().addTo(S.map);
}

function filterSort() {
  const f = F();
  const maxLen = f.maxLen >= 50 ? Infinity : f.maxLen;
  const inTab = S.tab === 'day' ? isDay : isBack;
  const base = S.trails.filter(t => {
    const m = rtMi(t);
    return m >= f.minLen && m <= maxLen && mi(t.distM) <= f.maxDist && f.diffs.has(difficulty(t)) &&
      (!f.stateOnly || t.statePark) && (!f.q || t.name.toLowerCase().includes(f.q) || t.park.toLowerCase().includes(f.q));
  });
  $('#nDay').textContent = base.filter(isDay).length;
  $('#nBack').textContent = base.filter(isBack).length;
  const list = base.filter(inTab);
  const cmp = {
    dist: (a, b) => a.distM - b.distM,
    len: (a, b) => a.rtM - b.rtM,
    lenD: (a, b) => b.rtM - a.rtM,
    diff: (a, b) => DIFFS.indexOf(difficulty(a)) - DIFFS.indexOf(difficulty(b)) || a.rtM - b.rtM,
    name: (a, b) => a.name.localeCompare(b.name)
  }[f.sort];
  return list.sort(cmp);
}

function cardHTML(t) {
  const d = difficulty(t);
  const g = gainFt(t);
  const parkLine = t.park ? `${t.statePark ? '<b>State land</b> · ' : ''}${esc(t.park)}` : (t.statePark ? '<b>State land</b>' : 'Public trail');
  return `<li class="card d-${d}" tabindex="0" data-id="${esc(t.id)}">
    <i class="strip"></i>
    <div class="body">
      <div class="ctop"><h3>${esc(t.name)}</h3>${saveBtn(t)}</div>
      <div class="park">${parkLine} · ${fmtMi(t.distM)} from ${esc(S.originLabel.split(',')[0])}</div>
      <div class="facts">
        <span class="dl">${d}</span>
        <span>${fmtMi(t.rtM)} ${t.loop ? 'loop' : 'round trip'}</span>
        <span>${g == null ? '<span class="est">climb loading…</span>' : '↑ ' + g.toLocaleString() + ' ft'}</span>
        <span>${S.tab === 'back' ? '~' + nights(t) + ' night' + (nights(t) > 1 ? 's' : '') : '~' + fmtHrs(hours(t))}</span>
        ${S.tab === 'back' ? `<span>${t.camps.length ? `${t.camps.length} campsite${t.camps.length > 1 ? 's' : ''} nearby` : 'no mapped campsites'}</span>` : ''}
        ${t.long ? '<span class="est">section of a long-distance trail</span>' : ''}
      </div>
    </div>
  </li>`;
}

function render(fit) {
  if (!S.map) return;
  const list = filterSort();
  S.filtered = list;
  const shown = list.slice(0, S.shown);
  $('#cards').innerHTML = shown.length ? shown.map(cardHTML).join('') : '<li class="empty">No trails match these filters. Try widening the length or distance, or switch tabs.</li>';
  $('#more').hidden = list.length <= S.shown;
  $('#tabNote').textContent = S.tab === 'day'
    ? 'Trails up to 16 miles round trip, doable in a single day.'
    : 'Trails 8 miles or longer, plus sections of long-distance routes, suited to an overnight trip.';
  // map
  S.trailLayer.clearLayers();
  for (const t of list.slice(0, 400)) {
    if (!t.layer) {
      t.layer = L.polyline(t.lines.map(l => l.pts), { weight: 4, opacity: .85 });
      t.layer.on('click', () => openDetail(t.id));
      t.layer.bindTooltip(t.name, { sticky: true });
    }
    t.layer.setStyle({ color: COLORS[difficulty(t)], weight: 4 });
    t.layer.addTo(S.trailLayer);
  }
  if (fit) {
    const b = L.latLngBounds([S.origin]);
    list.slice(0, 60).forEach(t => b.extend(t.bbox));
    S.map.fitBounds(b.pad(0.05), { maxZoom: 13 });
  }
  queueElev(list);
}

$('#cards').addEventListener('click', e => { const sb = e.target.closest('[data-save]'); if (sb) { toggleSave(sb.dataset.save); return; } const c = e.target.closest('.card'); if (c) openDetail(c.dataset.id); });
$('#cards').addEventListener('keydown', e => { if (e.target.closest('button')) return; if (e.key === 'Enter' || e.key === ' ') { const c = e.target.closest('.card'); if (c) { e.preventDefault(); openDetail(c.dataset.id); } } });
$('#cards').addEventListener('mouseover', e => {
  const c = e.target.closest('.card'); const t = c && S.byId.get(c.dataset.id);
  S.trails.forEach(x => x.layer && x._hl && (x.layer.setStyle({ weight: 4 }), x._hl = false));
  if (t?.layer) { t.layer.setStyle({ weight: 8 }); t.layer.bringToFront(); t._hl = true; }
});
$('#more').addEventListener('click', () => { S.shown += 30; render(false); });
document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => {
  S.tab = b.dataset.tab; S.shown = 30;
  document.querySelectorAll('.tabs button').forEach(x => x.setAttribute('aria-selected', String(x === b)));
  render(false);
}));
function syncFilterLabels() {
  const mn = +$('#minLen').value, mx = +$('#maxLen').value;
  if (mn >= mx) { if (document.activeElement === $('#minLen')) $('#minLen').value = mx - 1; else $('#maxLen').value = mn + 1; }
  const a = +$('#minLen').value, b = +$('#maxLen').value;
  $('#lenOut').textContent = a === 0 && b >= 50 ? 'Any' : b >= 50 ? `${a}+ mi` : `${a}–${b} mi`;
  $('#distOut').textContent = `${$('#maxDist').value} mi`;
}
$('#filters').addEventListener('input', () => { syncFilterLabels(); S.shown = 30; render(false); });
$('#reset').addEventListener('click', () => {
  document.querySelectorAll('.diffs input').forEach(i => { i.checked = true; });
  $('#minLen').value = 0; $('#maxLen').value = 50; $('#maxDist').value = $('#maxDist').max;
  $('#stateOnly').checked = false; $('#q').value = ''; $('#sort').value = 'dist';
  syncFilterLabels(); render(false);
});
syncFilterLabels();

/* ================= packing lists ================= */
const DESERT = ['AZ', 'NV', 'NM', 'UT'];
const GRIZZLY = ['AK', 'MT', 'WY', 'ID', 'WA'];
const CANISTER = ['CA', 'CO', 'NY', 'AK', 'WA', 'MT', 'WY', 'ID', 'OR'];
const COLD = ['AK', 'ME', 'VT', 'NH', 'NY', 'MA', 'CT', 'RI', 'PA', 'NJ', 'MI', 'WI', 'MN', 'ND', 'SD', 'NE', 'IA', 'IL', 'IN', 'OH', 'WV', 'MT', 'WY', 'CO', 'ID', 'UT', 'WA', 'OR', 'NV', 'NM'];
const GROUP_ORDER = ['Pack', 'Water & food', 'Sleep', 'Kitchen', 'Navigation', 'Safety', 'Clothing', 'Camp', 'For this trail', 'Paperwork', 'My items'];

function gearList(t, trip) {
  const st = t.st || S.state?.code || '', m = rtMi(t), g = gainFt(t), hrs = hours(t);
  const month = new Date().getMonth(), winter = month >= 10 || month <= 2, summer = month >= 5 && month <= 8;
  const desert = DESERT.includes(st) || (summer && ['TX', 'CA', 'OK'].includes(st));
  const items = [];
  const add = (grp, label, note = '') => items.push({ grp, label, note, id: slug(grp + '-' + label) });
  const water = Math.max(1, Math.ceil(hrs * (desert ? 0.75 : 0.5) * 2) / 2);
  if (trip === 'day') {
    add('Pack', 'Daypack (15–30 L)');
    add('Water & food', `${water} L of water`, `about ${desert ? '¾' : '½'} L per hour for ~${fmtHrs(hrs)} on trail`);
    add('Water & food', hrs >= 3 ? 'Lunch plus salty snacks' : 'Snacks');
    if (hrs >= 4) add('Water & food', 'Water filter or purification tablets', 'to refill on a long day');
  } else {
    const n = nights(t), days = n + 1;
    add('Pack', 'Backpacking pack (45–65 L) with rain cover');
    add('Sleep', 'Tent, hammock or bivy');
    add('Sleep', `Sleeping bag${winter ? ' rated to 15°F or lower' : ''}`, 'rated about 10°F below the forecast low');
    add('Sleep', 'Sleeping pad', winter ? 'insulated, R-value 4 or more' : '');
    add('Kitchen', 'Stove, fuel and lighter');
    add('Kitchen', 'Pot, spoon and mug');
    add('Water & food', `${n} dinners, ${n} breakfasts, ${days} days of lunch and snacks`, `${n} night${n > 1 ? 's' : ''} for ${fmtMi(t.rtM)} at about 10 mi a day, plus a spare meal`);
    add('Water & food', 'Water filter or purification');
    add('Water & food', `${desert ? '4–6' : '2–3'} L water capacity`);
    add('Kitchen', CANISTER.includes(st) ? 'Bear-resistant canister' : 'Bear hang kit or odor-proof food bag', CANISTER.includes(st) ? 'required in parts of ' + stOf(t).name + '; check the park rules' : 'store food away from camp');
    add('Camp', 'Trowel, toilet paper and waste bags', 'pack out what you bring');
    add('Camp', 'Camp shoes');
    add('Camp', 'Trash bag');
    add('Camp', 'Repair kit: duct tape, cord, pad patch');
    add('Clothing', 'Dry sleep clothes and spare socks');
    add('Paperwork', 'Backcountry camping permit or reservation', 'check whether the park requires one');
  }
  add('Navigation', 'Printed map from this page');
  add('Navigation', 'GPX loaded in a phone map app', 'download maps for offline use before you lose signal');
  add('Navigation', 'Phone charged, plus a power bank');
  add('Navigation', 'Compass');
  add('Safety', 'Headlamp and spare batteries', winter ? 'it gets dark early this time of year' : trip === 'back' ? '' : 'in case you finish late');
  add('Safety', 'First-aid kit and blister care');
  add('Safety', 'Sunglasses, sunscreen and a hat');
  add('Safety', 'Knife or multi-tool');
  add('Safety', 'Fire starter');
  add('Safety', 'Emergency blanket and whistle');
  add('Safety', 'Tell someone your route and return time');
  add('Clothing', 'Rain jacket');
  add('Clothing', 'Extra warm layer');
  add('Clothing', 'Broken-in boots or trail shoes');
  add('Clothing', 'Wool or synthetic socks');
  if (g != null && g >= 1500) add('For this trail', 'Trekking poles', `about ${g.toLocaleString()} ft of climbing`);
  if (t.elev && t.elev.hiFt >= 8000) add('For this trail', 'Warm hat and gloves', `trail tops out near ${t.elev.hiFt.toLocaleString()} ft`);
  if (desert) { add('For this trail', 'Electrolyte mix'); add('For this trail', 'Long-sleeve sun shirt', 'little shade and strong sun'); }
  if (GRIZZLY.includes(st)) add('For this trail', 'Bear spray in a hip holster', 'grizzly country');
  if (!DESERT.includes(st) && st !== 'AK' && !winter) add('For this trail', 'Insect repellent and a tick check');
  if (winter && COLD.includes(st)) {
    add('For this trail', 'Microspikes or traction', 'trails can be icy in winter');
    add('For this trail', 'Insulated water bottle');
    if (!items.some(i => i.label === 'Warm hat and gloves')) add('For this trail', 'Warm hat and gloves');
    add('For this trail', 'Hand warmers');
  }
  if (st === 'HI') add('For this trail', 'Reef-safe sunscreen and quick-dry layers', 'trails can be muddy');
  if (st === 'FL' || st === 'LA') add('For this trail', 'Head net for bugs');
  if (t.loop === false && m > 6) add('For this trail', 'Turnaround time', 'pick a time to turn back on this out-and-back');
  return items;
}

/* ================= detail view ================= */
const dlg = $('#detail');
function openDetail(ref) {
  const t = typeof ref === 'string' ? (S.byId.get(ref) || savedTrail(ref)) : ref; if (!t) return;
  if (dlg.open) dlg.close();
  S.sel = t; S.trip = S.tab === 'back' && isBack(t) ? 'back' : isDay(t) ? 'day' : 'back';
  const st = stOf(t);
  const parkQ = encodeURIComponent(`${t.park || t.name} site:${new URL(st.site).hostname}`);
  dlg.innerHTML = `
    <div class="d-head">
      <div><p class="d-park">${esc(t.park || 'Public trail')}${t.statePark ? ' · state land' : ''} · ${esc(st.name)}</p><h2 id="dTitle">${esc(t.name)}</h2></div>
      <div class="d-actions">${saveBtn(t)}<button class="x" type="button" data-close aria-label="Close">×</button></div>
    </div>
    <dl class="d-stats" id="dStats"></dl>
    <section class="photos" aria-labelledby="phTitle">
      <div class="ph-head"><h3 id="phTitle">Photos</h3>
        <div class="ph-nav"><button type="button" class="pn" data-ph="-1" aria-label="Previous photos">‹</button><button type="button" class="pn" data-ph="1" aria-label="Next photos">›</button></div></div>
      <div class="ph-row" id="phRow" tabindex="0" aria-label="Trail photos"><p class="note">Looking for photos taken near this trail…</p></div>
      <p class="note" id="phNote"></p>
    </section>
    <div class="lightbox" id="lb" hidden>
      <button type="button" class="x lbx" data-lbclose aria-label="Close photo">×</button>
      <button type="button" class="lbn" data-lbstep="-1" aria-label="Previous photo">‹</button>
      <figure><img id="lbImg" alt=""><figcaption id="lbCap"></figcaption></figure>
      <button type="button" class="lbn" data-lbstep="1" aria-label="Next photo">›</button>
    </div>
    <div class="d-grid">
      <div>
        <div class="seg" id="layerSeg" role="group" aria-label="Map style">
          ${Object.entries(LAYERS).map(([k, v]) => `<button type="button" data-layer="${k}" aria-pressed="${k === S.layer}">${v.name}</button>`).join('')}
        </div>
        <div id="dMap"></div>
        <figure class="profile"><figcaption id="profCap">Elevation profile</figcaption><svg id="prof" role="img" aria-label="Elevation profile"></svg></figure>
      </div>
      <div class="d-side">
        <section>
          <h3>Take it on the trail</h3>
          <div class="dlbtns">
            <button type="button" class="main" id="dlPng">Download printable map<small>High-resolution PNG with mile markers, scale and north arrow</small></button>
            <button type="button" id="dlGpx">Download GPX track<small>Open in Gaia GPS, OsmAnd, Avenza, AllTrails or a handheld GPS</small></button>
            <button type="button" id="dlPrint">Print trail sheet<small>Map, trail facts and your packing list on paper</small></button>
          </div>
          <p class="dlmsg" id="dlMsg" role="status"></p>
        </section>
        <section class="gear">
          <div class="seg trip" role="group" aria-label="Trip type">
            <button type="button" data-trip="day" aria-pressed="${S.trip === 'day'}">Day hike</button>
            <button type="button" data-trip="back" aria-pressed="${S.trip === 'back'}">Backpacking</button>
          </div>
          <h3>Packing list</h3>
          <p class="gear-meta" id="gearMeta"></p>
          <div class="prog"><i id="gearProg"></i></div>
          <div id="gearList"></div>
          <form class="add" id="addItem"><input id="addTxt" placeholder="Add your own item" aria-label="Add your own item"><button>Add</button></form>
        </section>
        <section class="camps" id="campSec">
          <h3>Where to camp</h3>
          <div id="campList"></div>
        </section>
        <section class="links">
          <h3>Official info</h3>
          <ul>
            <li><a href="${esc(st.site)}" target="_blank" rel="noopener">${esc(st.name)} state parks website</a></li>
            <li><a href="https://duckduckgo.com/?q=${parkQ}" target="_blank" rel="noopener">Find ${esc(t.park || t.name)} on the state site</a></li>
            <li><a href="https://www.google.com/maps/dir/?api=1&destination=${t.head[0].toFixed(5)},${t.head[1].toFixed(5)}" target="_blank" rel="noopener">Driving directions to the trailhead</a></li>
            <li><a href="https://www.openstreetmap.org/${esc(t.osm)}" target="_blank" rel="noopener">Trail record on OpenStreetMap</a></li>
          </ul>
          <p class="note">Trailhead ${t.head[0].toFixed(5)}, ${t.head[1].toFixed(5)}. Lengths, climbs and times are estimates from map data. Confirm closures, permits and conditions with the park before you go.</p>
        </section>
      </div>
    </div>`;
  dlg.showModal();
  renderStats(); renderGear(); drawProfile(); renderCamps();
  initDetailMap(t);
  loadDetailElev(t);
  renderPhotos(t);
}

function renderStats() {
  const t = S.sel; if (!t) return;
  const g = gainFt(t), d = difficulty(t);
  const rows = [
    ['Distance', fmtMi(t.rtM), t.loop ? 'loop' : 'out & back'],
    ['Climb', g == null ? '…' : g.toLocaleString() + ' ft', 'total gain'],
    ['Difficulty', `<span style="color:${d === 'Hard' ? 'inherit' : COLORS[d]}">${d}</span>`, t.elev ? '' : 'estimated'],
    S.trip === 'day' ? ['Time', '~' + fmtHrs(hours(t)), 'moving time'] : ['Trip', `${nights(t)} night${nights(t) > 1 ? 's' : ''}`, 'at ~10 mi/day'],
    [`From ${esc((t.originLabel || 'start').split(',')[0])}`, fmtMi(t.distM), 'straight line'],
    t.elev ? ['High point', t.elev.hiFt.toLocaleString() + ' ft', ''] : null
  ].filter(Boolean);
  $('#dStats').innerHTML = rows.map(([k, v, s]) => `<div><dt>${k}</dt><dd>${v} ${s ? `<small>${s}</small>` : ''}</dd></div>`).join('');
}

function gearKey(t, trip) { return `hf:gear:${t.id}:${trip}`; }
function renderGear() {
  const t = S.sel; if (!t) return;
  const saved = store.get(gearKey(t, S.trip), { done: [], custom: [] });
  const items = gearList(t, S.trip).concat(saved.custom.map(c => ({ grp: 'My items', label: c.label, id: c.id, custom: true, note: '' })));
  const done = new Set(saved.done);
  const groups = GROUP_ORDER.filter(gname => items.some(i => i.grp === gname));
  $('#gearList').innerHTML = groups.map(gname => `<h4>${esc(gname)}</h4><ul>${items.filter(i => i.grp === gname).map(i => `
    <li><label><input type="checkbox" data-id="${esc(i.id)}" ${done.has(i.id) ? 'checked' : ''}><span>${esc(i.label)}${i.note ? `<small>${esc(i.note)}</small>` : ''}</span>${i.custom ? `<button type="button" class="rm" data-rm="${esc(i.id)}" aria-label="Remove ${esc(i.label)}">×</button>` : ''}</label></li>`).join('')}</ul>`).join('');
  const n = items.filter(i => done.has(i.id)).length;
  $('#gearProg').style.width = (items.length ? n / items.length * 100 : 0) + '%';
  $('#gearMeta').textContent = `${n} of ${items.length} packed · ${S.trip === 'day' ? `day hike, about ${fmtHrs(hours(t))} on trail` : `${nights(t)}-night backpacking trip`}. Checks are saved in this browser.`;
  S.gearItems = items; S.gearDone = done;
}

dlg.addEventListener('click', e => {
  if (e.target === dlg || e.target.closest('[data-close]')) { dlg.close(); return; }
  const sv = e.target.closest('[data-save]'); if (sv) { toggleSave(sv.dataset.save); return; }
  const ph = e.target.closest('[data-ph]'); if (ph) { const r = $('#phRow'); r.scrollBy({ left: +ph.dataset.ph * r.clientWidth * 0.8, behavior: 'smooth' }); return; }
  const lbo = e.target.closest('[data-lb]'); if (lbo) { openLightbox(+lbo.dataset.lb); return; }
  if (e.target.closest('[data-lbclose]') || e.target.id === 'lb') { closeLightbox(); return; }
  const lbs = e.target.closest('[data-lbstep]'); if (lbs) { openLightbox(S.lbIdx + +lbs.dataset.lbstep); return; }
  const cb = e.target.closest('[data-camp]');
  if (cb) { const m = S.campMarkers?.get(cb.dataset.camp); if (m && S.dMap) { if (!S.dMap.hasLayer(S.campLayer)) S.campLayer.addTo(S.dMap); S.dMap.setView(m.getLatLng(), 16); m.openPopup(); $('#dMap').scrollIntoView({ block: 'center' }); } return; }
  const lb = e.target.closest('[data-layer]');
  if (lb) { setDetailLayer(lb.dataset.layer); return; }
  const tb = e.target.closest('[data-trip]');
  if (tb) {
    S.trip = tb.dataset.trip;
    dlg.querySelectorAll('[data-trip]').forEach(b => b.setAttribute('aria-pressed', String(b === tb)));
    renderStats(); renderGear(); renderCamps(); return;
  }
  const rm = e.target.closest('[data-rm]');
  if (rm) {
    e.preventDefault();
    const k = gearKey(S.sel, S.trip), s = store.get(k, { done: [], custom: [] });
    s.custom = s.custom.filter(c => c.id !== rm.dataset.rm); s.done = s.done.filter(d => d !== rm.dataset.rm);
    store.set(k, s); renderGear(); return;
  }
  if (e.target.id === 'dlPng') downloadPng();
  else if (e.target.closest('#dlPng')) downloadPng();
  else if (e.target.closest('#dlGpx')) downloadGpx();
  else if (e.target.closest('#dlPrint')) printSheet();
});
dlg.addEventListener('change', e => {
  const cb = e.target.closest('#gearList input[type=checkbox]'); if (!cb) return;
  const k = gearKey(S.sel, S.trip), s = store.get(k, { done: [], custom: [] });
  const set = new Set(s.done); cb.checked ? set.add(cb.dataset.id) : set.delete(cb.dataset.id);
  s.done = [...set]; store.set(k, s); renderGear();
});
dlg.addEventListener('submit', e => {
  if (e.target.id !== 'addItem') return;
  e.preventDefault();
  const v = $('#addTxt').value.trim(); if (!v) return;
  const k = gearKey(S.sel, S.trip), s = store.get(k, { done: [], custom: [] });
  s.custom.push({ id: 'c-' + Date.now().toString(36), label: v.slice(0, 120) }); store.set(k, s);
  renderGear(); $('#addTxt').focus();
});
dlg.addEventListener('close', () => { if (S.dMap) { S.dMap.remove(); S.dMap = null; } S.sel = null; S.photos = []; });
dlg.addEventListener('cancel', e => { if (!$('#lb')?.hidden) { e.preventDefault(); closeLightbox(); } });
dlg.addEventListener('keydown', e => {
  if ($('#lb')?.hidden !== false) return;
  if (e.key === 'ArrowLeft') openLightbox(S.lbIdx - 1);
  else if (e.key === 'ArrowRight') openLightbox(S.lbIdx + 1);
});

/* ---------- photos (Wikimedia Commons, geotagged near the trail) ---------- */
const COMMONS = 'https://commons.wikimedia.org/w/api.php';
const photoCache = new Map();
const plain = h => h ? (new DOMParser().parseFromString(String(h), 'text/html').body.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 140) : '';
async function loadPhotos(t) {
  if (photoCache.has(t.id)) return photoCache.get(t.id);
  const main = t.lines[0].pts;
  const centers = [t.head, main[Math.floor(main.length / 2)], main[main.length - 1]].filter((p, i, a) => a.findIndex(q => hav(p, q) < 2500) === i);
  const base = { action: 'query', format: 'json', origin: '*', prop: 'imageinfo|coordinates', iiprop: 'url|extmetadata|size|mime', iiurlwidth: '900', iiextmetadatafilter: 'Artist|LicenseShortName|ObjectName' };
  const seen = new Map();
  const add = pages => { for (const p of Object.values(pages || {})) if (!seen.has(p.pageid)) seen.set(p.pageid, p); };
  const wc = t.tags?.wikimedia_commons;
  const jobs = centers.map(c => getJSON(COMMONS + '?' + new URLSearchParams({ ...base, generator: 'geosearch', ggsnamespace: '6', ggscoord: `${c[0].toFixed(5)}|${c[1].toFixed(5)}`, ggsradius: '6000', ggslimit: '50' })).then(r => add(r.query?.pages)));
  if (wc && /^File:/i.test(wc)) jobs.push(getJSON(COMMONS + '?' + new URLSearchParams({ ...base, titles: wc })).then(r => add(r.query?.pages)));
  const done = await Promise.allSettled(jobs);
  if (done.every(d => d.status === 'rejected')) throw new Error('photos');
  const BAD = /\b(map|maps|karte|logo|diagram|chart|locator|seal|flag|coat of arms|screenshot|document|scan|plaque text|aerial chart)\b/i;
  const pts = t.lines.flatMap(l => l.pts), step = Math.max(1, Math.floor(pts.length / 300));
  const out = [];
  for (const p of seen.values()) {
    const ii = p.imageinfo?.[0];
    if (!ii || !/jpeg|webp/.test(ii.mime || '') || BAD.test(p.title) || (ii.width || 0) < 500) continue;
    const c = p.coordinates?.[0];
    let off = Infinity;
    if (c) { for (let i = 0; i < pts.length; i += step) off = Math.min(off, hav([c.lat, c.lon], pts[i])); }
    else if (p.title === wc) off = 0; else continue;
    if (off > 5000) continue;
    const md = ii.extmetadata || {};
    out.push({
      src: ii.thumburl || ii.url,
      big: ii.thumburl && ii.width > 1800 ? ii.thumburl.replace(/\/\d+px-/, '/1600px-') : ii.url,
      page: ii.descriptionurl, title: plain(md.ObjectName?.value) || p.title.replace(/^File:/i, '').replace(/\.[a-z]+$/i, ''),
      artist: plain(md.Artist?.value), lic: plain(md.LicenseShortName?.value), offM: off
    });
  }
  const res = out.sort((a, b) => a.offM - b.offM).slice(0, 10);
  photoCache.set(t.id, res);
  return res;
}
async function renderPhotos(t) {
  let ph = null;
  try { ph = await loadPhotos(t); } catch { ph = null; }
  if (S.sel !== t) return;
  const q = encodeURIComponent(`${t.name} ${t.park || ''} ${stOf(t).name}`.replace(/\s+/g, ' '));
  const web = `<a href="https://www.google.com/search?tbm=isch&q=${q}" target="_blank" rel="noopener">search the web for photos</a>`;
  S.photos = ph || [];
  if (!S.photos.length) {
    $('#phRow').innerHTML = `<p class="note">${ph ? 'No photos were found near this trail on Wikimedia Commons.' : 'Photos could not be loaded right now.'} You can ${web}.</p>`;
    $('#phNote').textContent = ''; return;
  }
  $('#phRow').innerHTML = S.photos.map((p, i) => `<figure class="ph"><button type="button" data-lb="${i}" aria-label="Enlarge photo ${i + 1}: ${esc(p.title)}"><img src="${esc(p.src)}" alt="${esc(p.title)}" loading="lazy"></button><figcaption>${p.offM < 160 ? 'On the trail' : esc(fmtMi(p.offM)) + ' from trail'}${p.artist ? ' · ' + esc(p.artist) : ''}</figcaption></figure>`).join('');
  $('#phNote').innerHTML = `${S.photos.length} photo${S.photos.length > 1 ? 's' : ''} taken near this trail, from Wikimedia Commons, closest first. Some may show nearby views rather than the trail itself. Or ${web}.`;
}
function openLightbox(i) {
  const n = S.photos?.length || 0; if (!n) return;
  S.lbIdx = (i + n) % n; const p = S.photos[S.lbIdx];
  $('#lbImg').src = p.big; $('#lbImg').alt = p.title;
  $('#lbCap').innerHTML = `${esc(p.title)}${p.artist ? ' · ' + esc(p.artist) : ''}${p.lic ? ' · ' + esc(p.lic) : ''} · <a href="${esc(p.page)}" target="_blank" rel="noopener">Source</a> · ${S.lbIdx + 1} of ${n}`;
  const lb = $('#lb'); const wasHidden = lb.hidden; lb.hidden = false;
  if (wasHidden) { S.lbReturn = document.activeElement; lb.querySelector('.lbx').focus(); }
}
function closeLightbox() { const lb = $('#lb'); if (!lb || lb.hidden) return; lb.hidden = true; $('#lbImg').removeAttribute('src'); S.lbReturn?.focus?.(); }

/* ---------- campsites ---------- */
function renderCamps() {
  const t = S.sel, sec = $('#campSec'); if (!t || !sec) return;
  const back = S.trip === 'back';
  sec.hidden = !back;
  if (S.dMap && S.campLayer) { if (back) S.campLayer.addTo(S.dMap); else S.dMap.removeLayer(S.campLayer); }
  if (!back) return;
  const camps = t.camps || [], plan = campPlan(t), st = stOf(t);
  const rules = `Where dispersed camping is allowed, camp at least 200 ft (about 70 steps) from water, trails and other campers, and reuse existing sites. Rules vary by park: check the <a href="${esc(st.site)}" target="_blank" rel="noopener">${esc(st.name)} state parks site</a> for permits and reservations.`;
  if (!camps.length) {
    $('#campList').innerHTML = `<p class="gear-meta">No campsites, shelters or huts are mapped within half a mile of this trail. Many parks only allow camping in designated sites, so check before you plan an overnight here.</p><p class="note">${rules}</p>`;
    return;
  }
  const off = c => c.offM < 60 ? 'on the trail' : `${fmtMi(c.offM)} off trail`;
  const where = c => c.atM != null ? `mile ${mi(c.atM).toFixed(1)}` : '';
  $('#campList').innerHTML = `
    ${plan.length ? `<div class="plan"><h4>Suggested stops for ${nights(t)} night${nights(t) > 1 ? 's' : ''}</h4><ol>${plan.map(x => `<li><b>Night ${x.night}:</b> ${esc(campName(x.camp))} <span>${where(x.camp)}${Math.abs(x.camp.atM - x.targetM) > 3 * M_PER_MI ? ' · farther from an even split than ideal' : ''}</span></li>`).join('')}</ol></div>` : ''}
    <p class="gear-meta">${camps.length} place${camps.length > 1 ? 's' : ''} to camp within half a mile of the trail. Miles are from the trailhead along the main route. Tap one to see it on the map.</p>
    <ul class="clist">${camps.map(c => {
      const am = campAmenities(c);
      return `<li><button type="button" data-camp="${esc(c.id)}"><span class="tent">${TENT_SVG}</span><span><b>${esc(campName(c))}</b><small>${esc([c.tags.name ? CAMP_TYPES[c.kind] : '', where(c), off(c)].filter(Boolean).join(' · '))}</small>${am.length ? `<small class="amen">${esc(am.join(' · '))}</small>` : ''}</span></button>${c.tags.website && /^https?:\/\//.test(c.tags.website) ? `<a href="${esc(c.tags.website)}" target="_blank" rel="noopener">Website</a>` : ''}</li>`;
    }).join('')}</ul>
    <p class="note">${rules}</p>`;
}

function initDetailMap(t) {
  S.dMap = L.map('dMap', { zoomControl: true });
  S.dTiles = tileLayer(S.layer).addTo(S.dMap);
  L.control.scale({ imperial: true, metric: true }).addTo(S.dMap);
  const all = L.featureGroup().addTo(S.dMap);
  t.lines.forEach(l => {
    L.polyline(l.pts, { color: '#fff', weight: 9, opacity: .9, interactive: false }).addTo(all);
    L.polyline(l.pts, { color: ROUTE, weight: 5, interactive: false }).addTo(all);
  });
  mileMarks(t).forEach(([p, n]) => L.marker(p, { icon: L.divIcon({ className: '', html: `<div class="mile" style="width:22px;height:22px">${n}</div>`, iconSize: [22, 22] }), title: `Mile ${n}`, keyboard: false }).addTo(all));
  L.marker(t.head, { icon: L.divIcon({ className: '', html: '<div class="pin th" style="width:30px;height:30px">TH</div>', iconSize: [30, 30] }), title: 'Trailhead' })
    .bindPopup(`<b>Trailhead</b><br>${t.head[0].toFixed(5)}, ${t.head[1].toFixed(5)}`).addTo(S.dMap);
  S.campLayer = L.layerGroup(); S.campMarkers = new Map();
  (t.camps || []).forEach(c => {
    const am = campAmenities(c);
    const m = L.marker(c.p, { icon: L.divIcon({ className: '', html: TENT_SVG, iconSize: [26, 24], iconAnchor: [13, 22], popupAnchor: [0, -20] }), title: campName(c) })
      .bindPopup(`<b>${esc(campName(c))}</b><br>${esc(CAMP_TYPES[c.kind])}${c.atM != null ? ' · mile ' + mi(c.atM).toFixed(1) : ''}${am.length ? '<br>' + esc(am.join(' · ')) : ''}<br>${c.p[0].toFixed(5)}, ${c.p[1].toFixed(5)}`);
    m.addTo(S.campLayer); S.campMarkers.set(c.id, m);
  });
  if (S.trip === 'back') S.campLayer.addTo(S.dMap);
  setTimeout(() => { S.dMap.invalidateSize(); S.dMap.fitBounds(t.bbox, { padding: [30, 30] }); }, 30);
}
function setDetailLayer(k) {
  S.layer = k; store.set('hf:layer', k);
  dlg.querySelectorAll('[data-layer]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.layer === k)));
  if (S.dMap) { S.dMap.removeLayer(S.dTiles); S.dTiles = tileLayer(k).addTo(S.dMap); }
}

function mileMarks(t) {
  const main = t.lines[0].pts, total = t.lines[0].len;
  const step = mi(total) > 40 ? 5 : mi(total) > 15 ? 2 : 1;
  const out = []; let acc = 0, next = step * M_PER_MI;
  for (let i = 1; i < main.length; i++) {
    const d = hav(main[i - 1], main[i]);
    while (acc + d >= next) {
      const f = (next - acc) / d, a = main[i - 1], b = main[i];
      out.push([[a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], Math.round(next / M_PER_MI)]);
      next += step * M_PER_MI;
    }
    acc += d;
  }
  return out;
}

async function loadDetailElev(t) {
  if (t.profile) return;
  try {
    const parts = sampleTrail(t, 100);
    const e = await elevFor(parts.flatMap(p => p.pts));
    t.profile = applyElev(t, parts, e);
    updateSaved(t.id, x => { x.trail.elev = t.elev; });
    if (S.sel === t) { renderStats(); renderGear(); drawProfile(); }
    render(false);
  } catch {
    if (S.sel === t) $('#profCap').textContent = 'Elevation profile unavailable right now';
  }
}

function drawProfile() {
  const svg = $('#prof'), t = S.sel; if (!svg || !t) return;
  const W = svg.clientWidth || 600, H = 150, p = { l: 44, r: 8, t: 10, b: 22 };
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  if (!t.profile) { svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle">Loading elevation…</text>`; return; }
  const pr = t.profile, maxD = pr[pr.length - 1][0] || 1;
  const es = pr.map(q => q[1] * FT_PER_M), lo = Math.min(...es), hi = Math.max(...es), span = Math.max(50, hi - lo);
  const x = d => p.l + d / maxD * (W - p.l - p.r), y = e => p.t + (1 - (e - lo) / span) * (H - p.t - p.b);
  const pts = pr.map((q, i) => `${x(q[0]).toFixed(1)},${y(es[i]).toFixed(1)}`).join(' ');
  const ticks = [lo, lo + span / 2, lo + span].map(v => `<text x="${p.l - 6}" y="${y(v) + 4}" text-anchor="end">${Math.round(v).toLocaleString()}′</text>`).join('');
  const miTicks = []; const stepMi = mi(maxD) > 10 ? 5 : mi(maxD) > 4 ? 2 : 1;
  for (let m = 0; m <= mi(maxD) + 1e-9; m += stepMi) miTicks.push(`<text x="${x(m * M_PER_MI)}" y="${H - 6}" text-anchor="middle">${m} mi</text>`);
  svg.innerHTML = `<polygon points="${x(0)},${H - p.b} ${pts} ${x(maxD)},${H - p.b}" fill="${ROUTE}" fill-opacity=".15"/><polyline points="${pts}" fill="none" stroke="${ROUTE}" stroke-width="2"/>${ticks}${miTicks.join('')}`;
  $('#profCap').textContent = `Elevation profile${t.lines.length > 1 ? ' (main route)' : ''} · ${t.elev.loFt.toLocaleString()}–${t.elev.hiFt.toLocaleString()} ft`;
}
const profRO = new ResizeObserver(() => drawProfile());
profRO.observe(dlg);

/* ================= downloads ================= */
function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

function downloadGpx() {
  const t = S.sel; if (!t) return;
  const x = s => esc(s);
  const segs = t.lines.map(l => `<trkseg>${l.pts.map(p => `<trkpt lat="${p[0].toFixed(6)}" lon="${p[1].toFixed(6)}"/>`).join('')}</trkseg>`).join('\n');
  const miles = mileMarks(t).map(([p, n]) => `<wpt lat="${p[0].toFixed(6)}" lon="${p[1].toFixed(6)}"><name>Mile ${n}</name></wpt>`).join('\n');
  const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Switchback trail finder" xmlns="http://www.topografix.com/GPX/1/1">
<metadata><name>${x(t.name)}</name><desc>${x((t.park ? t.park + ', ' : '') + stOf(t).name)}. Data © OpenStreetMap contributors.</desc></metadata>
<wpt lat="${t.head[0].toFixed(6)}" lon="${t.head[1].toFixed(6)}"><name>Trailhead</name></wpt>
${(t.camps || []).map(c => `<wpt lat="${c.p[0].toFixed(6)}" lon="${c.p[1].toFixed(6)}"><name>${x(campName(c))}</name><desc>${x(CAMP_TYPES[c.kind])}</desc><sym>Campground</sym></wpt>`).join('\n')}
${miles}
<trk><name>${x(t.name)}</name><src>OpenStreetMap ${x(t.osm)}</src>
${segs}
</trk>
</gpx>`;
  saveBlob(new Blob([gpx], { type: 'application/gpx+xml' }), slug(t.name) + '.gpx');
  $('#dlMsg').textContent = 'GPX saved. Import it into your GPS app and download offline maps before you leave signal.';
}

const project = (lat, lon, z) => {
  const s = 256 * 2 ** z, sin = Math.sin(lat * Math.PI / 180);
  return [(lon + 180) / 360 * s, (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * s];
};
const loadImg = src => new Promise((res, rej) => {
  const i = new Image(); i.crossOrigin = 'anonymous';
  i.onload = () => res(i); i.onerror = () => rej(new Error('tile')); i.src = src;
});
function tileUrl(key, z, x, y) {
  const c = LAYERS[key], s = c.sub ? c.sub[(x + y) % c.sub.length] : '';
  return c.url.replace('{s}', s).replace('{z}', z).replace('{x}', x).replace('{y}', y);
}

async function renderMapCanvas(t, key) {
  await document.fonts?.ready;
  const [[minLat, minLon], [maxLat, maxLon]] = t.bbox;
  const a = project(maxLat, minLon, 0), b = project(minLat, maxLon, 0);
  const land = (b[0] - a[0]) > (b[1] - a[1]) * 1.15;
  const W = land ? 2400 : 1800, H = land ? 1800 : 2400, TOP = 230, BOT = 150, MH = H - TOP - BOT, PAD = 90;
  const c = LAYERS[key];
  let z = Math.min(c.max, 16);
  for (; z > 3; z--) {
    const p1 = project(maxLat, minLon, z), p2 = project(minLat, maxLon, z);
    if (p2[0] - p1[0] <= W - 2 * PAD && p2[1] - p1[1] <= MH - 2 * PAD) break;
  }
  const p1 = project(maxLat, minLon, z), p2 = project(minLat, maxLon, z);
  const ox = (p1[0] + p2[0]) / 2 - W / 2, oy = (p1[1] + p2[1]) / 2 - MH / 2;
  const n = 2 ** z, jobs = [];
  for (let tx = Math.floor(ox / 256); tx <= Math.floor((ox + W) / 256); tx++) {
    for (let ty = Math.floor(oy / 256); ty <= Math.floor((oy + MH) / 256); ty++) {
      if (ty < 0 || ty >= n) continue;
      const wx = ((tx % n) + n) % n;
      jobs.push(loadImg(tileUrl(key, z, wx, ty)).then(img => ({ img, tx, ty })));
    }
  }
  const results = await Promise.allSettled(jobs);
  const failed = results.filter(r => r.status === 'rejected').length;
  if (failed > results.length * 0.2) throw new Error('tiles');

  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  g.save(); g.beginPath(); g.rect(0, TOP, W, MH); g.clip();
  g.fillStyle = '#e9ecef'; g.fillRect(0, TOP, W, MH);
  for (const r of results) if (r.status === 'fulfilled') g.drawImage(r.value.img, r.value.tx * 256 - ox, TOP + r.value.ty * 256 - oy);
  const P = p => { const q = project(p[0], p[1], z); return [q[0] - ox, TOP + q[1] - oy]; };
  g.lineJoin = 'round'; g.lineCap = 'round';
  for (const [w, col] of [[14, 'rgba(255,255,255,.95)'], [7, ROUTE]]) {
    g.strokeStyle = col; g.lineWidth = w;
    for (const l of t.lines) { g.beginPath(); l.pts.forEach((p, i) => { const [x, y] = P(p); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke(); }
  }
  g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const [p, num] of mileMarks(t)) {
    const [x, y] = P(p);
    g.beginPath(); g.arc(x, y, 19, 0, 7); g.fillStyle = '#fff'; g.fill(); g.lineWidth = 4; g.strokeStyle = ROUTE; g.stroke();
    g.fillStyle = ROUTE; g.font = '700 20px Inter, sans-serif'; g.fillText(num, x, y + 1);
  }
  { const [x, y] = P(t.head);
    g.beginPath(); g.arc(x, y, 26, 0, 7); g.fillStyle = '#2b8a3e'; g.fill(); g.lineWidth = 5; g.strokeStyle = '#fff'; g.stroke();
    g.fillStyle = '#fff'; g.font = '700 20px Inter, sans-serif'; g.fillText('TH', x, y + 1); }
  for (const cp of t.camps || []) {
    const [x, y] = P(cp.p);
    g.beginPath(); g.moveTo(x, y - 22); g.lineTo(x + 20, y + 14); g.lineTo(x - 20, y + 14); g.closePath();
    g.fillStyle = '#e8742a'; g.fill(); g.lineWidth = 4; g.strokeStyle = '#fff'; g.stroke();
    g.beginPath(); g.moveTo(x, y - 4); g.lineTo(x + 7, y + 14); g.lineTo(x - 7, y + 14); g.closePath(); g.fillStyle = '#fff'; g.fill();
  }
  // north arrow
  { const x = W - 80, y = TOP + 90;
    g.fillStyle = 'rgba(255,255,255,.9)'; g.beginPath(); g.arc(x, y, 52, 0, 7); g.fill();
    g.fillStyle = '#17211b'; g.beginPath(); g.moveTo(x, y - 40); g.lineTo(x + 20, y + 22); g.lineTo(x, y + 10); g.lineTo(x - 20, y + 22); g.closePath(); g.fill();
    g.font = '700 22px Inter, sans-serif'; g.fillText('N', x, y + 36); }
  // scale bar
  { const mpp = 156543.03392 * Math.cos(((minLat + maxLat) / 2) * Math.PI / 180) / n;
    const nice = [0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 50].find(v => v * M_PER_MI / mpp >= 260) || 50;
    const px = nice * M_PER_MI / mpp, x = 40, y = TOP + MH - 50;
    g.fillStyle = 'rgba(255,255,255,.9)'; g.fillRect(x - 16, y - 46, px + 120, 80);
    for (let i = 0; i < 4; i++) { g.fillStyle = i % 2 ? '#fff' : '#17211b'; g.fillRect(x + i * px / 4, y, px / 4, 12); }
    g.strokeStyle = '#17211b'; g.lineWidth = 2; g.strokeRect(x, y, px, 12);
    g.fillStyle = '#17211b'; g.font = '600 20px Inter, sans-serif'; g.textAlign = 'left';
    g.fillText('0', x - 4, y - 18); g.fillText(`${nice} mi`, x + px - 10, y - 18);
    const km = nice * 1.609344; g.font = '400 16px Inter, sans-serif'; g.fillText(`(${km < 1 ? km.toFixed(2) : km.toFixed(1)} km)`, x + px + 34, y - 18); }
  g.restore();
  // title band
  g.fillStyle = '#1f3b2d'; g.fillRect(0, 0, W, TOP);
  g.fillStyle = '#e8742a'; g.fillRect(0, TOP - 8, W, 8);
  g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.fillStyle = '#fff';
  g.font = `700 ${t.name.length > 34 ? 60 : 76}px "Barlow Condensed", "Arial Narrow", sans-serif`;
  g.fillText(t.name, 50, 100, W - 100);
  g.fillStyle = '#cfdcd3'; g.font = '500 28px Inter, sans-serif';
  g.fillText([t.park, stOf(t).name].filter(Boolean).join(' · '), 50, 146, W - 100);
  const gft = gainFt(t);
  const facts = [`${fmtMi(t.rtM)} ${t.loop ? 'loop' : 'round trip'}`, gft != null ? `${gft.toLocaleString()} ft climb` : null, difficulty(t), `~${fmtHrs(hours(t))} hiking`, t.elev ? `high point ${t.elev.hiFt.toLocaleString()} ft` : null].filter(Boolean).join('   ·   ');
  g.fillStyle = '#fff'; g.font = '600 28px Inter, sans-serif'; g.fillText(facts, 50, 196, W - 100);
  // footer
  const fy = TOP + MH;
  g.fillStyle = '#fff'; g.fillRect(0, fy, W, BOT);
  g.fillStyle = '#17211b'; g.font = '600 22px Inter, sans-serif';
  g.fillText(`Trailhead: ${t.head[0].toFixed(5)}, ${t.head[1].toFixed(5)}    Numbered circles = miles from trailhead${(t.camps || []).length ? '    Orange tents = campsites' : ''}    Emergency: 911`, 40, fy + 44, W - 80);
  g.fillStyle = '#5a665e'; g.font = '400 18px Inter, sans-serif';
  g.fillText(`${c.plain}. Made ${new Date().toLocaleDateString()} with Switchback. Estimates only: confirm closures, permits and conditions at ${stOf(t).site}`, 40, fy + 86, W - 80);
  g.fillText('Carry a compass and know how to use it. Trails may be rerouted since this map was made.', 40, fy + 116, W - 80);
  return cv;
}

async function mapCanvas(t) {
  const order = [S.layer, ...['topo', 'streets'].filter(k => k !== S.layer)];
  for (const k of order) {
    try { return { cv: await renderMapCanvas(t, k), key: k }; } catch { /* try the next tile source */ }
  }
  throw new Error('Map tiles could not be loaded. Check your connection and try again.');
}

async function downloadPng() {
  const t = S.sel; if (!t) return;
  const msg = $('#dlMsg'); msg.textContent = 'Drawing your map…';
  try {
    const { cv, key } = await mapCanvas(t);
    cv.toBlob(b => {
      if (!b) { msg.textContent = 'Could not create the image.'; return; }
      saveBlob(b, slug(t.name) + '-map.png');
      msg.textContent = `Map saved${key !== S.layer ? ` (using ${LAYERS[key].name} tiles)` : ''}. Save it to your phone's photos so it works without signal, or print it.`;
    }, 'image/png');
  } catch (e) { msg.textContent = e.message; }
}

async function printSheet() {
  const t = S.sel; if (!t) return;
  const msg = $('#dlMsg'); msg.textContent = 'Preparing the trail sheet…';
  try {
    const { cv } = await mapCanvas(t);
    const items = S.gearItems || [];
    const groups = GROUP_ORDER.filter(g => items.some(i => i.grp === g));
    $('#printSheet').innerHTML = `<img alt="Map of ${esc(t.name)}" src="${cv.toDataURL('image/png')}">
      <h2>${esc(t.name)}: ${S.trip === 'day' ? 'day hike' : 'backpacking'} packing list</h2>
      <p>${esc([t.park, stOf(t).name].filter(Boolean).join(', '))} · ${fmtMi(t.rtM)} ${t.loop ? 'loop' : 'round trip'} · ${difficulty(t)} · Trailhead ${t.head[0].toFixed(5)}, ${t.head[1].toFixed(5)}</p>
      <div class="cols">${groups.map(g => `<h4>${esc(g)}</h4><ul>${items.filter(i => i.grp === g).map(i => `<li>${esc(i.label)}</li>`).join('')}</ul>`).join('')}</div>
      ${S.trip === 'back' && (t.camps || []).length ? `<h4>Campsites near the trail</h4><ul>${t.camps.map(c => `<li>${esc(campName(c))}${c.atM != null ? ' (mile ' + mi(c.atM).toFixed(1) + ')' : ''}: ${c.p[0].toFixed(5)}, ${c.p[1].toFixed(5)}</li>`).join('')}</ul>` : ''}
      <p>Official info: ${esc(stOf(t).site)}</p>`;
    msg.textContent = '';
    const img = $('#printSheet img');
    await (img.decode ? img.decode().catch(() => {}) : Promise.resolve());
    window.print();
  } catch (e) { msg.textContent = e.message; }
}

syncSaved();

}
