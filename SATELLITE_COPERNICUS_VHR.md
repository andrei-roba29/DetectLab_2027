# Imagini istorice — bara de ani (fostul slider „Istoric” → Copernicus VHR 2012 / 2018 / 2021)

> **Stare la 2026-12-21.** Sliderul „Istoric” al stratului de bază **Satelit** și
> oglinda lui verticală au fost **eliminate**: așezau un al doilea mozaic
> satelitar peste imaginea de bază. În locul lor, rândul **Raster Basemap** din
> panoul de vizualizare are comutatorul **„Imagini istorice”**, care deschide o
> bară de ani sub hartă. Un an ales afișează **o singură imagine, în locul hărții
> de bază**; „Prezent” (sau ×) readuce harta de bază.
>
> Fișiere: `js/historical-imagery.js` (motor), `js/historical-imagery-ui.js`
> (bara), `css/historical-imagery.css`, `data/historical-imagery-catalog.js`
> (catalog generat de `tools/build-historical-imagery-catalog.mjs`).
> Test: `node test-historical-images.js`.

---

## 1. Sursele WMS Copernicus (cele trei mozaicuri VHR)

| An | Serviciu | `layers=` | Rezoluție nativă |
|---|---|---|---|
| **2012** | `https://copernicus.discomap.eea.europa.eu/arcgis/services/GioLand/VeryHighResolution2012/MapServer/WMSServer` | `Image` | 2,5 m |
| **2018** | `https://image.discomap.eea.europa.eu/arcgis/services/GioLand/VHR_2018_WM/ImageServer/WMSServer` | `VHR_2018_WM` | 2,5 m |
| **2021** | `https://image.discomap.eea.europa.eu/arcgis/services/GioLand/VHR_2021_LAEA/ImageServer/WMSServer` | `VHR_2021_LAEA` | 2 m |

Definițiile rămân în registrul comun (`js/layer-registry.js`:
`sat.vhr-2012` / `sat.vhr-2018` / `sat.vhr-2021`, grupul `sat-hist`); motorul le
folosește prin `registryId`, cu `DetectLabLayerRegistry.url2d()` și
`wms2dOptions()`.

Numele de strat nu sunt evidente și au fost citite din `GetCapabilities`:

* cele două `ImageServer` expun un singur strat, cu numele serviciului
  (`VHR_2018_WM`, `VHR_2021_LAEA`);
* `MapServer`-ul din 2012 publică un mosaic dataset ca grup fără nume, cu
  sub-straturile `Boundary`, `Footprint` și **`Image`** — imageria e `Image`.
  Orice alt nume răspunde `Parameter 'layers' contains unacceptable layer names.`

### Proiecție

* 2018 e nativ Web-Mercator (sufixul `_WM`), 2012 e publicat tot în EPSG:3857.
* **2021 e nativ LAEA (EPSG:3035)** și `GetCapabilities` anunță doar
  `CRS:84`, `EPSG:4326`, `EPSG:3035` — *fără* `EPSG:3857`. ArcGIS Server
  reproiectează însă server-side orice cod EPSG cunoscut, așa că cererea
  Leaflet în `EPSG:3857` este onorată (verificat: un `SRS` inexistent
  răspunde `Parameter 'srs(crs)' has wrong value.`, `EPSG:3857` răspunde cu
  imagine). Nu e nevoie de `L.CRS` separat sau de reproiecție client-side.

Cererile pleacă ca **WMS 1.1.1** (`SRS=`, ordine `minx,miny,maxx,maxy`), ca să
nu depindă de inversarea axelor din 1.3.0. Fără `crossOrigin`: discomap nu
garantează antetele CORS, iar un `<img crossorigin>` respins nu s-ar mai afișa
deloc; în 3D oglinda cere aceleași tile-uri prin proxy-ul same-origin.

### Zoom

`maxNativeZoom: 17`. La 2–2,5 m/pixel, z17 e ultimul nivel cu detaliu real la
latitudinea României; peste el serverul doar reeșantionează, deci Leaflet face
overzoom local.

### Acoperire

Verificată pe România prin catalogul mozaicurilor (`/query` pe un bbox din
centrul țării): 2 elemente pentru 2021, 6 pentru 2018, 9 amprente pentru 2012;
`identify` întoarce valori de pixel reale, nu `NoData`. Motorul interoghează
fiecare mozaic (`GetMap` pe un bbox mic în centrul hărții) și îl listează doar
dacă răspunde cu imagine.

---

## 2. Comportament

`js/historical-imagery.js` — singleton `window.DetectLabHistoricalImagery`:

