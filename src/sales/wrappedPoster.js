// ─── "BMP Supplies Wrapped" one-page poster (Fun facts → 🎨 Wrapped poster) ────
// Inspired by the "My Slack Wrapped" trend: big type, frosted tiles, flowing ribbons — in BMP colours
// (charcoal with gold / straw / moss / river ribbons). 1080×1350 (Instagram / LinkedIn portrait).
// Every text on it can be edited before downloading. No dollar figures; lists are ranked without counts.
import { n0, n1, EST } from "./funFacts";

const W = 1080, H = 1350;
const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const clip = (s, n) => { s = String(s || ""); return s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s; };
// Font size that fits `text` into `width` (rough average glyph width for a bold sans)
const fit = (text, width, max, k = 0.6) => Math.min(max, Math.floor(width / Math.max(1, String(text).length * k)));

/** Starting texts from the facts (all editable on the page). periodLabel e.g. "2026" or "FY2026"; range e.g. "Jan – Dec 2026" */
export function posterDefaults(f, p = {}, { periodLabel, range }) {
  const fields = f.sy ? f.sy / (150 * 65) : 0;
  const soil = f.sy ? f.sy * 0.836127 / 10000 * EST.bareSoilTPerHa * EST.blanketCut : 0;
  const day = f.busiestDay ? new Date(f.busiestDay.date + "T12:00").toLocaleDateString("en-CA", { month: "short", day: "numeric" }) : "";
  return {
    pill: periodLabel,
    sub: "Brooks & Calgary, AB",
    destTitle: "Top Destinations", destNote: "deliveries",
    dest: f.cities.slice(0, 5).map(c => `${c.city}${c.region ? ", " + c.region : ""}`),
    prodTitle: "Top Products", prodNote: "most ordered",
    prod: (f.topProducts || []).slice(0, 5),
    t1Label: fields ? "Slopes Covered" : "Communities", t1Big: fields ? n0(fields) : n0(f.cities.length), t1Small: fields ? "football fields of blanket" : "received BMP products",
    t2Label: "Peak Month", t2Big: f.busiestMonth || "—", t2Small: f.busiestWeekday ? `${f.busiestWeekday} are busiest` : "",
    t3Label: "Furthest Delivery", t3Big: p.furthest ? `${n0(p.furthest.km)} km` : "—", t3Small: p.furthest ? p.furthest.label : "",
    s1Label: "Smallest Town", s1Big: p.smallest ? p.smallest.label.split(",")[0] : "—", s1Small: p.smallest ? `pop. ${n0(p.smallest.pop)} — we ship there` : "",
    s2Label: "Around the World", s2Big: p.totalKm ? `${n1(p.totalKm / 40075)}×` : "—", s2Small: "every delivery added up",
    s3Label: "Busiest Day", s3Big: day || "—", s3Small: f.busiestDay ? `(${n0(f.busiestDay.orders)} orders)` : "",
    persona: "The Spring Rush Champions",
    footer: [soil >= 1 && `~${n0(soil)} t of soil kept in place`, f.cities.length && `${n0(f.cities.length)} communities`, "2 locations"].filter(Boolean).join(" · "),
    range,
  };
}

