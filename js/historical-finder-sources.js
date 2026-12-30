/* „Alte hărți / Other maps” — search engine of the Historical Map Finder.
 * Area search over Allmaps, ArcGIS Online, Map Warper, SLUB, USGS, IGN,
 * swisstopo, a built-in national catalogue and a tile/WMS service list.
 * No UI here: js/historical-finder.js drives it. See HISTORICAL_FINDER.md. */
(function (root) {
    'use strict';
    root.DLFinderEngine = function (env) {
        const L = root.L;
        const DATA = env.data;

const ALLMAPS = 'https://annotations.allmaps.org/maps.geojson';
const USGS = 'https://historical1.arcgis.com/arcgis/rest/services/USA_Historical_Topographic_Maps/ImageServer';
const IGN = 'https://data.geopf.fr/wmts';

// ---------- geometry helpers ----------
const kmPerDeg = lat => [111.32 * Math.cos(lat * Math.PI / 180), 110.57];
function distance(geom, c) {        // km from the point to a footprint; 0 inside
  const [kx, ky] = kmPerDeg(c.lat);
  const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
  let best = Infinity, inside = false;
  for (const poly of polys) for (const ring of poly) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const ax = (ring[j][0] - c.lng) * kx, ay = (ring[j][1] - c.lat) * ky;
      const bx = (ring[i][0] - c.lng) * kx, by = (ring[i][1] - c.lat) * ky;
      const dx = bx - ax, dy = by - ay;
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
      if ((ay > 0) !== (by > 0) && ax - ay * dx / dy > 0) inside = !inside;
    }
  }
  return inside ? 0 : best;
}
const boxGeom = b => ({type: 'Polygon', coordinates: [[[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]]});
const boxesMeet = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
const inBox = (b, c) => c.lng >= b[0] && c.lng <= b[2] && c.lat >= b[1] && c.lat <= b[3];
const areaBox = (c, km) => { const [kx, ky] = kmPerDeg(c.lat); return [c.lng - km / kx, c.lat - km / ky, c.lng + km / kx, c.lat + km / ky]; };
const spanKm = g => { const b = L.geoJSON(g).getBounds(); return b.getSouthWest().distanceTo(b.getNorthEast()) / 1000; };
const mercator = (lng, lat) => [lng * 20037508.34 / 180, Math.log(Math.tan((90 + lat) * Math.PI / 360)) / Math.PI * 20037508.34];
const tileAt = (c, z) => { const n = 2 ** z, r = c.lat * Math.PI / 180;
  return [Math.floor((c.lng + 180) / 360 * n), Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n)]; };
const yearOf = t => { const m = /\b(1[4-9]\d\d|20[0-2]\d)\b/.exec(t || ''); return m ? +m[1] : null; };
const cleanTitle = t => String(t || '').replace(/^File:/, '').replace(/\.(jpe?g|png|tiff?|gif)$/i, '').replace(/_/g, ' ');
const text = label => label ? Object.values(label).flat()[0] : '';
const getJson = async (url, init) => { const r = await fetch(url, init); if (!r.ok) throw new Error(r.status + ''); return r.json(); };

// ---------- tile previews and layers ----------
const bboxUrl = (tpl, b) => tpl.replace('{bbox-epsg-3857}', b.join(','));
function tilePreview(spec, c, km) {
  const zmax = Math.min(spec.maxzoom, spec.previewZoom || 14), zp = Math.max(zmax, Math.min(spec.minzoom || 0, spec.maxzoom));
  if (spec.type === 'bbox') {
    const [x, y] = mercator(c.lng, c.lat), h = Math.max(km, 1) * 1000 * 0.9;
    return bboxUrl(spec.url, [x - h, y - h, x + h, y + h]);
  }
  const z = zp, [x, y] = tileAt(c, z), yy = spec.tms ? 2 ** z - 1 - y : y;
  return spec.url.replace('{z}', z).replace('{x}', x).replace('{y}', yy);
}
// An image that errors, or is one flat colour, means the service has nothing here
function probe(url) {
  return new Promise(resolve => {
    const img = new Image(); img.crossOrigin = 'anonymous';
    img.onerror = () => resolve(false);
    img.onload = () => {
      try {
        const cv = document.createElement('canvas'); cv.width = cv.height = 16;
        const g = cv.getContext('2d'); g.drawImage(img, 0, 0, 16, 16);
        const d = g.getImageData(0, 0, 16, 16).data; let flat = true;
        for (let i = 4; i < d.length; i += 4) if (Math.abs(d[i] - d[0]) + Math.abs(d[i + 1] - d[1]) + Math.abs(d[i + 2] - d[2]) > 6 || d[i + 3] !== d[3]) { flat = false; break; }
        resolve(!flat);
      } catch { resolve(true); }       // no CORS: cannot read pixels, so keep it
    };
    img.src = url;
  });
}
// Tiles that finish after their layer was removed must not touch the map
const SafeLayer = L.TileLayer.extend({ _tileReady(c, err, tile) { if (this._map) return L.TileLayer.prototype._tileReady.call(this, c, err, tile); } });
const BboxLayer = SafeLayer.extend({ getTileUrl(c) {
  const s = 40075016.686 / 2 ** this._getZoomForUrl(), x0 = -20037508.34 + c.x * s, y1 = 20037508.34 - c.y * s;
  return this._url.replace('{bbox-epsg-3857}', [x0, y1 - s, x0 + s, y1].join(','));
}});
function makeTileLayer(spec) {
  const o = {tileSize: spec.tileSize || 256, zoomOffset: spec.tileSize === 512 ? -1 : 0, maxNativeZoom: spec.maxzoom, maxZoom: 22, opacity: env.opacity(), pane: env.pane, attribution: spec.credit || '', tms: !!spec.tms,
    updateWhenIdle: !!spec.slow, keepBuffer: spec.slow ? 1 : 2,
    bounds: spec.bounds ? L.latLngBounds([spec.bounds[1], spec.bounds[0]], [spec.bounds[3], spec.bounds[2]]) : undefined};
  return spec.type === 'bbox' ? new BboxLayer(spec.url, o) : new SafeLayer(spec.url, o);
}

// ---------- sources: each calls add(item) as soon as it has a map ----------
// item: {title, year, thumb, geom (GeoJSON footprint), sort, kind: 'allmaps'|'tiles', url|spec, wide}
const geomBox = g => { const b = L.geoJSON(g).getBounds(); return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]; };
function allmapsItem(f) {
  const p = f.properties ?? {}, url = p.id || p._allmaps?.id;
  if (!url || !f.geometry) return null;
  const res = p.resource, canvas = res?.partOf?.[0], km2 = spanKm(f.geometry), a = p._allmaps ?? {};
  const thumbs = a.image?.thumbnail ?? [], th = thumbs.find(t => t.width >= 150) ?? thumbs.at(-1);
  let domain; try { domain = new URL(res.id).hostname; } catch {}
  return {kind: 'allmaps', url, geom: f.geometry, bbox: geomBox(f.geometry), sort: km2, wide: km2 > 1500,
    title: text(canvas?.partOf?.[0]?.label) || text(canvas?.label) || 'Untitled map',
    year: a.year ?? yearOf(text(canvas?.label)), credit: res?.provider,
    manifestUri: canvas?.partOf?.[0]?.id, manifestLabel: text(canvas?.partOf?.[0]?.label),
    domain, imageId: res?.id, width: res?.width, height: res?.height, scale: a.scale, area: a.area,
    thumb: th?.id ?? (res?.id ? `${res.id}/full/160,/0/default.jpg` : null)};
}
// Institutions listed in their own group instead of the general Allmaps one (exact IIIF image-server host name)
const INSTITUTIONS = {
  loc: {domain: 'tile.loc.gov', name: 'Library of Congress (maps georeferenced in Allmaps)'},
  rumsey: {domain: 'www.davidrumsey.com', name: 'David Rumsey Map Collection (maps georeferenced in Allmaps)'},
};
// Rumsey's own catalog (LUNA) knows each map's date; one call answers for up to 50 maps, and it is open to browsers
const RUMSEY_ID = /RUMSEY~\d+~\d+~\d+~\d+/;
async function rumseyDates(list, id) {
  const byId = new Map(list.map(x => [x.imageId?.match(RUMSEY_ID)?.[0], x]).filter(([k]) => k)), ids = [...byId.keys()];
  const pick = v => Array.isArray(v) ? String(v[0] ?? '') : typeof v === 'string' ? v : '';
  for (let i = 0; i < ids.length && id === env.run(); i += 50) {
    const batch = ids.slice(i, i + 50);
    for (let attempt = 0; attempt < 3 && id === env.run(); attempt++) {
      const res = await fetch(`https://www.davidrumsey.com/luna/servlet/as/fetchMediaSearch?mid=${batch.join(',')}&fullData=true&bs=${batch.length}`);
      if (res.status === 429 || res.status >= 500) { await new Promise(r => setTimeout(r, 2000 * (attempt + 1))); continue; }   // they allow only a few quick calls
      if (!res.ok) break;
      for (const r of await res.json()) {
        const x = byId.get(r.id); if (!x) continue;
        let a = {}; try { a = typeof r.attributes === 'string' ? JSON.parse(r.attributes) : r.attributes ?? {}; } catch {}
        const y = yearOf(pick(a.date)) || yearOf(pick(a.pub_date));
        if (y) { x.year = y; x.metaText = [y, x.sourceName].filter(Boolean).join(' · '); setMeta(x, ''); }
      }
      break;
    }
  }
}
// Allmaps results from these image servers get a group per institution (a partner of Old Maps Online or similar)
const HOST_NAMES = {
  'iiif.nypl.org': 'New York Public Library', 'ids.lib.harvard.edu': 'Harvard Library', 'iiif.lib.harvard.edu': 'Harvard Library',
  'iiif.digitalcommonwealth.org': 'Leventhal Map Center, Boston Public Library', 'api.bl.uk': 'The British Library',
  'www.e-rara.ch': 'e-rara (ETH-Bibliothek, Zentralbibliothek Zürich, University Library Bern)', 'uurl.kbr.be': 'Royal Library of Belgium (KBR)',
  'digitalcollections.universiteitleiden.nl': 'Leiden University Libraries', 'deriv.nls.uk': 'National Library of Scotland (scanned maps)',
  'gallica.bnf.fr': 'Bibliothèque nationale de France (Gallica)', 'stacks.stanford.edu': 'Stanford Libraries',
  'kramerius.mzk.cz': 'Moravian Library, Brno (Moll map collection)', 'iiif.library.ethz.ch': 'ETH-Bibliothek, Zürich',
};
const SPLIT_DOMAINS = new Set(Object.values(INSTITUTIONS).map(i => i.domain));
async function srcAllmaps(c, km, id, add, domain) {
  const box = areaBox(c, km), q = [box[1], box[0], box[3], box[2]].join(',');
  const queue = [[1, 1e15]], seen = new Set(), dom = domain ? `&imageServiceDomain=${domain}` : '';
  let requests = 0, incomplete = false;
  // The API returns at most 50 maps per query, so full answers are split by map size
  const worker = async () => {
    while (queue.length && requests < 80 && id === env.run()) {
      const [lo, hi] = queue.shift(); requests++;
      const {features} = await getJson(`${ALLMAPS}?intersects=${q}&minarea=${lo}&maxarea=${hi}${dom}&limit=50`);
      for (const f of features) {
        const x = allmapsItem(f);
        if (!x || seen.has(x.url) || distance(f.geometry, c) > km) continue;
        if (!domain && SPLIT_DOMAINS.has(x.domain)) continue;   // shown in that institution's own group
        seen.add(x.url); add(x);
      }
      if (features.length >= 50) { if (hi / lo > 1.001) queue.push([lo, Math.sqrt(lo * hi)], [Math.sqrt(lo * hi), hi]); else incomplete = true; }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return incomplete || queue.length ? 'some may be missing' : '';
}
async function srcWarper(host, name, c, km, id, add) {
  const q = areaBox(c, km).map(v => v.toFixed(5)).join(',');
  const page = n => getJson(`${host}/api/v1/maps?bbox=${q}&operation=intersect&sort_key=status&sort_order=desc&show_warped=1&per_page=100&page=${n}`);
  const first = await page(1), pages = Math.min(3, +first.meta?.total_pages || 1);
  const handle = d => { for (const r of d.data ?? []) {
    const a = r.attributes ?? {}, b = String(a.bbox ?? '').split(',').map(Number);
    if ((a.status && a.status !== 'warped') || b.length !== 4 || b.some(v => !Number.isFinite(v)) || b[0] < -182 || b[2] > 182 || b[1] < -91 || b[3] > 91 || !(b[2] > b[0] && b[3] > b[1])) continue;
    const geom = boxGeom(b); if (distance(geom, c) > km) continue;
    const t = a.thumb_url || r.links?.thumb; let thumb = null;
    try { thumb = t ? new URL(t, host).href : null; } catch {}
    const km2 = spanKm(geom);
    add({kind: 'tiles', geom, bounds: b, sort: km2, wide: km2 > 1500, title: cleanTitle(a.title || r.id), year: yearOf(a.date_depicted) || yearOf(a.title),
      thumb, credit: name, spec: {url: `${host}/maps/tile/${r.id}/{z}/{x}/{y}.png`, type: 'xyz', maxzoom: 19, bounds: b, credit: name, slow: true,
        fallback: {url: `${host}/maps/wms/${r.id}?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=image&STYLES=&SRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=512&HEIGHT=512&FORMAT=image/png&TRANSPARENT=true`,
          type: 'bbox', tileSize: 512, maxzoom: 19, bounds: b, credit: name, slow: true}}});
  } };
  handle(first);
  for (let n = 2; n <= pages && id === env.run(); n++) handle(await page(n).catch(() => ({})));
  return '';
}
async function srcSlub(c, km, id, add) {
  const b = areaBox(c, km);
  const d = await getJson('https://search.kartenforum.slub-dresden.de/vk20/_search', {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({size: 150, query: {bool: {filter: [{term: {has_georeference: true}},
      {geo_shape: {geometry: {shape: {type: 'envelope', coordinates: [[b[0], b[3]], [b[2], b[1]]]}, relation: 'intersects'}}}]}}})});
  for (const h of d.hits?.hits ?? []) {
    const p = h._source ?? {}, tms = p.tms_urls?.[0], when = p.time_published ?? p.time_period_start;
    if (!tms || !p.geometry || distance(p.geometry, c) > km) continue;
    const km2 = spanKm(p.geometry);
    add({kind: 'tiles', geom: p.geometry, sort: km2, wide: km2 > 1500, title: String(p.title_long ?? p.title ?? p.map_id).replace(/\s+/g, ' ').slice(0, 120),
      year: yearOf(when), thumb: p.thumb_url || null, spec: {url: `${tms}/{z}/{x}/{y}.png`, type: 'xyz', tms: true, maxzoom: 18, credit: 'SLUB Dresden, Virtuelles Kartenforum'}});
  }
  return '';
}
async function srcUsgs(c, km, id, add) {
  const q = new URLSearchParams({where: 'Category=1', geometry: `${c.lng.toFixed(5)},${c.lat.toFixed(5)}`, geometryType: 'esriGeometryPoint', inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects', outFields: 'OBJECTID,Map_Name,Date_On_Map,Imprint_Year,Map_Scale', returnGeometry: 'true', outSR: '4326', resultRecordCount: '300', f: 'json'});
  const d = await getJson(`${USGS}/query?${q}`);
  for (const f of d.features ?? []) {
    const a = f.attributes, year = +a.Imprint_Year || +a.Date_On_Map;
    const pts = (f.geometry?.rings ?? []).flat(); if (!year || year < 1800 || !pts.length) continue;
    const b = [Math.min(...pts.map(p => p[0])), Math.min(...pts.map(p => p[1])), Math.max(...pts.map(p => p[0])), Math.max(...pts.map(p => p[1]))];
    const mosaic = encodeURIComponent(JSON.stringify({mosaicMethod: 'esriMosaicLockRaster', lockRasterIds: [a.OBJECTID]}));
    const url = `${USGS}/exportImage?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=256,256&format=png&transparent=true&mosaicRule=${mosaic}&f=image`;
    add({kind: 'tiles', geom: boxGeom(b), bounds: b, sort: year, title: `${a.Map_Name}${a.Map_Scale ? ' 1:' + (+a.Map_Scale).toLocaleString('en-US') : ''}`, year,
      thumb: `${USGS}/exportImage?bbox=${b.join(',')}&bboxSR=4326&imageSR=4326&size=160,160&format=png&mosaicRule=${mosaic}&f=image`,
      spec: {url, type: 'bbox', maxzoom: 17, bounds: b, credit: 'U.S. Geological Survey'}});
  }
  return '';
}
let ignIndex;
async function srcIgn(c, km, id, add) {
  ignIndex ??= fetch(`${IGN}?SERVICE=WMTS&REQUEST=GetCapabilities`).then(async r => {
    if (!r.ok) throw new Error(r.status + '');
    const doc = new DOMParser().parseFromString(await r.text(), 'application/xml'), out = [];
    for (const l of doc.getElementsByTagName('Layer')) {
      const lid = l.getElementsByTagName('ows:Identifier')[0]?.textContent ?? '';
      if (!/^GEOGRAPHICALGRIDSYSTEMS\.|CASSINI/.test(lid) || /IRC|PLANIGN|\.MAPS$|MAPS\.(BDUNI|OVERVIEW)|SCAN-EXPRESS|SCAN(25|100|OACI|REG)/i.test(lid)) continue;
      const title = l.getElementsByTagName('ows:Title')[0]?.textContent ?? lid, m = /\b(1[5-9]\d\d|20\d\d)(?:\s*[-–]\s*(1[5-9]\d\d|20\d\d))?/.exec(`${title} ${lid}`);
      const year = m ? +m[1] : /CASSINI/.test(lid) ? 1756 : null;
      const lo = l.getElementsByTagName('ows:LowerCorner')[0]?.textContent?.split(/\s+/).map(Number), hi = l.getElementsByTagName('ows:UpperCorner')[0]?.textContent?.split(/\s+/).map(Number);
      if (!year || !lo || !hi) continue;
      const tms = l.getElementsByTagName('TileMatrixSet')[0]?.textContent ?? 'PM', z = /_(\d+)_(\d+)$/.exec(tms);
      out.push({id: lid, title, year, bbox: [lo[0], lo[1], hi[0], hi[1]], format: l.getElementsByTagName('Format')[0]?.textContent ?? 'image/jpeg',
        style: l.getElementsByTagName('Style')[0]?.getElementsByTagName('ows:Identifier')[0]?.textContent ?? 'normal', tms, maxzoom: z ? +z[2] : 18});
    }
    return out;
  });
  for (const l of (await ignIndex).filter(l => inBox(l.bbox, c))) {
    const url = `${IGN}?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${encodeURIComponent(l.id)}&STYLE=${encodeURIComponent(l.style)}&FORMAT=${encodeURIComponent(l.format)}&TILEMATRIXSET=${encodeURIComponent(l.tms)}&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}`;
    add({kind: 'tiles', geom: boxGeom(l.bbox), bounds: l.bbox, sort: l.year, title: l.title, year: l.year, probe: true,
      spec: {url, type: 'xyz', maxzoom: l.maxzoom, bounds: l.bbox, credit: '© IGN'}});
  }
  return '';
}
async function srcSwiss(c, km, id, add) {
  const identify = async t => ((await getJson(`https://api3.geo.admin.ch/rest/services/all/MapServer/identify?layers=all:ch.swisstopo.zeitreihen&geometry=${c.lng.toFixed(5)},${c.lat.toFixed(5)}&geometryType=esriGeometryPoint&sr=4326&returnGeometry=false&tolerance=0&limit=500${t ? `&timeInstant=${t}` : ''}`)).results ?? []);
  const done = new Set();
  const take = results => { for (const r of results) {
    const p = r.properties ?? r.attributes ?? {}, year = +(p.release_year || p.years), time = +p.years;
    if (!year || !time || done.has(year)) continue; done.add(year);
    add({kind: 'tiles', geom: boxGeom([5.9, 45.8, 10.5, 47.85]), sort: year, title: `swisstopo ${String(p.produkt || 'map').replace(/^lk/i, 'LK ').replace(/^ta/i, 'Siegfried 1:').replace(/^tk/i, 'Dufour 1:')}${p.kbbez ? ' · ' + p.kbbez : ''}`,
      year, probe: true, spec: {url: `https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.zeitreihen/default/${time}1231/3857/{z}/{x}/{y}.png`, type: 'xyz', maxzoom: 18, credit: '© swisstopo'}});
  } };
  take(await identify());
  for (let y = 1845; y < 1960 && id === env.run(); y += 6) take(await identify(y).catch(() => []));   // earlier editions, one after the other
  return '';
}
const STATIC_SRC = DATA.src;
async function srcStatic(key, c, km, id, add) {
  const [name, credit, sb] = STATIC_SRC[key], cbox = areaBox(c, km);
  const bounds = l => l[7] || sb;
  for (const l of DATA.layers.filter(l => l[0] === key && boxesMeet(bounds(l), cbox))) {
    const [, label, year, end, url, type, maxzoom, , lcredit, tms] = l, b = bounds(l);
    add({kind: 'tiles', geom: boxGeom(b), bounds: b, sort: year, title: label, year: year + (end ? '–' + end : ''), probe: true,
      spec: {url, type, maxzoom, bounds: b, credit: lcredit || credit, tms: !!tms}});
  }
  return '';
}
const SOURCES = [
  {id: 'allmaps', name: 'Allmaps (georeferenced IIIF maps)', run: srcAllmaps, main: true},
  {id: 'arcgis', name: 'ArcGIS Online historical maps (Netherlands, UK, Tallinn and your own items)', run: srcArcgis, open: true},
  {id: 'rumsey', name: INSTITUTIONS.rumsey.name, open: true, run: async (c, k, i, a) => {
    const got = [], note = await srcAllmaps(c, k, i, x => { got.push(x); a(x); }, INSTITUTIONS.rumsey.domain);
    rumseyDates(got, i).catch(err => console.warn('Rumsey dates unavailable:', err));   // fills in years afterwards
    return note;
  }},
  {id: 'loc', name: INSTITUTIONS.loc.name, run: (c, k, i, a) => srcAllmaps(c, k, i, a, INSTITUTIONS.loc.domain), open: true},
  {id: 'mapwarper', name: 'Map Warper', run: (c, k, i, a) => srcWarper('https://mapwarper.net', 'Map Warper', c, k, i, a)},
  {id: 'wikimaps', name: 'Wikimaps Warper (Wikimedia Commons)', run: (c, k, i, a) => srcWarper('https://warper.wmflabs.org', 'Wikimaps Warper', c, k, i, a)},
  {id: 'slub', name: 'SLUB Kartenforum (Germany)', run: srcSlub},
  {id: 'usgs', name: 'USGS historical topographic maps (US only)', run: srcUsgs, bbox: [-180, 15, -60, 72]},
  {id: 'ign', name: 'IGN: Cassini, État-major, 1950 (France)', run: srcIgn, bbox: [-5.2, 41.3, 9.6, 51.1]},
  {id: 'swiss', name: 'swisstopo Zeitreise maps (Switzerland)', run: srcSwiss, bbox: [5.9, 45.8, 10.5, 47.85]},
  ...Object.entries(STATIC_SRC).map(([key, [name,, bbox]]) => ({id: key, name, run: (c, k, i, a) => srcStatic(key, c, k, i, a), bbox})),
];

const ANNOTATIONS = 'https://annotations.allmaps.org';
async function manifestUrl(uri, params) {
  if (crypto.subtle) {   // Allmaps id of a manifest = first 16 hex characters of the SHA-1 of its URI
    const h = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(uri));
    return `${ANNOTATIONS}/manifests/${[...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16)}${params ? '?' + params : ''}`;
  }
  return `${ANNOTATIONS}/?url=${encodeURIComponent(uri)}${params ? '&' + params : ''}`;
}
const checks = new Map(), waiting = []; let active = 0;
function drain() { while (active < 3 && waiting.length) { active++; waiting.shift()().finally(() => { active--; drain(); }); } }
const cached = (key, fn) => {   // run fn later, three at a time, once per key
  if (!checks.has(key)) checks.set(key, new Promise(resolve => { waiting.push(async () => { try { resolve(await fn()); } catch (err) { console.warn('whole-map check failed:', err); resolve(false); } }); drain(); }));
  return checks.get(key);
};
// Two ways a map can belong to a larger one: other sheets in its IIIF manifest (an atlas),
// or neighbouring sheets of one series: same image server, same scale, similar size, touching it
const isAtlas = uri => cached('m' + uri, async () => ((await getJson(await manifestUrl(uri, 'limit=2'))).items?.length ?? 0) >= 2);
const seriesQuery = (m, box, limit) => `${ALLMAPS}?intersects=${box[1]},${box[0]},${box[3]},${box[2]}&imageServiceDomain=${m.domain}` +
  `&minScale=${m.scale * 0.85}&maxScale=${m.scale * 1.18}&minArea=${m.area * 0.7}&maxArea=${m.area * 1.4}&limit=${limit}`;
const overlap = (a, b) => { const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  return w <= 0 || h <= 0 ? 0 : w * h / Math.min((a[2] - a[0]) * (a[3] - a[1]), (b[2] - b[0]) * (b[3] - b[1])); };
const hasNeighbours = m => cached('s' + m.url, async () =>
  (await getJson(seriesQuery(m, m.bbox, 20))).features.some(f => (f.properties?.id || f.properties?._allmaps?.id) !== m.url && f.geometry && overlap(geomBox(f.geometry), m.bbox) < 0.6));

// Is a neighbouring map really a sheet of the same series? 'yes' / 'maybe' / 'no'
const MARKER = new Set(['sheet', 'blatt', 'feuille', 'foglio', 'hoja', 'folha', 'no', 'nr', 'number', 'plate', 'section', 'part']);
const FILLER = new Set(['of', 'the', 'de', 'des', 'der', 'die', 'das', 'la', 'le', 'map', 'karte', 'carte', 'mapa']);
const words = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z]+/)
  .filter(w => w.length > 1 && !MARKER.has(w) && !/^[ivxlcdm]{1,5}$/.test(w));
const stem = t => words(t).filter(w => !FILLER.has(w));
const jaccard = (a, b) => { const A = new Set(a), B = new Set(b); const n = [...A].filter(w => B.has(w)).length; return n / ((A.size + B.size - n) || 1); };
const locSeries = x => x.domain === 'tile.loc.gov' && x.imageId ? x.imageId.split('/iiif/')[1]?.split(':').slice(0, 5).join(':') : null;
function sameSeries(seed, x, cur) {
  if (x.manifestUri && x.manifestUri === seed.manifestUri) return 'yes';
  const a = locSeries(seed), b = locSeries(x);
  if (a && b && a !== b) return 'no';   // LoC call-number path identifies the series
  // Sheets of one series: same scale and size, same scan format, published within decades of each other,
  // and placed on the same grid as the sheet they were found from
  const near = (p, q, tol) => !p || !q || Math.abs(Math.log(p / q)) < tol;
  // neighbours in one series sit on the same grid: offset by whole sheet widths and heights (or not at all, for another edition)
  const onGrid = (d, size) => { const n = d / size; return Math.abs(n - Math.round(n)) <= 0.25 && Math.abs(Math.round(n)) <= 1; };
  const gw = (cur.bbox[2] - cur.bbox[0] + x.bbox[2] - x.bbox[0]) / 2, gh = (cur.bbox[3] - cur.bbox[1] + x.bbox[3] - x.bbox[1]) / 2;
  const aligned = onGrid(x.bbox[0] - cur.bbox[0], gw) && onGrid(x.bbox[1] - cur.bbox[1], gh);
  const fits = near(x.scale, seed.scale, 0.06) && near(x.area, seed.area, 0.16) && near(x.width, seed.width, 0.06) && near(x.height, seed.height, 0.06)
    && aligned && !(seed.year && x.year && Math.abs(seed.year - x.year) > 50);
  if (a && b) return fits ? 'yes' : 'maybe';
  const wa = words(seed.title), wb = words(x.title);
  if (wa.length >= 3) return fits && jaccard(stem(seed.title), stem(x.title)) >= 0.5 ? 'yes' : 'maybe';   // a descriptive title: sheets should share it
  return fits && wb.length < 3 ? 'yes' : 'maybe';                                                          // place-name labels: short, same format
}

// ---------- ArcGIS Online items (historical map services published by agencies and cities) ----------
const AGOL = 'https://www.arcgis.com/sharing/rest/content/items';
const ARCGIS_ITEMS = [
  ['ae9ebc152a41426587fd146ba8b5a70c', 'Historische topografische data 1900'], ['8ad4885a26bc4edc8251d39f7fb1dd99', 'Historische topografische data 1868'],
  ['72fc2431520e4f809a62ac21f76b44af', 'Historische topografische data 1880'], ['900f9c3b6d4644db86871327289f0130', 'Historische topografische data 1820'],
  ['93a2e9506f2448df9001dff7dec279ea', 'Historische topografische data 1822'], ['19e22b3f5ea74051b67da034ce517d2f', 'Historische topografische data 1823 - 1829'],
  ['11438c615bb243a6b2756579e833e9f3', 'TMK 1850 (zwart-wit)'], ['dde2f3bdf4b34ea3a4f04c859fbcefca', 'ArcGIS layer item'],
  ['6d0a5f7567e94129a3c0a8974c1ca3f4', 'Ordnance Survey historic map, 1885-1903'], ['99b5d0e9b2394525a485ecbf5e3d3b8d', 'Tallinna kaardiarhiiv'],
];
const agolIds = text => [...new Set((String(text).match(/[0-9a-f]{32}/gi) ?? []).map(x => x.toLowerCase()))];
// What one ArcGIS item holds: its map or image service, or the layers of a web map (or of the web map behind an app)
async function arcLayers(iid, c, seen = new Set()) {
  if (seen.has(iid)) return []; seen.add(iid);
  const it = await getJson(`${AGOL}/${iid}?f=json`);
  if (it.error) throw new Error(it.error.message || 'item not available');
  const e = it.extent;
  if (Array.isArray(e) && e.length === 2 && !inBox([e[0][0], e[0][1], e[1][0], e[1][1]], c)) return [];   // item does not cover the point
  const bounds = Array.isArray(e) && e.length === 2 ? [e[0][0], e[0][1], e[1][0], e[1][1]] : null;
  const base = {bounds, info: `https://www.arcgis.com/home/item.html?id=${iid}`, credit: it.accessInformation || it.owner || ''};
  if (it.type === 'Map Service' || it.type === 'Image Service') return [{...base, title: it.title, url: it.url, kind: it.type === 'Image Service' ? 'image' : 'map'}];
  const data = await getJson(`${AGOL}/${iid}/data?f=json`).catch(() => ({}));
  if (it.type === 'Web Map') {
    const out = [];
    for (const l of data.operationalLayers ?? []) {
      const t = l.layerType;
      if (l.url && (t === 'ArcGISTiledMapServiceLayer' || t === 'ArcGISMapServiceLayer')) out.push({...base, title: l.title || it.title, url: l.url, kind: 'map', show: l.visibleLayers});
      else if (l.url && t === 'ArcGISImageServiceLayer') out.push({...base, title: l.title || it.title, url: l.url, kind: 'image'});
      else if (t === 'WebTiledLayer' && l.templateUrl) out.push({...base, title: l.title || it.title, kind: 'web',
        template: l.templateUrl.replace('{subDomain}', l.subDomains?.[0] ?? 'a').replace('{level}', '{z}').replace('{col}', '{x}').replace('{row}', '{y}')});
      else if (l.itemId && !l.url) out.push(...await arcLayers(l.itemId, c, seen).catch(() => []));
    }
    return out;
  }
  const wm = data.values?.webmap || data.values?.webmapId || data.map?.itemId;   // an app built on a web map
  return wm ? arcLayers(wm, c, seen) : [];
}
// Turn one layer into something the map can draw
async function arcSpec(L) {
  if (L.kind === 'web') return {url: L.template, type: 'xyz', minzoom: 0, maxzoom: 19, bounds: L.bounds, credit: L.credit};
  let root = L.url.replace(/\/+$/, ''), sub = /\/(\d+)$/.exec(root); if (sub) root = root.replace(/\/\d+$/, '');
  const d = await getJson(`${root}?f=json`);
  if (d.error) throw new Error(d.error.code === 499 || d.error.code === 498 ? 'needs an ArcGIS login' : d.error.message);
  if (L.kind === 'image') return {url: `${root}/exportImage?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=256,256&format=png&transparent=true&f=image`, type: 'bbox', minzoom: 0, maxzoom: 19, bounds: L.bounds, credit: L.credit};
  const ti = d.tileInfo;
  const standard = ti && d.singleFusedMapCache !== false && ti.rows === 256 && Math.abs(ti.origin.x + 20037508.342787) < 1 && Math.abs(ti.origin.y - 20037508.342787) < 1 &&
    ti.lods.every(l => Math.abs(l.resolution * 2 ** l.level / 156543.03392800014 - 1) < 0.001);
  if (standard && !sub) return {url: `${root}/tile/{z}/{y}/{x}`, type: 'xyz', minzoom: ti.lods[0].level, maxzoom: ti.lods.at(-1).level, bounds: L.bounds, credit: L.credit};
  if (!/Map/.test(d.capabilities ?? 'Map')) throw new Error('cached in a grid this page cannot use');
  const show = sub ? `&layers=show:${sub[1]}` : Array.isArray(L.show) && L.show.length ? `&layers=show:${L.show.join(',')}` : '';
  return {url: `${root}/export?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=256,256&format=png32&transparent=true${show}&f=image`, type: 'bbox', minzoom: 0, maxzoom: 19, bounds: L.bounds, credit: L.credit};
}
async function srcArcgis(c, km, id, add) {
  const mine = agolIds(env.agolText()), list = [...ARCGIS_ITEMS, ...mine.filter(x => !ARCGIS_ITEMS.some(a => a[0] === x)).map(x => [x, ''])];
  const notes = [];
  await pool(list.map(([iid, fallback]) => async () => {
    try {
      for (const L of await arcLayers(iid, c)) {
        const spec = await arcSpec(L).catch(err => { notes.push(`${L.title}: ${err.message}`); return null; });
        if (spec) add({kind: 'tiles', title: L.title || fallback, year: yearOf(L.title || fallback), sort: yearOf(L.title || fallback) ?? 9999, spec, probe: true, infoUrl: L.info,
          geom: L.bounds && boxGeom(L.bounds), bbox: L.bounds});
      }
    } catch (err) { notes.push(`${fallback || iid}: ${err.message}`); }
  }), 4, id);
  return notes.length ? `${notes.length} item(s) not drawable: ${notes.slice(0, 3).join('; ')}${notes.length > 3 ? '…' : ''}` : '';
}

async function pool(jobs, size, id) {
  let i = 0;
  await Promise.all(Array.from({length: size}, async () => { while (i < jobs.length && id === env.run()) { const job = jobs[i++]; try { await job(); } catch (e) { console.warn(e); } } }));
}
const bboxFromText = t => {
  const n = String(t || '').replace(/^SRID=\d+;/, '').match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  if (n.length < 4) return null;
  const xs = n.filter((_, k) => k % 2 === 0), ys = n.filter((_, k) => k % 2 === 1);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

// ---------- maps that are sheets of a larger map ----------
async function atlasSheets(m) {
  const page = await getJson(await manifestUrl(m.manifestUri, ''));
  const list = (page.items ?? []).filter(a => a?.id);
  if (list.length < 2) throw new Error('no other sheets found');
  return list.map((a, i) => {
    const pts = (a.body?.features ?? []).map(f => f.geometry?.coordinates).filter(c => Array.isArray(c) && c.length >= 2);
    const b = pts.length < 2 ? null : [Math.min(...pts.map(p => p[0])), Math.min(...pts.map(p => p[1])), Math.max(...pts.map(p => p[0])), Math.max(...pts.map(p => p[1]))];
    const src = a.target?.source ?? {};
    return {kind: 'allmaps', url: a.id, sort: i, bbox: b, geom: b && boxGeom(b), manifestUri: m.manifestUri, manifestLabel: m.manifestLabel,
      annotation: {'@context': page['@context'], ...a}, year: m.year, sourceName: '',
      title: text(src.partOf?.[0]?.label) || `${m.manifestLabel || m.title}, ${i + 1}`, thumb: src.id ? `${src.id}/full/160,/0/default.jpg` : null};
  });
}
// Series: grow outwards from this sheet through touching sheets of the same series
async function seriesSheets(m, id) {
  const centre = [(m.bbox[0] + m.bbox[2]) / 2, (m.bbox[1] + m.bbox[3]) / 2], seen = new Set([m.url]), queue = [m], found = [m];
  let requests = 0;
  const worker = async () => {
    while (queue.length && id === env.run() && requests < 150 && found.length < 300) {
      const cur = queue.shift(); requests++;
      const {features} = await getJson(seriesQuery(m, cur.bbox, 50));
      for (const f of features) {
        const x = allmapsItem(f);
        if (!x || seen.has(x.url)) continue;
        seen.add(x.url);
        if (sameSeries(m, x, cur) === 'yes') { queue.push(x); found.push(x); }
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return found;
}

// ---------- web map services: built-in list and NextGIS QMS ----------
const QMS = 'https://qms.nextgis.com/api/v1';
const CATS = {photo: 'Orthophotos and aerial imagery', historicphoto: 'Historic aerial photos', map: 'Maps', osmbasedmap: 'OSM-based maps', elevation: 'Elevation', other: 'Other'};
async function searchServices({services, c, km, q, type, cat, useQms}, id, add) {
  const cbox = areaBox(c, km);
  const local = services.filter(s => boxesMeet(s[8], cbox) && inBox(s[8], c) &&
    (type === 'all' || (type === 'tms') === (s[4] === 'xyz')) && (cat === 'all' || s[3] === cat) &&
    (!q || `${s[1]} ${s[9]} ${s[2]}`.toLowerCase().includes(q)));
  const jobs = local.map(s => async () => {
    const spec = {url: s[5], type: s[4], minzoom: s[6], maxzoom: s[7], bounds: s[8], credit: s[9], tms: s[11], previewZoom: 16};
    const thumb = tilePreview(spec, c, km);
    if (await probe(thumb)) add({kind: 'tiles', spec, thumb, geom: boxGeom(s[8]), bbox: s[8], title: s[1], sourceName: CATS[s[3]] || CATS.other, infoUrl: s[10],
      year: [s[4] === 'xyz' ? 'tiles' : 'WMS', s[2]].filter(Boolean).join(' · ')}, s[3]);
  });
  const qmsJob = async () => {
    if (!useQms) return '';
    const b = cbox, wkt = `POLYGON((${b[0]} ${b[1]},${b[2]} ${b[1]},${b[2]} ${b[3]},${b[0]} ${b[3]},${b[0]} ${b[1]}))`;
    const found = [];
    for (const t of (type === 'all' ? ['tms', 'wms'] : [type])) {
      let url = `${QMS}/geoservices/?type=${t}&epsg=3857&cumulative_status=works&intersects_extent=${encodeURIComponent(wkt)}&limit=100${q ? '&search=' + encodeURIComponent(q) : ''}`;
      for (let page = 0; url && page < 3 && id === env.run(); page++) {
        const d = await getJson(url);
        found.push(...(Array.isArray(d) ? d : d.results ?? [])); url = Array.isArray(d) ? null : d.next;
      }
    }
    await pool(found.filter(x => x.id != null).slice(0, 200).map(x => async () => {
      const d = await getJson(`${QMS}/geoservices/${encodeURIComponent(x.id)}/`);
      let spec;
      if (d.type === 'tms') {
        const url = String(d.origin_url || d.url).replace(/\{switch:([^,}]+)[^}]*\}/, '$1').replace('{s}', 'a').replace('{zoom}', '{z}');
        spec = {url, type: 'xyz', minzoom: d.z_min ?? 0, maxzoom: Math.min(d.z_max ?? 19, 21), tms: d.y_origin_top === false, credit: d.copyright_text || d.name, previewZoom: 16};
      } else if (d.type === 'wms' && d.layers) {
        const base = String(d.url), join = base.includes('?') ? (/[?&]$/.test(base) ? '' : '&') : '?';
        spec = {url: `${base}${join}SERVICE=WMS&VERSION=${d.version || '1.3.0'}&REQUEST=GetMap&LAYERS=${encodeURIComponent(d.layers)}&STYLES=&FORMAT=${encodeURIComponent(d.format || 'image/png')}&TRANSPARENT=TRUE&CRS=EPSG:3857&SRS=EPSG:3857&WIDTH=256&HEIGHT=256&BBOX={bbox-epsg-3857}`,
          type: 'bbox', minzoom: 0, maxzoom: 19, credit: d.copyright_text || d.name};
      } else return;
      const thumb = tilePreview(spec, c, km), ext = bboxFromText(x.extent || d.extent);
      if (await probe(thumb)) add({kind: 'tiles', spec, thumb, title: d.name || x.name, sourceName: 'NextGIS QMS',
        infoUrl: d.terms_of_use_url || d.license_url || `https://qms.nextgis.com/geoservices/${x.id}`,
        geom: ext && boxGeom(ext), bbox: ext, year: d.type === 'tms' ? 'tiles' : 'WMS'}, 'qms');
    }), 4, id);
    return '';
  };
  let note = '';
  await Promise.all([pool(jobs, 6, id), qmsJob().catch(err => { note = 'NextGIS QMS: ' + err.message; })]);
  return note;
}

        return {SOURCES, HOST_NAMES, CATS, areaBox, boxesMeet, inBox, distance, boxGeom, geomBox, spanKm, kmPerDeg,
            tilePreview, probe, makeTileLayer, isAtlas, hasNeighbours, atlasSheets, seriesSheets, searchServices};
    };
})(typeof window !== 'undefined' ? window : globalThis);
