// ─── Fun facts (Reports → Sales → "Fun facts for posts") ─────────────────────
// Generic, shareable numbers for Canva / LinkedIn / email — comparisons rather than "we sold N rolls" and no
// dollars. Worked out from the order confirmations (+ quotes) of a fiscal or calendar year. Places use
// OpenStreetMap (position + population, looked up once per city, saved in config/geoCache).
import { orderCurrency } from "./salesUtils";

const up = s => String(s || "").trim().toUpperCase();
export const n0 = n => Math.round(n).toLocaleString("en-CA");
export const n1 = n => (n >= 10 ? n0(n) : n.toFixed(1).replace(/\.0$/, ""));
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];

export const HOMES = { Brooks: [50.5642, -111.8989], Calgary: [51.0447, -114.0719] };
export function km([a, b], [c, d]) {
  const R = 6371, r = x => (x * Math.PI) / 180, dLat = r(c - a), dLon = r(d - b);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Products (by SKU pattern)
function roll(sku) { // erosion control blanket roll: width 8'/16', 100/200 sq yd, jumbo = ×5
  const m = up(sku).match(/^BMP-?[A-Z]+(08|16)(JR)?$/); if (!m) return null;
  const w = m[1] === "16" ? 16 : 8, sy = (w === 16 ? 200 : 100) * (m[2] ? 5 : 1);
  return { sy, ft: (sy * 9) / w };
}
const wattleFt = sku => { const s = up(sku); return /W-?0925/.test(s) ? 25 : /W-?1220/.test(s) ? 20 : null; };
const isCurtain = sku => /^(TBC|OCB)/.test(up(sku));          // 50' sections
const isDrainProtection = sku => /^(4CBD|SSC|DDS|DGD)/.test(up(sku)); // donuts, silt sacks, drain guards

// Yardsticks
const CFL_FIELD_SY = 150 * 65;          // Canadian football field incl. end zones
const NHL_RINK_SY = (200 * 85) / 9;     // 200' × 85'
const PRINCES_ISLAND_HA = 20;           // Prince's Island Park, Calgary
const CALGARY_BANFF_KM = 128, BROOKS_CALGARY_KM = 190, CALGARY_EDMONTON_KM = 300, TRANS_CANADA_KM = 7821, EARTH_KM = 40075;
const CN_TOWER_M = 553, CALGARY_TOWER_M = 191, EVEREST_M = 8849;
const PALLET_M = 0.144, TRUCK_M = 22, PALLETS_PER_TRUCK = 26;

/** All the facts for one period. orders: enriched orders · products: price list (pallet sizes, names) */
export function computeFacts({ orders, quotes = [], products = [], from, to }) {
  const yo = orders.filter(o => o.date >= from && o.date <= to);
  const before = orders.filter(o => o.date < from);
  const prodBy = new Map(products.map(p => [up(p.sku), p]));
  const f = { orders: yo.length, hasEarlierData: before.length > 0 };

  const cities = new Map(), provinces = new Set(), states = new Set();
  yo.forEach(o => {
    if (!o.city) return;
    const k = `${o.city}|${o.region || ""}|${o.country || ""}`;
    const c = cities.get(k) || { city: o.city, region: o.region || "", country: o.country || "", orders: 0 };
    c.orders++; cities.set(k, c);
    const r = up(o.region);
    if (o.country === "US") states.add(r); else if (r) provinces.add(r);
  });
  f.cities = [...cities.values()].sort((a, b) => b.orders - a.orders);
  f.provinces = [...provinces]; f.states = [...states];
  f.usOrders = yo.filter(o => o.country === "US" || orderCurrency(o) === "USD").length;

  let sy = 0, blanketFt = 0, wft = 0, sections = 0, drains = 0, pallets = 0, zoneM2 = 0;
  const prodCount = new Map();
  yo.forEach(o => (o.lines || []).forEach(l => {
    const q = l.qty || 0, sku = up(l.sku); if (!q || !sku) return;
    const r = roll(sku); if (r) { sy += r.sy * q; blanketFt += r.ft * q; }
    const w = wattleFt(sku); if (w) wft += w * q;
    if (isCurtain(sku)) sections += q;
    if (isDrainProtection(sku)) drains += q;
    const pal = parseFloat(prodBy.get(sku)?.pallet); if (pal > 0) pallets += q / pal;
    if (!/^(CUSTOM|LABELS)$/.test(sku)) { const c = prodCount.get(sku) || { sku, orders: new Set(), desc: l.desc }; c.orders.add(o.orderNo); prodCount.set(sku, c); }
  }));
  // Turbidity curtain: each order ≈ one job; its curtain as a half-circle off the shore encloses L² ÷ 2π
  yo.forEach(o => { const sec = (o.lines || []).reduce((n, l) => n + (isCurtain(l.sku) ? (l.qty || 0) : 0), 0); if (sec) { const L = sec * 50 * 0.3048; zoneM2 += (L * L) / (2 * Math.PI); } });
  Object.assign(f, { sy, blanketFt, wft, sections, drains, pallets, zoneM2 });
  const top = [...prodCount.values()].sort((a, b) => b.orders.size - a.orders.size)[0];
  const nameOf = c => prodBy.get(c.sku)?.description || prodBy.get(c.sku)?.product || c.desc || c.sku;
  f.topProduct = top ? (prodBy.get(top.sku)?.product || prodBy.get(top.sku)?.description || top.desc || top.sku) : null;
  // Top 5 products by number of orders (names only — no quantities) for the Wrapped poster
  f.topProducts = [...prodCount.values()].sort((a, b) => b.orders.size - a.orders.size).slice(0, 5).map(nameOf);

  const per = new Map(); yo.forEach(o => { const k = o.cust?.key; if (k) per.set(k, (per.get(k) || 0) + 1); });
  const seen = new Set(before.map(o => o.cust?.key));
  f.customers = per.size; f.repeat = [...per.values()].filter(n => n >= 2).length;
  f.newCustomers = [...per.keys()].filter(k => !seen.has(k)).length;
  const byMonth = Array(12).fill(0), byDay = new Map(), byWeekday = Array(7).fill(0);
  yo.forEach(o => { byMonth[+o.date.slice(5, 7) - 1]++; byDay.set(o.date, (byDay.get(o.date) || 0) + 1); byWeekday[new Date(o.date + "T12:00").getDay()]++; });
  const bm = byMonth.indexOf(Math.max(...byMonth)), bw = byWeekday.indexOf(Math.max(...byWeekday));
  f.busiestMonth = yo.length ? MONTHS[bm] : null;
  f.busiestWeekday = yo.length ? DAYS[bw] : null;
  const bd = [...byDay.entries()].sort((a, b) => b[1] - a[1])[0];
  f.busiestDay = bd ? { date: bd[0], orders: bd[1] } : null;
  f.quotes = quotes.filter(q => { const d = q.savedDate ? new Date(q.savedDate) : null; if (q.saved === false || !d || isNaN(d)) return false; const s = d.toISOString().slice(0, 10); return s >= from && s <= to; }).length;
  let wd = 0; for (let d = new Date(from + "T12:00"), end = new Date(to + "T12:00"); d <= end && d <= new Date(); d.setDate(d.getDate() + 1)) if (d.getDay() % 6) wd++;
  f.workdays = wd;
  return f;
}

/** Place facts need positions/populations: places = { cityKey: { pos: [lat, lon], pop } } */
export function placeFacts(f, places) {
  const list = f.cities.map(c => ({ ...c, ...(places[cityKey(c)] || {}) })).filter(c => c.pos);
  if (!list.length) return {};
  const dist = c => Math.min(km(c.pos, HOMES.Brooks), km(c.pos, HOMES.Calgary));
  const label = c => `${c.city}${c.region ? ", " + c.region : ""}`;
  const far = [...list].sort((a, b) => dist(b) - dist(a))[0];
  const total = list.reduce((s, c) => s + dist(c) * c.orders, 0);
  const withPop = list.filter(c => c.pop > 0).sort((a, b) => a.pop - b.pop);
  return {
    furthest: far && dist(far) > 50 ? { label: label(far), km: dist(far) } : null,
    north: label([...list].sort((a, b) => b.pos[0] - a.pos[0])[0]), south: label([...list].sort((a, b) => a.pos[0] - b.pos[0])[0]),
    east: label([...list].sort((a, b) => b.pos[1] - a.pos[1])[0]), west: label([...list].sort((a, b) => a.pos[1] - b.pos[1])[0]),
    totalKm: total,
    smallest: withPop[0] ? { label: label(withPop[0]), pop: withPop[0].pop } : null,
    biggest: withPop.length ? { label: label(withPop[withPop.length - 1]), pop: withPop[withPop.length - 1].pop } : null,
    popKnown: withPop.length,
  };
}

// ── Effectiveness estimates (typical published figures, rounded conservatively — always shown as estimates) ──
export const EST = {
  bareSoilTPerHa: 50,      // tonnes of soil a bare construction slope can lose per hectare in a season
  blanketCut: 0.9,         // erosion control blankets cut that by ~90%
  wattleSpacingM: 5,       // wattles are laid across a slope about every 5 m — each guards the strip above it
  drainKgPerSeason: 50,    // sediment one catch basin donut / silt sack / drain guard holds back in a season
  dumpTruckT: 15, wheelbarrowKg: 100, olympicPoolM2: 1250,
};

// The list shown on the page: { group, emoji, headline, line, quantity } — quantity = shows how much we sold
export function factList(f, p = {}) {
  const out = [], add = (group, emoji, headline, line, quantity = false, note = "") => out.push({ group, emoji, headline, line, quantity, note });
  if (f.sy) {
    add("Coverage", "🏈", `${n0(f.sy / CFL_FIELD_SY)} football fields`, `Enough erosion control blanket to cover ${n0(f.sy / CFL_FIELD_SY)} Canadian football fields, end zones and all.`);
    add("Coverage", "🏒", `${n0(f.sy / NHL_RINK_SY)} hockey rinks`, `…or ${n0(f.sy / NHL_RINK_SY)} NHL hockey rinks.`);
    const ha = f.sy * 0.836127 / 10000;
    add("Coverage", "🌳", `${n1(ha / PRINCES_ISLAND_HA)}× Prince's Island Park`, `${n0(ha)} hectares of slopes protected — ${n1(ha / PRINCES_ISLAND_HA)} times the size of Calgary's Prince's Island Park.`);
    const bk = f.blanketFt * 0.3048 / 1000;
    add("Distance", "🛣️", `${n0(bk)} km of blanket`, bk >= CALGARY_BANFF_KM ? `Unrolled end to end, our blankets would stretch from Calgary to Banff ${n1(bk / CALGARY_BANFF_KM)} times.` : `Unrolled end to end, our blankets would stretch ${n1(bk)} km.`);
  }
  if (f.wft) { const k = f.wft * 0.3048 / 1000; add("Distance", "🌾", `${n1(k)} km of wattles`, k >= CALGARY_EDMONTON_KM / 3 ? `Laid end to end, our straw wattles would reach ${n1(k / BROOKS_CALGARY_KM)} times from Brooks to Calgary.` : `Stood on end, our straw wattles would be ${n1(k * 1000 / EVEREST_M)} times taller than Mount Everest.`); }
  if (f.sections) { const m = f.sections * 50 * 0.3048; add("Distance", "🌊", `${n1(m / CN_TOWER_M)} CN Towers`, `Our turbidity curtain and boom, stood up end to end, would be as tall as ${n1(m / CN_TOWER_M)} CN Towers (or ${n0(m / CALGARY_TOWER_M)} Calgary Towers).`); }
  if (f.pallets >= 1) {
    const h = f.pallets * PALLET_M;
    if (h >= CALGARY_TOWER_M) add("Shipping", "🪵", `${n1(h / CALGARY_TOWER_M)} Calgary Towers of pallets`, `Stack every empty pallet we shipped and it would tower ${n1(h / CALGARY_TOWER_M)}× higher than the Calgary Tower.`);
    else add("Shipping", "🪵", `${n0(h)} m of pallets`, `Stack every empty pallet we shipped and the pile would be ${n0(h)} metres tall.`);
    const L = f.pallets / PALLETS_PER_TRUCK * TRUCK_M;
    add("Shipping", "🚛", L >= 1000 ? `${n1(L / 1000)} km of trucks` : `${n0(L)} m of trucks`, `Our truckloads, parked bumper to bumper, would make a convoy ${L >= 1000 ? n1(L / 1000) + " km" : n0(L) + " metres"} long.`);
  }
  if (f.drains) add("Coverage", "🍩", `${n0(f.drains)} storm drains protected`, `Catch basin donuts, silt sacks and drain guards kept sediment out of ${n0(f.drains)} storm drains.`, true);
  // Effectiveness (estimates)
  if (f.sy) {
    const ha = f.sy * 0.836127 / 10000, t = ha * EST.bareSoilTPerHa * EST.blanketCut;
    if (t >= 1) add("Effectiveness (estimates)", "⛰️", `~${n0(t)} tonnes of soil saved`, `Our erosion control blankets kept an estimated ${n0(t)} tonnes of soil on the slopes — about ${n0(t / EST.dumpTruckT)} dump truck loads that didn't wash away.`, false, `Estimate: a bare slope can lose ~${EST.bareSoilTPerHa} t/ha in a season; blankets cut that by ~${EST.blanketCut * 100}%.`);
  }
  if (f.wft) { const ha = f.wft * 0.3048 * EST.wattleSpacingM / 10000; if (ha >= 0.1) add("Effectiveness (estimates)", "🌾", `~${n1(ha)} hectares of slope guarded`, `Our straw wattles guarded an estimated ${n1(ha)} hectares of slope, catching sediment before it reached the bottom.`, false, `Estimate: wattles are laid about every ${EST.wattleSpacingM} m down a slope; each guards the strip above it.`); }
  if (f.drains) { const t = f.drains * EST.drainKgPerSeason / 1000; add("Effectiveness (estimates)", "🌧️", `~${n1(t)} tonnes kept out of storm drains`, `Our catch basin protection kept an estimated ${n1(t)} tonnes of sediment out of storm sewers, rivers and lakes — about ${n0(t * 1000 / EST.wheelbarrowKg)} wheelbarrows full.`, false, `Estimate: ~${EST.drainKgPerSeason} kg held back per drain per season (donuts, silt sacks, drain guards).`); }
  if (f.zoneM2) add("Effectiveness (estimates)", "💧", `~${n1(f.zoneM2 / 10000)} hectares of water work zones`, `Our turbidity curtains fenced off an estimated ${n1(f.zoneM2 / 10000)} hectares of in-water work zones — about ${n0(f.zoneM2 / EST.olympicPoolM2)} Olympic swimming pools of water kept clear around them.`, false, "Estimate: each order is one job, its curtain set in a half-circle out from shore.");
  if (f.cities.length) add("Places", "📍", `${n0(f.cities.length)} cities & towns`, `BMP products went to ${n0(f.cities.length)} communities in ${[f.provinces.length && `${f.provinces.length} ${f.provinces.length > 1 ? "provinces & territories" : "province"}`, f.states.length && `${f.states.length} US state${f.states.length > 1 ? "s" : ""}`].filter(Boolean).join(" and ")}.`);
  if (p.smallest && p.popKnown >= 2) add("Places", "🏡", p.smallest.label, `Our smallest delivery stop: ${p.smallest.label}, population ${n0(p.smallest.pop)}. Big or small, we ship there.`);
  if (p.furthest) add("Places", "🧭", `${n0(p.furthest.km)} km away`, `Our furthest delivery went to ${p.furthest.label} — ${n1(p.furthest.km / BROOKS_CALGARY_KM)}× the drive from Brooks to Calgary.`);
  if (p.north && f.cities.length >= 3) add("Places", "🧊", "Four corners", `Furthest north: ${p.north} · south: ${p.south} · east: ${p.east} · west: ${p.west}.`);
  if (p.totalKm >= EARTH_KM / 2) add("Places", "🌍", `${n1(p.totalKm / EARTH_KM)}× around the world`, `Add up every delivery, door to door as the crow flies, and our products travelled ${n1(p.totalKm / EARTH_KM)} times around the Earth (${n1(p.totalKm / TRANS_CANADA_KM)} trips along the whole Trans-Canada Highway).`);
  if (f.usOrders) add("Places", "🌎", `${n0(f.usOrders)} border crossings`, `Our products crossed the border ${n0(f.usOrders)} times${f.states.length ? `, into ${f.states.length} US state${f.states.length > 1 ? "s" : ""}` : ""}.`, true);
  if (f.cities[0]) add("Places", "🏙️", `${f.cities[0].city}`, `Our most-shipped-to city: ${f.cities[0].city}${f.cities[0].region ? ", " + f.cities[0].region : ""}.`);
  if (f.customers) {
    add("People", "🤝", `${n0(f.customers)} customers`, f.hasEarlierData && f.newCustomers ? `We worked with ${n0(f.customers)} customers — ${n0(f.newCustomers)} of them for the very first time. Welcome!` : `We worked with ${n0(f.customers)} customers. Thank you, every one of you.`, true);
    if (f.repeat) add("People", "🔁", `${Math.round(f.repeat / f.customers * 100)}% came back`, `${Math.round(f.repeat / f.customers * 100)}% of our customers ordered more than once.`);
  }
  if (f.quotes && f.workdays) { const h = f.workdays * 8 / f.quotes; add("People", "📄", h < 1 ? `A quote every ${Math.max(1, Math.round(h * 60))} minutes` : `A quote every ${n1(h)} hours`, `On an average working day, the team sent out a quote every ${h < 1 ? Math.max(1, Math.round(h * 60)) + " minutes" : n1(h) + " working hours"}.`); }
  if (f.busiestWeekday) add("Rhythm", "📅", `${f.busiestWeekday}`, `${f.busiestWeekday} were our busiest day of the week.`);
  if (f.busiestMonth) add("Rhythm", "☀️", f.busiestMonth, `${f.busiestMonth} was our busiest month of the year.`);
  if (f.busiestDay) { const d = new Date(f.busiestDay.date + "T12:00").toLocaleDateString("en-CA", { month: "long", day: "numeric" }); add("Rhythm", "⚡", `${d} (${n0(f.busiestDay.orders)} orders)`, `Our busiest single day was ${d} — ${n0(f.busiestDay.orders)} orders in one day.`); }
  if (f.topProduct) add("Rhythm", "⭐", f.topProduct, `Our most-ordered product: ${f.topProduct}.`);
  return out;
}

// ── Looking places up on OpenStreetMap (position + population), 1 per second, saved as we go ──
export const cityKey = c => `${c.city}|${c.region}|${c.country}`;
export async function lookupPlaces(cities, cache = {}, { onProgress = () => {}, onFound = () => {}, save = async () => {}, stopped = () => false } = {}) {
  const todo = cities.filter(c => { const e = cache[cityKey(c)]; return !e || e.pop === undefined; });
  let fresh = {}, blocked = false;
  const flush = async () => { if (Object.keys(fresh).length) { const f = fresh; fresh = {}; try { await save(f); } catch { /* next time */ } } };
  for (let i = 0; i < todo.length && !blocked; i++) {
    if (stopped()) break;
    const c = todo[i], k = cityKey(c);
    onProgress(i + 1, todo.length);
    try {
      const q = encodeURIComponent(`${c.city}, ${c.region}, ${c.country === "US" ? "USA" : "Canada"}`);
      const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&extratags=1&q=${q}`, { headers: { Accept: "application/json" } });
      if (r.status === 429 || r.status === 403) blocked = true;
      const j = r.ok ? await r.json() : [];
      if (r.ok) {
        const hit = j[0], pop = parseInt(String(hit?.extratags?.population || "").replace(/[^0-9]/g, "")) || 0;
        const e = hit ? { pos: [+(+hit.lat).toFixed(4), +(+hit.lon).toFixed(4)], pop } : { pos: cache[k]?.pos || null, pop: 0 };
        fresh[k] = e; onFound(k, e);
      }
    } catch { blocked = true; }
    if ((i + 1) % 10 === 0) await flush();
    await new Promise(res => setTimeout(res, 1100)); // OpenStreetMap asks for 1 lookup per second
  }
  await flush();
  return !blocked;
}
