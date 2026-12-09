// ─── Reports → Fun facts for posts ───────────────────────────────────────────
// Replaced "BMP Supplies Wrapped" (Paul makes the graphics in Canva now). Pick a fiscal or calendar year →
// a list of fun, generic facts with a Copy button each. Facts marked "shows a quantity" reveal how much we
// sold — leave those out of anything customers will see. Places: OpenStreetMap lookups saved in config/geoCache.
import { useEffect, useMemo, useState } from "react";
import { doc, onSnapshot, setDoc } from "firebase/firestore";
import { computeFacts, placeFacts, factList, lookupPlaces, cityKey } from "./funFacts";
import { fyOf, fyStart, fyEnd, today } from "./salesUtils";
import { posterDefaults, posterSVG, downloadPoster, toDataURL } from "./wrappedPoster";
import logoUrl from "../assets/bmp-logo.png";

export default function FunFactsReport({ T, db, orders, quotes = [], products = [] }) {
  const t = today(), fyNow = fyOf(t);
  const periods = useMemo(() => {
    const fys = [...new Set([fyNow, ...orders.map(o => fyOf(o.date))])].sort((a, b) => b - a);
    const yrs = [...new Set([+t.slice(0, 4), ...orders.map(o => +o.date.slice(0, 4))])].sort((a, b) => b - a);
    return [...fys.map(y => ({ k: "fy" + y, label: `Fiscal Year ${y} (Dec 1, ${y - 1} – Nov 30, ${y})`, from: fyStart(y), to: fyEnd(y) })),
      ...yrs.map(y => ({ k: "cy" + y, label: `Calendar ${y} (Jan 1 – Dec 31)`, from: `${y}-01-01`, to: `${y}-12-31` }))];
  }, [orders]); // eslint-disable-line
  const [pk, setPk] = useState(() => "fy" + (+t.slice(5, 7) === 12 || +t.slice(5, 7) === 1 ? fyNow - 1 : fyNow));
  const period = periods.find(p => p.k === pk) || periods[0];
  const [geo, setGeo] = useState(null); // { places: {key: {pos, pop}}, map: {key: [lat, lon]} (older position-only copies) }
  const [found, setFound] = useState({});
  const [busy, setBusy] = useState("");
  const [copied, setCopied] = useState("");
  const [poster, setPoster] = useState(false), [edits, setEdits] = useState({}), [logo, setLogo] = useState("");
  useEffect(() => { toDataURL(logoUrl).then(setLogo).catch(() => {}); }, []);
  useEffect(() => setEdits({}), [pk]);
  useEffect(() => onSnapshot(doc(db, "config", "geoCache"), s => setGeo(s.exists() ? s.data() : {}), () => setGeo({})), [db]);

  const facts = useMemo(() => computeFacts({ orders, quotes, products, from: period.from, to: period.to }), [orders, quotes, products, period]);
  const places = useMemo(() => {
    if (!geo) return {};
    const out = {};
    Object.entries(geo.map || {}).forEach(([k, pos]) => { out[k] = { pos }; });
    Object.entries(geo.places || {}).forEach(([k, v]) => { out[k] = { ...out[k], ...v, pos: v.pos || out[k]?.pos }; });
    Object.entries(found).forEach(([k, v]) => { out[k] = { ...out[k], ...v, pos: v.pos || out[k]?.pos }; });
    return out;
  }, [geo, found]);
  const citySig = facts.cities.map(cityKey).join(";");
  useEffect(() => {
    if (geo === null) return;
    let stop = false;
    lookupPlaces(facts.cities, places, {
      stopped: () => stop,
      onProgress: (i, n) => !stop && setBusy(`Looking up towns on OpenStreetMap (positions & populations)… ${i} of ${n} — first time only`),
      onFound: (k, e) => !stop && setFound(f => ({ ...f, [k]: e })),
      save: fresh => setDoc(doc(db, "config", "geoCache"), { places: fresh }, { merge: true }),
    }).finally(() => { if (!stop) setBusy(""); });
    return () => { stop = true; setBusy(""); };
  }, [citySig, geo === null]); // eslint-disable-line
  const p = useMemo(() => placeFacts(facts, places), [facts, places]);
  const list = factList(facts, p);
  const groups = [...new Set(list.map(x => x.group))];
  const copy = (txt, k) => { navigator.clipboard?.writeText(txt); setCopied(k); setTimeout(() => setCopied(""), 1500); };
  const allText = list.filter(x => !x.quantity).map(x => `${x.emoji} ${x.line}`).join("\n");
  const isFy = period.k.startsWith("fy"), yr = +period.k.slice(2);
  const pd = { ...posterDefaults(facts, p, { periodLabel: isFy ? `FY${yr}` : String(yr), range: isFy ? `Dec ${yr - 1} – Nov ${yr}` : `Jan – Dec ${yr}` }), ...edits };
  const svg = poster ? posterSVG(pd, logo) : "";
  const setE = (k, v) => setEdits(e => ({ ...e, [k]: v }));
  const FIELDS = [["pill", "Year pill"], ["sub", "Next to the year"], ["t1Label", "Tile 1 title"], ["t1Big", "Tile 1 big"], ["t1Small", "Tile 1 small"], ["t2Label", "Tile 2 title"], ["t2Big", "Tile 2 big"], ["t2Small", "Tile 2 small"],
    ["t3Label", "Tile 3 title"], ["t3Big", "Tile 3 big"], ["t3Small", "Tile 3 small"], ["s1Label", "Small tile 1 title"], ["s1Big", "Small tile 1 big"], ["s1Small", "Small tile 1 small"],
    ["s2Label", "Small tile 2 title"], ["s2Big", "Small tile 2 big"], ["s2Small", "Small tile 2 small"], ["s3Label", "Small tile 3 title"], ["s3Big", "Small tile 3 big"], ["s3Small", "Small tile 3 small"],
    ["persona", "BMP personality"], ["footer", "Footer line"], ["range", "Dates (bottom right)"]];

  return <div style={{ flex: 1, minWidth: 0 }}>
    <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 6 }}>
      <div style={{ fontSize: 15, fontWeight: 600, color: T.text }}>🎉 Fun facts for posts</div>
      <select value={period.k} onChange={e => setPk(e.target.value)} style={{ height: 28, fontSize: 12 }}>{periods.map(x => <option key={x.k} value={x.k}>{x.label}</option>)}</select>
      <div style={{ flex: 1 }} />
      <button className="btn" onClick={() => setPoster(!poster)}>{poster ? "Hide poster" : "🎨 Wrapped poster"}</button>
      <button className="btn-gold" style={{ padding: "6px 14px", fontSize: 11 }} onClick={() => copy(allText, "all")}>{copied === "all" ? "Copied ✓" : "Copy all (customer-safe ones)"}</button>
    </div>
    <div style={{ fontSize: 11, color: T.tableHeadText, marginBottom: 12, lineHeight: 1.6 }}>
      Ready-made lines for Canva, LinkedIn or email — worked out from the order confirmations and quotes, no dollar figures. Most are comparisons, so they don't give away how much we sold;
      the ones marked <b style={{ color: "#e8a23a" }}>shows a quantity</b> do, so keep those for the team. Town populations come from OpenStreetMap.
      {busy && <div style={{ color: T.gold, fontWeight: 600, marginTop: 4 }}>{busy}</div>}
    </div>
    {poster && <div style={{ display: "flex", gap: 16, flexWrap: "wrap", marginBottom: 18, alignItems: "flex-start" }}>
      <div style={{ width: 432, maxWidth: "100%", boxShadow: "0 4px 18px rgba(0,0,0,.35)", borderRadius: 6, overflow: "hidden", lineHeight: 0 }} dangerouslySetInnerHTML={{ __html: svg.replace('width="1080" height="1350"', 'width="100%" height="100%"') }} />
      <div style={{ flex: 1, minWidth: 300 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 8 }}>
          <b style={{ fontSize: 13, color: T.text }}>BMP Supplies Wrapped poster</b>
          <span style={{ fontSize: 11, color: T.tableHeadText }}>1080 × 1350 — Instagram / LinkedIn portrait</span><div style={{ flex: 1 }} />
          {Object.keys(edits).length > 0 && <button className="btn" onClick={() => setEdits({})}>Undo my edits</button>}
          <button className="btn-gold" style={{ padding: "6px 14px", fontSize: 11 }} onClick={() => downloadPoster(svg, `BMP Supplies Wrapped ${pd.pill}.png`).catch(() => alert("Couldn't make the picture — try Chrome or Edge."))}>⬇ Download PNG</button>
        </div>
        <div style={{ fontSize: 11, color: T.tableHeadText, marginBottom: 8 }}>Filled in from the facts below — change any text and the poster updates. Lists are ranked without counts.</div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px 12px" }}>
          {[["dest", "Top destinations"], ["prod", "Top products"]].map(([k, l]) => <div key={k}><div style={{ fontSize: 10, color: T.tableHeadText, textTransform: "uppercase", letterSpacing: ".05em", marginBottom: 2 }}>{l}</div>
            {[0, 1, 2, 3, 4].map(i => <input key={i} value={pd[k][i] || ""} onChange={e => { const a = [...pd[k]]; a[i] = e.target.value; setE(k, a); }} style={{ width: "100%", height: 24, fontSize: 11, marginBottom: 3 }} />)}</div>)}
          {FIELDS.map(([k, l]) => <label key={k} style={{ fontSize: 10, color: T.tableHeadText, display: "flex", flexDirection: "column", gap: 2 }}>{l}
            <input value={pd[k] ?? ""} onChange={e => setE(k, e.target.value)} style={{ height: 24, fontSize: 11 }} /></label>)}
        </div>
      </div>
    </div>}
    {!list.length && <div style={{ fontSize: 12, color: T.tableHeadText }}>No orders in this period yet.</div>}
    {groups.map(g => <div key={g} style={{ marginBottom: 16 }}>
      <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: ".12em", textTransform: "uppercase", color: T.gold, borderBottom: `2px solid ${T.gold}`, paddingBottom: 4, marginBottom: 8 }}>{g}</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))", gap: 10 }}>
        {list.filter(x => x.group === g).map((x, i) => { const k = g + i; return (
          <div key={k} style={{ background: T.cardBg, border: `1px solid ${T.border}`, borderRadius: 4, padding: "12px 14px", display: "flex", gap: 12 }}>
            <div style={{ fontSize: 30, lineHeight: 1 }}>{x.emoji}</div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 18, fontWeight: 800, color: T.text, lineHeight: 1.2 }}>{x.headline}</div>
              <div style={{ fontSize: 12, color: T.subtext, marginTop: 4, lineHeight: 1.5 }}>{x.line}</div>
              {x.note && <div style={{ fontSize: 10, color: T.tableHeadText, marginTop: 3, fontStyle: "italic" }}>{x.note}</div>}
              <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 6 }}>
                <button className="btn" style={{ fontSize: 10, padding: "2px 8px" }} onClick={() => copy(`${x.emoji} ${x.line}`, k)}>{copied === k ? "Copied ✓" : "Copy"}</button>
                {x.quantity && <span style={{ fontSize: 10, color: "#e8a23a", fontWeight: 600 }}>shows a quantity</span>}
              </div>
            </div>
          </div>); })}
      </div>
    </div>)}
  </div>;
}
