/* Sentisphere v1.0 — travel memories on a globe.
   UI runs in a WebView; the Android side (window.SS) handles photo picking, EXIF/GPS,
   compression, file storage and saving app data. */
(function () {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const B = window.SS || mockBridge();
  const STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
  const fileUrl = (f) => (!f ? '' : /^(data:|blob:|https?:)/.test(f) ? f : '/files/' + f);
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  // ---------- Data ----------
  let D = { v: 1, photos: [], videos: [], hidden: { c: [], p: [] }, sort: 'count', globe: true };
  try {
    const raw = B.loadData();
    if (raw) {
      const d = JSON.parse(raw);
      D = Object.assign(D, d);
      D.hidden = Object.assign({ c: [], p: [] }, d.hidden || {});
    }
  } catch (e) { console.error('load failed', e); }
  let saveT = null;
  function save(now) {
    clearTimeout(saveT);
    const go = () => { try { B.saveData(JSON.stringify(D)); } catch (e) { toast('Could not save'); } };
    if (now) go(); else saveT = setTimeout(go, 250);
  }

  // ---------- Places / geocoder (offline) ----------
  const flag = (cc) => (cc && cc.length === 2 ? String.fromCodePoint(...[...cc.toUpperCase()].map((c) => 127397 + c.charCodeAt(0))) : '📍');
  const countryName = (cc) => (window.SS_COUNTRIES && SS_COUNTRIES[cc]) || cc;
  const pkey = (p) => p.cc + '|' + p.n;

  const G = (function () {
    let names, ccs, lat, lng, pop, grid, norm;
    const N = () => names.length;
    function init() {
      if (names) return;
      const rows = (window.SS_CITIES || '').split('\n');
      const n = rows.length;
      names = new Array(n); ccs = new Array(n);
      lat = new Float32Array(n); lng = new Float32Array(n); pop = new Int32Array(n);
      grid = new Map();
      for (let i = 0; i < n; i++) {
        const p = rows[i].split('|');
        names[i] = p[0]; ccs[i] = p[1]; lat[i] = +p[2]; lng[i] = +p[3]; pop[i] = +p[4] || 0;
        const k = cell(lat[i], lng[i]);
        let a = grid.get(k); if (!a) grid.set(k, (a = [])); a.push(i);
      }
    }
    function cell(a, o) { return (Math.floor(a) + 90) * 400 + (Math.floor(o) + 180); }
    function dist(a1, o1, a2, o2) {
      const r = Math.PI / 180, dA = (a2 - a1) * r, dO = (o2 - o1) * r;
      const h = Math.sin(dA / 2) ** 2 + Math.cos(a1 * r) * Math.cos(a2 * r) * Math.sin(dO / 2) ** 2;
      return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
    }
    function place(i) { return { n: names[i], cc: ccs[i], lat: +lat[i].toFixed(3), lng: +lng[i].toFixed(3) }; }
    function reverse(la, lo) {
      init();
      let cands = [];
      for (const r of [1, 3, 10]) {
        const a0 = Math.floor(la), o0 = Math.floor(lo);
        for (let a = a0 - r; a <= a0 + r; a++) for (let o = o0 - r; o <= o0 + r; o++) {
          const arr = grid.get((a + 90) * 400 + (o + 180)); if (arr) cands.push(...arr);
        }
        if (cands.length) break;
      }
      if (!cands.length) cands = Array.from({ length: N() }, (_, i) => i);
      let best = -1, bestD = 1e9, big = -1, near = -1;
      const ds = cands.map((i) => dist(la, lo, lat[i], lng[i]));
      cands.forEach((i, k) => {
        const d = ds[k];
        if (d < bestD) { bestD = d; best = i; }
        if (d <= 20 && pop[i] >= 50000 && (big < 0 || pop[i] > pop[big])) big = i;
        if (d <= 10 && (near < 0 || pop[i] > pop[near])) near = i;
      });
      const pick = big >= 0 ? big : near >= 0 ? near : best;
      return pick >= 0 ? place(pick) : null;
    }
    const fold = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
    function search(q) {
      init();
      if (!norm) norm = names.map(fold);
      let [qc, qk] = q.split(',').map((s) => fold(s || ''));
      if (!qc) return [];
      let ccFilter = null;
      if (qk) {
        ccFilter = new Set(Object.keys(SS_COUNTRIES).filter((c) => fold(SS_COUNTRIES[c]).startsWith(qk) || c.toLowerCase() === qk));
      }
      const out = [];
      for (let i = 0; i < norm.length; i++) {
        const s = norm[i];
        let score = -1;
        if (s.startsWith(qc)) score = 2;
        else if (s.includes(' ' + qc) || s.includes('-' + qc)) score = 1;
        else if (qc.length > 3 && s.includes(qc)) score = 0;
        if (score < 0) continue;
        if (ccFilter && !ccFilter.has(ccs[i])) continue;
        out.push([score * 1e9 + pop[i], i]);
      }
      out.sort((a, b) => b[0] - a[0]);
      return out.slice(0, 30).map((x) => Object.assign(place(x[1]), { pop: pop[x[1]] }));
    }
    return { reverse, search };
  })();

  // ---------- Grouping ----------
  function allItems() {
    return D.photos.map((p) => ({ t: 'p', o: p })).concat(D.videos.map((v) => ({ t: 'v', o: v })));
  }
  function itemTime(o) { return o.taken || o.added || 0; }
  function groups() {
    const countries = new Map(); const unsorted = [];
    for (const it of allItems()) {
      const pl = it.o.place;
      if (!pl) { unsorted.push(it); continue; }
      let c = countries.get(pl.cc);
      if (!c) countries.set(pl.cc, (c = { cc: pl.cc, name: countryName(pl.cc), places: new Map(), photos: 0, videos: 0, last: 0 }));
      const k = pkey(pl);
      let p = c.places.get(k);
      if (!p) c.places.set(k, (p = { key: k, place: { n: pl.n, cc: pl.cc, lat: pl.lat, lng: pl.lng }, photos: [], videos: [], last: 0 }));
      (it.t === 'p' ? p.photos : p.videos).push(it.o);
      it.t === 'p' ? c.photos++ : c.videos++;
      const t = itemTime(it.o); if (t > p.last) p.last = t; if (t > c.last) c.last = t;
    }
    return { countries, unsorted };
  }
  const total = (x) => x.photos.length !== undefined ? x.photos.length + x.videos.length : x.photos + x.videos;
  function sortList(arr, kind) {
    const s = D.sort;
    return arr.sort((a, b) => s === 'name' ? (kind === 'c' ? a.name : a.place.n).localeCompare(kind === 'c' ? b.name : b.place.n)
      : s === 'recent' ? b.last - a.last : total(b) - total(a));
  }
  const isHiddenC = (cc) => D.hidden.c.includes(cc);
  const isHiddenP = (k) => D.hidden.p.includes(k);
  function findPlace(key) {
    const cc = key.split('|')[0];
    const c = groups().countries.get(cc);
    return c ? c.places.get(key) : null;
  }
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  function countText(p) {
    const a = [];
    if (p.photos.length) a.push(plural(p.photos.length, 'photo'));
    if (p.videos.length) a.push(plural(p.videos.length, 'video'));
    return a.join(', ') || 'empty';
  }
  const fmtDate = (t) => (t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
  const fmtMonth = (t) => (t ? new Date(t).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : 'No date');
  function dateRange(items) {
    const ts = items.map((o) => o.taken).filter(Boolean).sort((a, b) => a - b);
    if (!ts.length) return '';
    const f = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
    return f(ts[0]) === f(ts[ts.length - 1]) ? f(ts[0]) : f(ts[0]) + ' – ' + f(ts[ts.length - 1]);
  }
  function coverOf(p) {
    const ph = p.photos.slice().sort((a, b) => itemTime(b) - itemTime(a))[0];
    if (ph) return fileUrl(ph.thumb);
    const v = p.videos.find((v) => v.thumb);
    return v ? fileUrl(v.thumb) : '';
  }

  // ---------- Map ----------
  let map = null; const markers = new Map(); let markerMode = '';
  const offlineStyle = () => ({
    version: 8,
    sources: { w: { type: 'geojson', data: window.SS_WORLD || { type: 'FeatureCollection', features: [] } } },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#0d1a33' } },
      { id: 'land', type: 'fill', source: 'w', paint: { 'fill-color': '#26324f' } },
      { id: 'border', type: 'line', source: 'w', paint: { 'line-color': '#41507a', 'line-width': 0.7 } },
    ],
  });

  function initMap(style, online) {
    map = new maplibregl.Map({
      container: 'map', style, center: [55, 20], zoom: 1.4, attributionControl: { compact: true },
      dragRotate: false, pitchWithRotate: false, maxPitch: 0,
    });
    map.touchZoomRotate.disableRotation();
    map.on('style.load', () => { try { map.setProjection({ type: D.globe ? 'globe' : 'mercator' }); } catch (e) {} });
    map.on('zoom', () => { const m = map.getZoom() < 3.3 ? 'c' : 'p'; if (m !== markerMode) renderMarkers(); });
    map.on('click', (e) => { if (pick) onPickTap(e.lngLat); });
    map.once('load', () => { renderMarkers(); fitAll(false); });
    $('#offlineChip').classList.toggle('hidden', online);
    if (!online) setTimeout(() => $('#offlineChip').classList.add('hidden'), 6000);
  }

  function startMap() {
    let done = false;
    const ctrl = window.AbortController ? new AbortController() : null;
    const t = setTimeout(() => { if (!done) { done = true; ctrl && ctrl.abort(); initMap(offlineStyle(), false); } }, 6000);
    fetch(STYLE_URL, ctrl ? { signal: ctrl.signal } : {})
      .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then((style) => { if (done) return; done = true; clearTimeout(t); initMap(style, true); })
      .catch(() => { if (done) return; done = true; clearTimeout(t); initMap(offlineStyle(), false); });
  }

  function renderMarkers() {
    if (!map) return;
    const z = map.getZoom();
    markerMode = z < 3.3 ? 'c' : 'p';
    const { countries } = groups();
    const want = new Map();
    for (const c of countries.values()) {
      if (isHiddenC(c.cc)) continue;
      const vis = [...c.places.values()].filter((p) => !isHiddenP(p.key));
      if (!vis.length) continue;
      if (markerMode === 'c') {
        // country pin: placed at its busiest place
        const top = vis.slice().sort((a, b) => total(b) - total(a))[0];
        const n = vis.reduce((s, p) => s + total(p), 0);
        want.set('C:' + c.cc, { lng: top.place.lng, lat: top.place.lat, n, cover: coverOf(top), small: false, onClick: () => focusCountry(c.cc) });
      } else {
        for (const p of vis) want.set('P:' + p.key, { lng: p.place.lng, lat: p.place.lat, n: total(p), cover: coverOf(p), small: true, onClick: () => openPlace(p.key, true) });
      }
    }
    for (const [k, m] of markers) if (!want.has(k)) { m.remove(); markers.delete(k); }
    for (const [k, w] of want) {
      let m = markers.get(k);
      if (!m) {
        const el = document.createElement('div');
        el.className = 'pin';
        el.innerHTML = '<span class="cnt"></span>';
        el.addEventListener('click', (e) => { e.stopPropagation(); if (!pick) el._onClick(); });
        m = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([w.lng, w.lat]).addTo(map);
        markers.set(k, m);
      }
      const el = m.getElement();
      el._onClick = w.onClick;
      el.classList.toggle('small', w.small);
      el.style.backgroundImage = w.cover ? 'url("' + w.cover + '")' : '';
      el.firstChild.textContent = w.n;
      if (!w.cover) { if (!el.querySelector('.emo')) el.insertAdjacentHTML('beforeend', '<span class="emo">🎬</span>'); }
      else { const e2 = el.querySelector('.emo'); e2 && e2.remove(); }
      m.setLngLat([w.lng, w.lat]);
    }
  }

  function fitPoints(pts, maxZoom, animate) {
    if (!map || !pts.length) return;
    if (pts.length === 1) { map.flyTo({ center: [pts[0].lng, pts[0].lat], zoom: maxZoom || 11, duration: animate === false ? 0 : 1400 }); return; }
    let w = 180, e = -180, s = 90, n = -90;
    for (const p of pts) { w = Math.min(w, p.lng); e = Math.max(e, p.lng); s = Math.min(s, p.lat); n = Math.max(n, p.lat); }
    map.fitBounds([[w, s], [e, n]], { padding: { top: 120, bottom: 120, left: 60, right: 60 }, maxZoom: maxZoom || 11, duration: animate === false ? 0 : 1400 });
  }
  function fitAll(animate) {
    const pts = [];
    for (const c of groups().countries.values()) for (const p of c.places.values()) pts.push(p.place);
    if (pts.length) fitPoints(pts, 4, animate);
  }
  function focusCountry(cc) {
    const c = groups().countries.get(cc); if (!c) return;
    fitPoints([...c.places.values()].map((p) => p.place), 9);
    expanded.add(cc); renderDrawer();
  }

  $('#btnView').onclick = () => {
    D.globe = !D.globe; save();
    try { map && map.setProjection({ type: D.globe ? 'globe' : 'mercator' }); } catch (e) {}
    toast(D.globe ? 'Globe view' : 'Flat map');
  };

  // ---------- Header stats ----------
  function renderStats() {
    const { countries, unsorted } = groups();
    let places = 0; for (const c of countries.values()) places += c.places.size;
    const parts = [];
    if (countries.size) parts.push(plural(countries.size, 'country').replace('countrys', 'countries'));
    if (places) parts.push(plural(places, 'place'));
    parts.push(plural(D.photos.length, 'photo'));
    if (D.videos.length) parts.push(plural(D.videos.length, 'video'));
    const txt = D.photos.length + D.videos.length ? parts.join(' · ') : 'Tap + to add your travel photos';
    $('#stats').textContent = txt; $('#drawerStats').textContent = txt;
    const chip = $('#unsortedChip');
    chip.classList.toggle('hidden', !unsorted.length || !!pick);
    chip.textContent = unsorted.length + ' need a location · Fix';
  }
  $('#unsortedChip').onclick = () => openPlace('__unsorted');

  // ---------- Drawer ----------
  const expanded = new Set();
  const EYE = '<svg viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg viewBox="0 0 24 24"><path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.2M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7c1.7 0 3.2-.5 4.5-1.2M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
  const CHEV = '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>';
  const SORTS = { count: 'Most photos', recent: 'Most recent', name: 'A–Z' };

  function renderDrawer() {
    const { countries, unsorted } = groups();
    const list = $('#placeList');
    $('#sortBtn').textContent = 'Sort: ' + SORTS[D.sort];
    let h = '';
    if (unsorted.length) {
      h += `<div class="row unsorted" data-act="unsorted"><span class="chev"></span><span class="flag">❔</span>
        <span class="name"><b>Unsorted</b> <small>(${unsorted.length})</small></span></div>`;
    }
    const cs = sortList([...countries.values()], 'c');
    for (const c of cs) {
      const hc = isHiddenC(c.cc), open = expanded.has(c.cc);
      h += `<div class="row country${hc ? ' dim' : ''}" data-cc="${esc(c.cc)}">
        <button class="chev${open ? ' open' : ''}" data-act="exp">${CHEV}</button>
        <span class="flag">${flag(c.cc)}</span>
        <span class="name" data-act="country"><b>${esc(c.name)}</b> <small>(${c.photos + c.videos})</small></span>
        <button class="eye" data-act="hideC">${hc ? EYE_OFF : EYE}</button></div>`;
      if (open) {
        for (const p of sortList([...c.places.values()], 'p')) {
          const hp = isHiddenP(p.key);
          h += `<div class="row city${hp || hc ? ' dim' : ''}" data-key="${esc(p.key)}">
            <span class="name" data-act="place">${esc(p.place.n)} <small>(${countText(p)})</small></span>
            <button class="eye" data-act="hideP">${hp ? EYE_OFF : EYE}</button></div>`;
        }
      }
    }
    if (!h) h = '<div class="empty">No places yet.<br>Tap <b>+</b> and add photos. Sentisphere reads where each one was taken and pins it on the globe.</div>';
    list.innerHTML = h;
  }

  $('#placeList').addEventListener('click', (e) => {
    const actEl = e.target.closest('[data-act]'); if (!actEl) return;
    const row = e.target.closest('.row');
    const act = actEl.dataset.act;
    if (act === 'unsorted') { closeDrawer(); openPlace('__unsorted'); return; }
    const cc = row.dataset.cc, key = row.dataset.key;
    if (act === 'exp') { expanded.has(cc) ? expanded.delete(cc) : expanded.add(cc); renderDrawer(); }
    else if (act === 'country') { closeDrawer(); if (isHiddenC(cc)) toggleArr(D.hidden.c, cc); focusCountry(cc); refresh(); }
    else if (act === 'place') {
      closeDrawer();
      const c2 = key.split('|')[0];
      if (isHiddenC(c2)) toggleArr(D.hidden.c, c2);
      if (isHiddenP(key)) toggleArr(D.hidden.p, key);
      refresh(); openPlace(key, true);
    }
    else if (act === 'hideC') { toggleArr(D.hidden.c, cc); save(); refresh(); }
    else if (act === 'hideP') { toggleArr(D.hidden.p, key); save(); refresh(); }
  });
  function toggleArr(a, v) { const i = a.indexOf(v); i >= 0 ? a.splice(i, 1) : a.push(v); }
  $('#sortBtn').onclick = () => { const ks = Object.keys(SORTS); D.sort = ks[(ks.indexOf(D.sort) + 1) % ks.length]; save(); renderDrawer(); };
  $('#showAllBtn').onclick = () => { D.hidden = { c: [], p: [] }; save(); refresh(); toast('Showing everything'); };
  function openDrawer() { renderDrawer(); $('#drawer').classList.add('open'); $('#scrim').classList.remove('hidden'); }
  function closeDrawer() { $('#drawer').classList.remove('open'); $('#scrim').classList.add('hidden'); }
  $('#btnMenu').onclick = openDrawer;
  $('#scrim').onclick = closeDrawer;

  // ---------- Place sheet ----------
  let sheet = null; // {key, select, sel:Set, order:[]}
  function openPlace(key, fly) {
    closeFab();
    sheet = { key, select: false, sel: new Set(), order: [] };
    if (fly && key !== '__unsorted') {
      const p = findPlace(key);
      if (p && map) map.flyTo({ center: [p.place.lng, p.place.lat], zoom: Math.max(map.getZoom(), 11), duration: 1300, offset: [0, -window.innerHeight * 0.25] });
    }
    renderSheet();
    $('#sheet').classList.remove('hidden');
  }
  function closeSheet() { sheet = null; $('#sheet').classList.add('hidden'); }
  $('#sheetClose').onclick = closeSheet;

  function sheetItems() {
    if (!sheet) return null;
    if (sheet.key === '__unsorted') {
      const u = groups().unsorted;
      return { title: '❔ Unsorted', photos: u.filter((i) => i.t === 'p').map((i) => i.o), videos: u.filter((i) => i.t === 'v').map((i) => i.o), place: null };
    }
    const p = findPlace(sheet.key);
    if (!p) return null;
    return { title: flag(p.place.cc) + ' ' + p.place.n, photos: p.photos, videos: p.videos, place: p.place };
  }

  function renderSheet() {
    const s = sheetItems();
    if (!s) { closeSheet(); return; }
    const unsorted = sheet.key === '__unsorted';
    $('#sheetTitle').textContent = s.title;
    const sub = [];
    if (s.place) sub.push(countryName(s.place.cc));
    if (s.photos.length) sub.push(plural(s.photos.length, 'photo'));
    if (s.videos.length) sub.push(plural(s.videos.length, 'video'));
    const dr = dateRange(s.photos); if (dr) sub.push(dr);
    $('#sheetSub').textContent = sub.join(' · ');
    const hint = $('#sheetHint');
    hint.classList.toggle('hidden', !unsorted);
    hint.textContent = 'These have no location in their photo data. Tap Select, pick the ones from the same place, then tap Assign location.';
    $('#addVidHere').classList.toggle('hidden', unsorted);
    $('#addPhotosHere').classList.toggle('hidden', unsorted);
    $('#selBtn').textContent = sheet.select ? 'Done' : 'Select';
    $('#sheet').classList.toggle('tall', sheet.select);

    const order = [];
    let h = '';
    const vids = s.videos.slice().sort((a, b) => (a.added || 0) - (b.added || 0));
    if (vids.length) {
      h += '<div class="grid-sep">Videos</div>';
      for (const v of vids) {
        order.push({ t: 'v', id: v.id });
        h += `<div class="cell${sheet.sel.has('v:' + v.id) ? ' sel' : ''}" data-k="v:${v.id}" style="${v.thumb ? `background-image:url('${fileUrl(v.thumb)}')` : ''}">
          <div class="play"><span>▶</span></div><div class="vlabel">${esc(v.title || videoKindLabel(v))}</div><div class="chk"></div></div>`;
      }
    }
    const phs = s.photos.slice().sort((a, b) => (a.taken || a.added || 0) - (b.taken || b.added || 0));
    let lastM = null;
    for (const p of phs) {
      const m = fmtMonth(p.taken);
      if (m !== lastM) { h += `<div class="grid-sep">${esc(m)}</div>`; lastM = m; }
      order.push({ t: 'p', id: p.id });
      h += `<div class="cell${sheet.sel.has('p:' + p.id) ? ' sel' : ''}" data-k="p:${p.id}" style="background-image:url('${fileUrl(p.thumb)}')"><div class="chk"></div></div>`;
    }
    if (!order.length) h = '<div class="empty" style="grid-column:1/-1">Nothing here yet.</div>';
    sheet.order = order;
    const grid = $('#grid');
    grid.innerHTML = h;
    grid.classList.toggle('selecting', sheet.select);
    $('#selBar').classList.toggle('hidden', !sheet.select);
    updateSelBar();
  }
  function updateSelBar() {
    if (!sheet) return;
    const n = sheet.sel.size;
    $('#selCount').textContent = n + ' selected';
    $('#selAssign').disabled = !n; $('#selDelete').disabled = !n;
  }
  $('#grid').addEventListener('click', (e) => {
    const cell = e.target.closest('.cell'); if (!cell || !sheet) return;
    const k = cell.dataset.k;
    if (sheet.select) {
      sheet.sel.has(k) ? sheet.sel.delete(k) : sheet.sel.add(k);
      cell.classList.toggle('sel'); updateSelBar(); return;
    }
    const [t, id] = k.split(':');
    const idx = sheet.order.findIndex((o) => o.t === t && o.id === id);
    openViewer(sheet.order.slice(), Math.max(0, idx));
  });
  // long-press a cell to start selecting
  (function () {
    let tm = null;
    $('#grid').addEventListener('touchstart', (e) => {
      const cell = e.target.closest('.cell'); if (!cell || !sheet || sheet.select) return;
      tm = setTimeout(() => { sheet.select = true; sheet.sel.add(cell.dataset.k); renderSheet(); tm = null; }, 550);
    }, { passive: true });
    const clear = () => { clearTimeout(tm); tm = null; };
    $('#grid').addEventListener('touchend', clear); $('#grid').addEventListener('touchmove', clear, { passive: true });
  })();
  $('#selBtn').onclick = () => { sheet.select = !sheet.select; sheet.sel.clear(); renderSheet(); };
  $('#selAll').onclick = () => {
    const all = sheet.order.map((o) => o.t + ':' + o.id);
    if (sheet.sel.size === all.length) sheet.sel.clear(); else all.forEach((k) => sheet.sel.add(k));
    renderSheet();
  };
  $('#selAssign').onclick = () => {
    const targets = [...sheet.sel].map((k) => { const [t, id] = k.split(':'); return { t, id }; });
    openAssign({ targets });
  };
  $('#selDelete').onclick = async () => {
    const targets = [...sheet.sel].map((k) => { const [t, id] = k.split(':'); return { t, id }; });
    if (await confirmBox('Delete ' + plural(targets.length, 'item') + '?', 'They will be removed from Sentisphere. Your original photos in the gallery are not touched.', 'Delete', true)) {
      deleteItems(targets); sheet.sel.clear(); sheet.select = false; refresh();
    }
  };
  $('#addVidHere').onclick = () => { const s = sheetItems(); openAddVideo({ place: s && s.place }); };
  $('#addPhotosHere').onclick = () => { const s = sheetItems(); startImport({ place: s && s.place }); };

  function videoKindLabel(v) { return v.kind === 'drive' ? 'Google Drive video' : v.kind === 'youtube' ? 'YouTube video' : 'Video link'; }

  // ---------- Items ----------
  function getItem(t, id) { return (t === 'p' ? D.photos : D.videos).find((x) => x.id === id); }
  function deleteItems(targets) {
    const files = [];
    for (const { t, id } of targets) {
      const arr = t === 'p' ? D.photos : D.videos;
      const i = arr.findIndex((x) => x.id === id); if (i < 0) continue;
      const o = arr[i];
      if (o.file) files.push(o.file);
      if (o.thumb && !/^(data:|https?:)/.test(o.thumb)) files.push(o.thumb);
      arr.splice(i, 1);
    }
    try { B.deleteFiles(JSON.stringify(files)); } catch (e) {}
    save(true);
    toast(plural(targets.length, 'item') + ' deleted');
  }
  function applyPlace(targets, place) {
    for (const { t, id } of targets) {
      const o = getItem(t, id); if (!o) continue;
      o.place = { n: place.n, cc: place.cc, lat: place.lat, lng: place.lng };
      o.manual = true;
    }
    save(true);
    toast((targets.length === 1 ? 'Moved' : 'Moved ' + targets.length + ' items') + ' to ' + place.n + ', ' + countryName(place.cc));
    if (sheet) {
      sheet.sel.clear(); sheet.select = false;
      // if the list we moved from is now empty, jump to where the items went
      if (!sheetItems() || !sheet.order.some((o) => { const x = getItem(o.t, o.id); return x && (sheet.key === '__unsorted' ? !x.place : pkey(x.place) === sheet.key); })) {
        if (!viewer) { refresh(); openPlace(pkey(place), true); return; }
      }
    }
    refresh();
  }

  // ---------- Viewer ----------
  let viewer = null; // {list, i}
  function openViewer(list, i) { viewer = { list, i }; $('#viewer').classList.remove('hidden'); renderViewer(); }
  function closeViewer() { viewer = null; $('#vStage').innerHTML = ''; $('#viewer').classList.add('hidden'); }
  function renderViewer() {
    if (!viewer) return;
    viewer.list = viewer.list.filter((x) => getItem(x.t, x.id));
    if (!viewer.list.length) { closeViewer(); return; }
    viewer.i = Math.min(viewer.i, viewer.list.length - 1);
    const { t, id } = viewer.list[viewer.i];
    const o = getItem(t, id);
    const stage = $('#vStage');
    $('#vCount').textContent = (viewer.i + 1) + ' / ' + viewer.list.length;
    const nav = (viewer.i > 0 ? '<button class="v-nav prev" data-d="-1">‹</button>' : '') + (viewer.i < viewer.list.length - 1 ? '<button class="v-nav next" data-d="1">›</button>' : '');
    if (t === 'p') {
      stage.innerHTML = `<img src="${fileUrl(o.file)}" alt="">` + nav;
    } else {
      const em = embedUrl(o);
      stage.innerHTML = em
        ? `<iframe src="${esc(em)}" allow="autoplay; fullscreen; encrypted-media" allowfullscreen></iframe><div class="v-note">Not playing? In Drive, set sharing to “Anyone with the link”.</div>`
        : `<div class="empty" style="color:#ccc;padding-top:30vh">This link can't be previewed here.<br>Tap “Open in app”.</div>`;
      stage.insertAdjacentHTML('beforeend', nav);
    }
    const where = o.place ? `${flag(o.place.cc)} ${esc(o.place.n)}, ${esc(countryName(o.place.cc))}` : '❔ No location yet';
    const how = !o.place ? '' : o.manual ? 'Location set by you' : 'Location from photo GPS';
    const when = t === 'p' ? (o.taken ? fmtDate(o.taken) : 'No date in photo') : esc(o.title || videoKindLabel(o));
    $('#vInfo').innerHTML = `<div><b>${where}</b></div><small>${when}${how ? ' · ' + how : ''}</small>`;
    $('#vOpen').classList.toggle('hidden', t !== 'v');
    $('#vDelete').textContent = t === 'v' ? 'Remove link' : 'Delete';
  }
  function step(d) { if (!viewer) return; const n = viewer.i + d; if (n < 0 || n >= viewer.list.length) return; viewer.i = n; renderViewer(); }
  $('#vStage').addEventListener('click', (e) => { const b = e.target.closest('.v-nav'); if (b) step(+b.dataset.d); });
  (function () {
    let x0 = null, y0 = null;
    $('#vStage').addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
    $('#vStage').addEventListener('touchend', (e) => {
      if (x0 == null) return;
      const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.3) step(dx < 0 ? 1 : -1);
      else if (dy > 120 && Math.abs(dy) > Math.abs(dx) * 1.5) closeViewer();
      x0 = null;
    });
  })();
  $('#vClose').onclick = closeViewer;
  $('#vOpen').onclick = () => { const { t, id } = viewer.list[viewer.i]; const o = getItem(t, id); if (o) B.openExternal(o.url); };
  $('#vMove').onclick = () => { const it = viewer.list[viewer.i]; openAssign({ targets: [it] }); };
  $('#vDelete').onclick = async () => {
    const it = viewer.list[viewer.i];
    const isV = it.t === 'v';
    if (await confirmBox(isV ? 'Remove this video link?' : 'Delete this photo?', isV ? 'The video stays in your Google Drive.' : 'It is removed from Sentisphere only. The original in your gallery is not touched.', isV ? 'Remove' : 'Delete', true)) {
      deleteItems([it]); refresh(); renderViewer();
    }
  };

  // ---------- Video links ----------
  function parseVideo(url) {
    url = url.trim();
    let m;
    if ((m = url.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:export=\w+&)?id=)([\w-]{10,})/)) || (m = url.match(/drive\.google\.com\/.*[?&]id=([\w-]{10,})/)))
      return { kind: 'drive', vid: m[1] };
    if ((m = url.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([\w-]{11})/)))
      return { kind: 'youtube', vid: m[1] };
    if (/^https?:\/\//i.test(url)) return { kind: 'link', vid: '' };
    return null;
  }
  function embedUrl(v) {
    if (v.kind === 'drive') return 'https://drive.google.com/file/d/' + v.vid + '/preview';
    if (v.kind === 'youtube') return 'https://www.youtube-nocookie.com/embed/' + v.vid + '?playsinline=1';
    return '';
  }
  function thumbSrc(v) {
    if (v.kind === 'drive') return 'https://drive.google.com/thumbnail?id=' + v.vid + '&sz=w480';
    if (v.kind === 'youtube') return 'https://img.youtube.com/vi/' + v.vid + '/hqdefault.jpg';
    return '';
  }
  window.ssOnVideoThumb = function (id, path) {
    const v = D.videos.find((x) => x.id === id); if (!v || !path) return;
    v.thumb = path; save(); refresh();
  };

  function openAddVideo(state) {
    state = Object.assign({ url: '', title: '', place: null }, state || {});
    const pl = state.place;
    modal(`
      <div class="m-title">Add a video link</div>
      <div class="m-sub">Paste a Google Drive share link (or YouTube). The video stays in Drive and plays inside Sentisphere.</div>
      <input id="mvUrl" class="m-input" placeholder="https://drive.google.com/file/d/…" value="${esc(state.url)}" inputmode="url" autocomplete="off">
      <input id="mvTitle" class="m-input" placeholder="Title (optional)" value="${esc(state.title)}" maxlength="80">
      <div class="m-label">Location</div>
      <div class="m-place"><span style="font-size:20px">${pl ? flag(pl.cc) : '❔'}</span>
        <div class="grow">${pl ? esc(pl.n) + '<br><small style="color:var(--muted)">' + esc(countryName(pl.cc)) + '</small>' : 'No location yet'}</div>
        <button id="mvPlace" class="pill">${pl ? 'Change' : 'Choose'}</button></div>
      <div class="m-sub" style="margin:0">In Drive: Share → General access → “Anyone with the link”, then Copy link.</div>
      <div class="m-row"><button class="pill" id="mvCancel">Cancel</button><button class="pill accent" id="mvSave">Save</button></div>`);
    const grab = () => ({ url: $('#mvUrl').value, title: $('#mvTitle').value, place: state.place });
    $('#mvCancel').onclick = closeModal;
    $('#mvPlace').onclick = () => {
      const keep = grab();
      openAssign({ title: 'Where was this video?', onPick: (p) => openAddVideo(Object.assign(keep, { place: p })), onCancel: () => openAddVideo(keep) });
    };
    $('#mvSave').onclick = () => {
      const st = grab();
      const pv = parseVideo(st.url);
      if (!pv) { toast('Paste a valid link first'); return; }
      const v = { id: uid(), url: st.url.trim(), kind: pv.kind, vid: pv.vid, title: st.title.trim(), added: Date.now(), place: st.place, manual: !!st.place, thumb: '' };
      const ts = thumbSrc(v); if (ts) v.thumb = ts; // shown online right away; replaced by cached copy
      D.videos.push(v); save(true);
      if (ts) { try { B.cacheThumb(v.id, ts); } catch (e) {} }
      closeModal(); refresh();
      toast(st.place ? 'Video added to ' + st.place.n : 'Video added to Unsorted');
    };
    setTimeout(() => { if (!state.url) $('#mvUrl').focus(); }, 250);
  }

  // ---------- Assign location ----------
  let pick = null; // {targets|onPick}
  function openAssign(opts) {
    const n = opts.targets ? opts.targets.length : 0;
    const title = opts.title || (n === 1 ? 'Set location' : 'Set location for ' + n + ' items');
    modal(`
      <div class="m-title">${esc(title)}</div>
      <input id="maQ" class="m-input" placeholder="Search a city or town, e.g. Luang Prabang" autocomplete="off">
      <button class="pill" id="maMap" style="align-self:flex-start;margin-bottom:8px">📍 Pick on the map instead</button>
      <div class="m-results" id="maRes"></div>
      <div class="m-row"><button class="pill" id="maCancel">Cancel</button></div>`);
    const res = $('#maRes');
    const choose = (p) => { closeModal(); if (opts.onPick) opts.onPick(p); else applyPlace(opts.targets, p); };
    const showRecent = () => {
      const ps = [];
      for (const c of groups().countries.values()) for (const p of c.places.values()) ps.push(p);
      ps.sort((a, b) => b.last - a.last);
      res.innerHTML = ps.length ? '<div class="m-label" style="padding:0 16px">Your places</div>' + ps.slice(0, 30).map((p, i) => resRow(p.place, countText(p), 'r' + i)).join('') : '<div class="empty">Start typing to search places worldwide. Works offline.</div>';
      res._list = ps.slice(0, 30).map((p) => p.place);
    };
    const resRow = (p, extra, k) => `<button class="m-res" data-i="${k}"><span class="flag">${flag(p.cc)}</span><span>${esc(p.n)}<small>${esc(countryName(p.cc))}${extra ? ' · ' + esc(extra) : ''}</small></span></button>`;
    let tq = null;
    $('#maQ').addEventListener('input', (e) => {
      clearTimeout(tq);
      const q = e.target.value;
      tq = setTimeout(() => {
        if (!q.trim()) { showRecent(); return; }
        const r = G.search(q);
        res._list = r;
        res.innerHTML = r.length ? r.map((p, i) => resRow(p, '', 'r' + i)).join('') : '<div class="empty">No match. Try another spelling, or pick on the map.</div>';
      }, 120);
    });
    res.addEventListener('click', (e) => { const b = e.target.closest('.m-res'); if (!b) return; choose(res._list[+b.dataset.i.slice(1)]); });
    $('#maCancel').onclick = () => { closeModal(); opts.onCancel && opts.onCancel(); };
    $('#maMap').onclick = () => { closeModal(); startPick(opts, choose); };
    showRecent();
  }
  function startPick(opts, choose) {
    pick = { opts, choose, sheetWasOpen: !$('#sheet').classList.contains('hidden'), viewerWasOpen: !!viewer };
    $('#sheet').classList.add('hidden'); $('#viewer').classList.add('hidden');
    $('#pickBanner').classList.remove('hidden'); $('#topbar').classList.add('hidden'); $('#fab').classList.add('hidden');
    $('#unsortedChip').classList.add('hidden');
    $('#pickText').textContent = 'Tap the map where ' + (opts.targets && opts.targets.length > 1 ? 'these were' : 'this was') + ' taken';
  }
  function endPick() {
    if (!pick) return;
    const p = pick; pick = null;
    $('#pickBanner').classList.add('hidden'); $('#topbar').classList.remove('hidden'); $('#fab').classList.remove('hidden');
    if (p.viewerWasOpen && viewer) $('#viewer').classList.remove('hidden');
    if (p.sheetWasOpen && sheet) $('#sheet').classList.remove('hidden');
    renderStats();
    return p;
  }
  $('#pickCancel').onclick = () => { const p = endPick(); p && p.opts.onCancel && p.opts.onCancel(); };
  async function onPickTap(ll) {
    const place = G.reverse(ll.lat, ll.lng);
    if (!place) return;
    const ok = await confirmBox(flag(place.cc) + ' ' + place.n + ', ' + countryName(place.cc) + '?', 'Nearest town to where you tapped.', 'Use this', false, 'Tap again');
    if (!ok) return;
    const p = endPick(); p.choose(place);
  }

  // ---------- Import ----------
  let imp = null;
  function startImport(ctx) {
    closeFab();
    imp = Object.assign({ place: null }, ctx || {});
    try { B.pickPhotos(JSON.stringify(D.photos.map((p) => p.key).filter(Boolean))); }
    catch (e) { toast('Photo picker not available'); }
  }
  window.ssImport = {
    start(n) {
      if (!imp) imp = { place: null };
      Object.assign(imp, { total: n, got: 0, gps: 0, none: 0, skipped: 0, failed: 0, here: 0, pts: [] });
      $('#progText').textContent = 'Adding ' + plural(n, 'photo') + '…'; $('#progBar').style.width = '0';
      $('#progress').classList.remove('hidden');
    },
    photo(o) {
      if (!imp) this.start(1);
      if (typeof o === 'string') o = JSON.parse(o);
      if (o.skipped) imp.skipped++;
      else if (o.error) imp.failed++;
      else {
        const p = { id: o.id, key: o.key, file: o.file, thumb: o.thumb, w: o.w, h: o.h, taken: o.taken || null, added: Date.now(), lat: null, lng: null, place: null, manual: false };
        if (typeof o.lat === 'number' && typeof o.lng === 'number' && !(o.lat === 0 && o.lng === 0)) {
          p.lat = +o.lat.toFixed(5); p.lng = +o.lng.toFixed(5);
          p.place = G.reverse(o.lat, o.lng); imp.gps++;
        } else if (imp.place) { p.place = Object.assign({}, imp.place); p.manual = true; imp.here++; }
        else imp.none++;
        if (p.place) imp.pts.push(p.place);
        D.photos.push(p); imp.got++;
        if (imp.got % 10 === 0) save(true);
      }
      const doneN = imp.got + imp.skipped + imp.failed;
      $('#progText').textContent = 'Adding photos… ' + doneN + ' of ' + imp.total;
      $('#progBar').style.width = Math.round((doneN / Math.max(1, imp.total)) * 100) + '%';
    },
    done() {
      $('#progress').classList.add('hidden');
      if (!imp || imp.total == null) { imp = null; return; }
      const r = imp; imp = null;
      save(true); refresh();
      const parts = [];
      if (r.got) parts.push(r.got + ' added');
      if (r.gps) parts.push(r.gps + ' placed by GPS');
      if (r.here) parts.push(r.here + ' placed here');
      if (r.none) parts.push(r.none + ' need a location');
      if (r.skipped) parts.push(r.skipped + ' already in');
      if (r.failed) parts.push(r.failed + " couldn't be read");
      toast(parts.join(' · ') || 'Nothing added', 4500);
      if (r.pts.length && !sheet) fitPoints(dedupe(r.pts), 10);
      if (sheet) renderSheet();
    },
    cancel() { imp = null; $('#progress').classList.add('hidden'); },
  };
  // Photos shared into the app from the gallery ("Share → Sentisphere")
  window.ssSharedReady = function () {
    imp = { place: null };
    try { B.importShared(JSON.stringify(D.photos.map((p) => p.key).filter(Boolean))); } catch (e) {}
  };
  function dedupe(pts) { const m = new Map(); pts.forEach((p) => m.set(pkey(p), p)); return [...m.values()]; }

  // ---------- FAB ----------
  function closeFab() { $('#fabMenu').classList.add('hidden'); }
  $('#fab').onclick = (e) => { e.stopPropagation(); $('#fabMenu').classList.toggle('hidden'); };
  $('#fabMenu').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    closeFab();
    if (b.dataset.act === 'photos') startImport({});
    else openAddVideo({});
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('#fabMenu') && !e.target.closest('#fab')) closeFab(); });

  // ---------- Modal / toast ----------
  function modal(html) { $('#modalBody').innerHTML = html; $('#modal').classList.remove('hidden'); }
  function closeModal() { $('#modal').classList.add('hidden'); $('#modalBody').innerHTML = ''; }
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') { const c = $('#maCancel') || $('#mvCancel') || $('#mcNo') || $('#abClose'); c ? c.click() : closeModal(); } });
  function confirmBox(title, text, okLabel, danger, noLabel) {
    return new Promise((res) => {
      modal(`<div class="m-title">${esc(title)}</div><div class="m-sub">${esc(text)}</div>
        <div class="m-row"><button class="pill" id="mcNo">${esc(noLabel || 'Cancel')}</button><button class="pill ${danger ? 'danger' : 'accent'}" id="mcYes">${esc(okLabel)}</button></div>`);
      $('#mcNo').onclick = () => { closeModal(); res(false); };
      $('#mcYes').onclick = () => { closeModal(); res(true); };
    });
  }
  let toastT = null;
  function toast(msg, ms) {
    const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.add('hidden'), ms || 2600);
  }

  $('#aboutBtn').onclick = () => {
    closeDrawer();
    modal(`<div class="m-title">Sentisphere v1.0</div>
      <div class="about">
        <p>Your travel photos on a globe. Photos are compressed and kept only on this phone. Videos stay in your Google Drive and are only linked.</p>
        <h4>Map</h4><p>Map library: MapLibre GL JS (BSD-3-Clause). Map tiles: OpenFreeMap. Map data © OpenMapTiles, © OpenStreetMap contributors (ODbL).</p>
        <h4>Places</h4><p>City data © GeoNames (CC BY 4.0) via all-the-cities (MIT). Country names from i18n-iso-countries (MIT). Offline outline: Natural Earth (public domain) via world-atlas (ISC).</p>
        <h4>Photos</h4><p>Compression uses Android's built-in image encoders (libwebp / libjpeg-turbo, open source).</p>
      </div>
      <div class="m-row"><button class="pill accent" id="abClose">Close</button></div>`);
    $('#abClose').onclick = closeModal;
  };

  // ---------- Back button (called by Android) ----------
  window.ssBack = function () {
    if (!$('#modal').classList.contains('hidden')) { const c = $('#maCancel') || $('#mvCancel') || $('#mcNo') || $('#abClose'); c ? c.click() : closeModal(); return true; }
    if (pick) { $('#pickCancel').click(); return true; }
    if (viewer) { closeViewer(); return true; }
    if (!$('#fabMenu').classList.contains('hidden')) { closeFab(); return true; }
    if ($('#drawer').classList.contains('open')) { closeDrawer(); return true; }
    if (sheet && sheet.select) { sheet.select = false; sheet.sel.clear(); renderSheet(); return true; }
    if (sheet) { closeSheet(); return true; }
    return false;
  };

  function refresh() {
    renderStats(); renderMarkers();
    if ($('#drawer').classList.contains('open')) renderDrawer();
    if (sheet) renderSheet();
    if (viewer) renderViewer();
  }

  // ---------- Browser test bridge (not used on Android) ----------
  function mockBridge() {
    const LS = 'ss-mock';
    const sample = [
      ['lp', 19.886, 102.135, '2025-03-14'], ['lp', 19.89, 102.14, '2025-03-15'], ['lp', 19.79, 101.99, '2025-03-15'],
      ['vte', 17.966, 102.6, '2025-03-18'], ['dxb', 25.197, 55.274, '2024-12-01'], ['mnl', 14.58, 121.0, '2024-08-20'],
      ['none', null, null, '2025-01-05'], ['none', null, null, null],
    ];
    const colors = { lp: '#d77a4a', vte: '#5a8fd7', dxb: '#d7b04a', mnl: '#4ad79a', none: '#888' };
    function img(c, w, h, label) {
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const x = cv.getContext('2d');
      const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, c); g.addColorStop(1, '#222'); x.fillStyle = g; x.fillRect(0, 0, w, h);
      x.fillStyle = '#fff'; x.font = Math.round(h / 8) + 'px sans-serif'; x.fillText(label, w / 10, h / 2); return cv.toDataURL('image/jpeg', 0.7);
    }
    return {
      loadData: () => localStorage.getItem(LS) || '',
      saveData: (s) => localStorage.setItem(LS, s),
      deleteFiles: () => {},
      openExternal: (u) => window.open(u, '_blank'),
      cacheThumb: () => {},
      pickPhotos: (known) => {
        const k = JSON.parse(known);
        setTimeout(() => {
          ssImport.start(sample.length);
          sample.forEach((s, i) => setTimeout(() => {
            const key = 'IMG_' + i + '.jpg|' + (1000 + i);
            if (k.includes(key)) { ssImport.photo({ skipped: true }); }
            else ssImport.photo({ id: uid(), key, file: img(colors[s[0]], 800, 600, s[0] + ' ' + i), thumb: img(colors[s[0]], 200, 150, s[0] + ' ' + i), w: 800, h: 600, lat: s[1], lng: s[2], taken: s[3] ? Date.parse(s[3]) : null });
            if (i === sample.length - 1) setTimeout(() => ssImport.done(), 100);
          }, 60 * i));
        }, 200);
      },
    };
  }

  // ---------- Start ----------
  renderStats();
  startMap();
  try { B.ready && B.ready(); } catch (e) {}
})();