* **O singură imagine pe hartă.** La alegerea unui an, motorul scoate imaginea
  anterioară, parchează harta de bază (`window._satLayer` este eliminată din
  hartă, ca să nu mai ceară tile-uri și ca oglinda 3D să nu o mai poarte) și
  ascunde panourile în care se poate desena o imagine de bază
  (`pane_satellite`, `offlineBase`, `dl-viz-local`).
* **Revenirea.** „Prezent”, × sau debifarea comutatorului readuc exact ce era
  înainte: panourile se redeschid, iar harta de bază se adaugă înapoi **doar
  dacă motorul a parcat-o** (cu tile-uri offline sau un folder local activ,
  imaginea online rămâne oprită — altfel ar apărea a doua imagine satelitară).
* **O bază aleasă între timp câștigă.** Dacă utilizatorul schimbă harta de bază
  cât timp e afișată o imagine istorică, selecția se încheie și revine prezentul.
* **Anii se recitesc la mutarea hărții** (debounce 350 ms): lista depinde de
  centrul hărții; o imagine care nu mai acoperă centrul este înlocuită cu
  prezentul.
* Straturile WMS/TMS sunt limitate la `options.bounds` (extinderea sursei), iar
  cele de 512 px folosesc `tileSize: 512`.
* `window._satHistPeriods` rămâne registrul public al mozaicurilor afișate
  (cheile `'2012' | '2018' | '2021'`), citit de `is2dActive` din registru.

Sursele cu cod (nu din catalog) sunt: IGN Franța, swisstopo (SWISSIMAGE și
hărți vechi), Kartverket Norvegia și cele trei mozaicuri Copernicus VHR.
Catalogul aduce încă 70 de surse naționale și două serii globale.

---

## 3. Interfață

* **Comutatorul** `#vm-historical` („Historical images” / „Imagini istorice”) e
  construit de `js/visualization-modes.js` în rândul **Raster Basemap** și
  legat de motor de `js/historical-imagery-ui.js`.
* **Bara** `#historicalImagesBar.hist-bar` este copilul lui `.map-frame`:
  titlu, stare (`aria-live`), pașii ‹ n/N › (când un an are mai multe imagini),
  butonul ×, șirul de ani (butoane cu `data-year`, `aria-pressed`, „Prezent”
  ultimul) și rândul de atribuire. Săgețile, Home/End și rotița navighează anii.
* Bara își publică înălțimea pe cadru (`--hist-bar-h`), iar controalele care
  împart marginea de jos a hărții (comutatorul 2D/3D, bara 3D, dock-ul de
  analiză, „Exit view”) urcă deasupra ei prin `translate` — vezi
  `css/historical-imagery.css`.

---

## 4. Atribuire (tab-ul info)

Atribuirile native Leaflet sunt ascunse prin CSS (`.leaflet-control-attribution
{ display: none }`), deci sursele se declară în **tab-ul info** al stratului.

Cardul *Satelit* are buton **ⓘ**, care deschide (`window.showSatelliteInfo()`,
`js/map-app.js`, bilingv RO/EN prin `window._currentLang()`):

> **Satelit / Satellite**
> © Esri, Maxar, Earthstar Geographics ·
> **© European Union's Copernicus Land Monitoring Service information**

Fiecare imagine istorică își afișează propria atribuire pe bara de ani (cu
link spre sursă și licență în `title`). Constanta
`window.COPERNICUS_LAND_ATTRIBUTION` rămâne atribuirea celor trei mozaicuri.

---

## 5. PWA / service worker

`sw.js`:

* `CACHE_NAME` → `detectlab-v482-historical-images`;
* `PASSTHROUGH_HOSTS` conține `discomap.eea.europa.eu`,
  `copernicus.discomap.eea.europa.eu` și `image.discomap.eea.europa.eu`, ca
  tile-urile WMS să NU treacă prin strategia de app-shell;
* pre-cache pentru resursele noi: `css/historical-imagery.css`,
  `data/historical-imagery-catalog.js`, `js/historical-imagery.js`,
  `js/historical-imagery-ui.js` (toate cu `?v=20261221-historical-images`).

---

## 6. Teste

```bash
node test-historical-images.js
```

117 verificări: sliderul „Istoric” și suprapunerea lui au dispărut din cod;
comutatorul și bara sunt legate, etichetate și pre-cached; motorul listează anii
(disponibili în centrul hărții), afișează o singură imagine în locul bazei,
readuce baza, nu readuce o bază pe care nu a parcat-o și nu lasă niciun strat
istoric pe hartă la oprire. `test-sat-historic-periods.js` (sliderul eliminat)
a fost retras.