/** The poster as an SVG string. logo = data URL of the BMP logo (shown white) */
export function posterSVG(d, logo = "") {
  const tile = (x, y, w, h, grad, label, big, small, dark = false) => {
    const ink = dark ? "#1a1712" : "#ffffff", sub = dark ? "rgba(26,23,18,.75)" : "rgba(255,255,255,.78)";
    return `<g>
      <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="30" fill="${grad}" ${grad.startsWith("url") ? "" : 'stroke="rgba(255,255,255,.16)" stroke-width="2"'}/>
      <text x="${x + 28}" y="${y + 50}" font-size="26" font-weight="700" fill="${ink}">${esc(label)}</text>
      <text x="${x + 28}" y="${y + (h > 175 ? 128 : 96)}" font-size="${fit(big, w - 56, h > 175 ? 76 : 42, 0.62)}" font-weight="900" fill="${ink}" letter-spacing="-1">${esc(big)}</text>
      <text x="${x + 28}" y="${y + h - (h > 175 ? 26 : 22)}" font-size="${fit(small, w - 56, 22, 0.52)}" fill="${sub}">${esc(small)}</text>
    </g>`;
  };
  const list = (x, y, title, note, items) => `<g>
      <rect x="${x}" y="${y}" width="455" height="330" rx="30" fill="rgba(255,255,255,.07)" stroke="rgba(255,255,255,.18)" stroke-width="2"/>
      <text x="${x + 30}" y="${y + 56}" font-size="34" font-weight="800" fill="#fff">${esc(title)}<tspan font-size="21" font-weight="500" fill="#d8b46a" dx="12">${esc(note)}</tspan></text>
      ${items.slice(0, 5).map((it, i) => `<text x="${x + 32}" y="${y + 112 + i * 49}" font-size="27" font-weight="800" fill="#d8b46a">${i + 1}</text>
      <text x="${x + 72}" y="${y + 112 + i * 49}" font-size="${fit(clip(it, 28), 360, 27, 0.55)}" font-weight="600" fill="#fff">${esc(clip(it, 28))}</text>`).join("")}
    </g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="'Helvetica Neue', Helvetica, Arial, sans-serif">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1c1915"/><stop offset="1" stop-color="#0f0d0b"/></linearGradient>
    <linearGradient id="rib1" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f2c14e"/><stop offset=".5" stop-color="#e08a2e"/><stop offset="1" stop-color="#7a9a3a"/></linearGradient>
    <linearGradient id="rib2" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#2f7fa8"/><stop offset=".55" stop-color="#5fae6b"/><stop offset="1" stop-color="#e8d07a"/></linearGradient>
    <linearGradient id="g1" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f0b443"/><stop offset="1" stop-color="#d9662b"/></linearGradient>
    <linearGradient id="g2" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#b9d86a"/><stop offset="1" stop-color="#4fa36b"/></linearGradient>
    <linearGradient id="g3" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#5aa7d6"/><stop offset="1" stop-color="#2d5f9a"/></linearGradient>
    <filter id="blur" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="40"/></filter>
    <filter id="soft"><feGaussianBlur stdDeviation="6"/></filter>
    <filter id="white"><feColorMatrix type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 1 0"/></filter>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <circle cx="980" cy="560" r="170" fill="#e08a2e" opacity=".35" filter="url(#blur)"/>
  <circle cx="60" cy="760" r="160" fill="#5fae6b" opacity=".28" filter="url(#blur)"/>
  <circle cx="160" cy="1300" r="200" fill="#2f7fa8" opacity=".35" filter="url(#blur)"/>
  <path d="M560,-40 C700,120 880,40 1120,180 L1120,-40 Z" fill="url(#rib1)" opacity=".95"/>
  <path d="M640,-40 C760,170 930,90 1120,260" fill="none" stroke="url(#rib2)" stroke-width="70" stroke-linecap="round" opacity=".85" filter="url(#soft)"/>
  <path d="M-40,1180 C200,1120 380,1300 640,1260 S1000,1180 1140,1300 L1140,1400 L-40,1400 Z" fill="url(#rib2)" opacity=".8"/>
  <path d="M-40,1250 C240,1210 420,1370 700,1330" fill="none" stroke="url(#rib1)" stroke-width="46" stroke-linecap="round" opacity=".85"/>

  ${logo ? `<image href="${logo}" x="70" y="62" height="54" width="160" preserveAspectRatio="xMinYMid meet" filter="url(#white)"/>` : `<text x="70" y="102" font-size="34" font-weight="900" fill="#fff">BMP SUPPLIES</text>`}
  <rect x="248" y="66" width="${Math.max(110, String(d.pill).length * 19 + 40)}" height="48" rx="24" fill="#f2c14e"/>
  <text x="${248 + Math.max(110, String(d.pill).length * 19 + 40) / 2}" y="99" font-size="26" font-weight="800" fill="#1a1712" text-anchor="middle">${esc(d.pill)}</text>
  <line x1="${270 + Math.max(110, String(d.pill).length * 19 + 40)}" y1="70" x2="${270 + Math.max(110, String(d.pill).length * 19 + 40)}" y2="110" stroke="rgba(255,255,255,.4)" stroke-width="2"/>
  <text x="${292 + Math.max(110, String(d.pill).length * 19 + 40)}" y="99" font-size="25" fill="#d8b46a">${esc(d.sub)}</text>

  <text x="66" y="262" font-size="118" font-weight="900" fill="#fff" letter-spacing="-4">BMP Supplies</text>
  <text x="66" y="382" font-size="132" font-weight="900" fill="#fff" letter-spacing="-5">Wrapped</text>

  ${list(70, 430, d.destTitle, d.destNote, d.dest)}
  ${list(555, 430, d.prodTitle, d.prodNote, d.prod)}

  ${tile(70, 790, 300, 200, "url(#g1)", d.t1Label, d.t1Big, d.t1Small, true)}
  ${tile(390, 790, 300, 200, "url(#g2)", d.t2Label, d.t2Big, d.t2Small, true)}
  ${tile(710, 790, 300, 200, "url(#g3)", d.t3Label, d.t3Big, d.t3Small)}
  ${tile(70, 1010, 300, 160, "rgba(255,255,255,.08)", d.s1Label, d.s1Big, d.s1Small)}
  ${tile(390, 1010, 300, 160, "rgba(255,255,255,.08)", d.s2Label, d.s2Big, d.s2Small)}
  ${tile(710, 1010, 300, 160, "rgba(255,255,255,.08)", d.s3Label, d.s3Big, d.s3Small)}

  <text x="70" y="1214" font-size="25" font-weight="800" fill="#f2c14e" letter-spacing="2">BMP PERSONALITY</text>
  <text x="66" y="1276" font-size="${fit(d.persona, 950, 70, 0.56)}" font-weight="900" fill="#fff" letter-spacing="-2">${esc(d.persona)}</text>
  <text x="70" y="1318" font-size="${fit(d.footer, 680, 22, 0.5)}" fill="rgba(255,255,255,.8)">${esc(d.footer)}</text>
  <text x="1010" y="1318" font-size="22" fill="rgba(255,255,255,.8)" text-anchor="end">${esc(d.range)}</text>
</svg>`;
}

export const toDataURL = url => fetch(url).then(r => r.blob()).then(b => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(b); }));

/** SVG → PNG download */
export async function downloadPoster(svg, fileName) {
  const img = new Image();
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  c.getContext("2d").drawImage(img, 0, 0, W, H); URL.revokeObjectURL(url);
  const blob = await new Promise(res => c.toBlob(res, "image/png"));
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = fileName; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
