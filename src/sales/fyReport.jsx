// ─── Reports → Fiscal year-end report (sales & marketing, high level) ────────
// One fiscal year (Dec 1 – Nov 30) vs the year before, plus a trend over every year we have data for.
// SALES = order confirmations before tax (Sales Summary) — not net income or profit.
// Top 5 companies roll accounts up to their PARENT company (Settings → Customer accounts → Parent company,
// e.g. Terrafix + Hanes Geo → Hanes; Core and Main + Earth Savers + ACF West → Core and Main).
// Paul, Mark, Grant, Jeff (hidden for "own accounts only" users).
import { useMemo, useRef, useState } from "react";
import { orderAmount, orderCurrency, toCad, fmtMoney, fyOf, fyStart, fyEnd, today, quoteDate } from "./salesUtils";
import { parentOf } from "./accounts";
import { quoteValue } from "./pipelineReports";

const MON = ["Dec", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov"];
const INK = "#1b1b1b", SUB = "#666", LINE = "#e3e1dc", GOLD = "#a07828", GREEN = "#2f8a4f", RED = "#c0473a", PALE = "#f6f4ef", BAR_PREV = "#cfcac0";
const shift = (d, n) => `${+d.slice(0, 4) + n}${d.slice(4)}`;
const pct = (a, b) => (b ? (a / b) * 100 : null);
const change = (a, b) => b ? ((a - b) / Math.abs(b)) * 100 : null;
const Chg = ({ a, b, money = false }) => {
  const c = change(a, b);
  if (c == null) return <span style={{ color: SUB }}>{a ? "new" : "—"}</span>;
  return <span style={{ color: c >= 0 ? GREEN : RED, fontWeight: 600 }}>{c >= 0 ? "▲" : "▼"} {Math.abs(c).toFixed(0)}%{money ? <span style={{ color: SUB, fontWeight: 400 }}> ({c >= 0 ? "+" : "−"}{fmtMoney(Math.abs(a - b))})</span> : null}</span>;
};
const leadDay = l => { const d = l.lastContact ? new Date(l.lastContact) : null; if (d && !isNaN(d)) return d.toISOString().slice(0, 10); const id = Number(l.id); return id > 1e12 ? new Date(id).toISOString().slice(0, 10) : ""; };

export function FiscalYearReport({ T, orders, quotes = [], leads = [], adSpend = {}, settings, opts, categories = {}, canSeeLeads }) {
  const t = today(), fyNow = fyOf(t);
  const rate = Number(settings.usdToCad) || 1.37;
  const fys = useMemo(() => [...new Set(orders.map(o => fyOf(o.date)))].sort((a, b) => b - a), [orders]);
  const [fy, setFy] = useState(() => { const m = +t.slice(5, 7); const d = m === 12 || m === 1 ? fyNow - 1 : fyNow; return fys.includes(d) ? d : fys[0] || fyNow; });
  const box = useRef(null);
  const inProgress = fy === fyNow;
  const from = fyStart(fy), to = fyEnd(fy); // always the whole fiscal year (Dec 1 – Nov 30), compared with the whole year before
  const pFrom = shift(from, -1), pTo = shift(to, -1);
  const hasPrev = orders.some(o => o.date >= pFrom && o.date <= pTo);
  const firstDay = useMemo(() => orders.reduce((m, o) => (!m || o.date < m ? o.date : m), ""), [orders]);
  const accounts = settings.accounts || [];
  const acctBy = useMemo(() => new Map(accounts.map(a => [a.name, a])), [accounts]);
  const companyOf = o => { const a = o.cust?.matched ? acctBy.get(o.cust.key) : null; return a ? parentOf(a) : (o.cust?.name || "Unknown"); };
  const amt = o => toCad(orderAmount(o, opts.includeFreight), orderCurrency(o), rate);

  const stats = (a, b) => {
    const list = orders.filter(o => o.date >= a && o.date <= b);
    const s = { list, sales: 0, n: list.length, cust: new Set(), bro: 0, cal: 0, usd: 0, dist: 0, eu: 0, months: Array(12).fill(0), comp: new Map(), cat: new Map() };
    list.forEach(o => {
      const v = amt(o); s.sales += v; s.cust.add(o.cust?.key);
      if (/^BRO/i.test(o.orderNo)) s.bro += v; else s.cal += v;
      if (orderCurrency(o) === "USD") s.usd += v;
      if (o.cust?.type === "End User") s.eu += v; else s.dist += v;
      const mi = (+o.date.slice(5, 7) + 0) % 12; s.months[mi] += v; // Dec → 0
      const c = companyOf(o), g = s.comp.get(c) || { sales: 0, n: 0, accounts: new Set(), prod: new Map() };
      g.sales += v; g.n++; g.accounts.add(o.cust?.name || "Unknown");
      (o.lines || []).forEach(l => { const lv = toCad(l.amount || 0, orderCurrency(o), rate); if (!lv || !l.sku || /^(CUSTOM|LABELS)$/i.test(l.sku)) return; g.prod.set(l.sku, (g.prod.get(l.sku) || 0) + lv); });
      s.comp.set(c, g);
      (o.lines || []).forEach(l => { const lv = toCad(l.amount || 0, orderCurrency(o), rate); if (!lv) return; const k = categories[l.sku] || (/^CUSTOM$/i.test(l.sku || "") ? "Custom products" : "Other / not on the product list"); s.cat.set(k, (s.cat.get(k) || 0) + lv); });
    });
    return s;
  };
  const cur = useMemo(() => stats(from, to), [orders, from, to, opts, categories]); // eslint-disable-line
  const prev = useMemo(() => stats(pFrom, pTo), [orders, pFrom, pTo, opts, categories]); // eslint-disable-line
  // New customers: first order ever falls in this period (only meaningful once we have an earlier year of data)
  const firstOrder = useMemo(() => { const m = new Map(); orders.forEach(o => { const k = o.cust?.key; if (!m.has(k) || o.date < m.get(k)) m.set(k, o.date); }); return m; }, [orders]);
  const newCust = from > firstDay && hasPrev ? [...cur.cust].filter(k => firstOrder.get(k) >= from).length : null;
  const trend = useMemo(() => [...fys].filter(y => y <= fy).sort((a, b) => a - b).slice(-4).map(y => {
    const a = fyStart(y), b = fyEnd(y); const s = orders.filter(o => o.date >= a && o.date <= b);
    return { fy: y, sales: s.reduce((x, o) => x + amt(o), 0), n: s.length, partial: y === fyNow, sinceStart: a < firstDay };
  }), [fys, fy, orders, opts]); // eslint-disable-line

  // Quotes and leads
  const q = (a, b) => {
    const list = quotes.filter(x => x.saved !== false && (() => { const d = quoteDate(x); return d && d >= a && d <= b; })());
    const g = { n: list.length, val: 0, won: 0, lost: 0, cold: 0, open: 0, wonVal: 0 };
    list.forEach(x => { const v = quoteValue(x, rate) || 0, st = ["won", "lost", "cold"].includes(x.quoteStatus) ? x.quoteStatus : "open"; g.val += v; g[st]++; if (st === "won") g.wonVal += v; });
    g.rate = pct(g.won, g.won + g.lost + g.cold); return g;
  };
  const qc = q(from, to), qp = q(pFrom, pTo);
  const l = (a, b) => {
    const list = leads.filter(x => { const d = leadDay(x); return d && d >= a && d <= b; });
    const src = new Map(); let won = 0, decided = 0, wonVal = 0;
    list.forEach(x => { const k = x.leadSource || "Unknown", g = src.get(k) || { n: 0, won: 0 }; g.n++; if (x.status === "won") { g.won++; won++; wonVal += parseFloat(x.potentialValue) || 0; } if (["won", "lost", "cold"].includes(x.status)) decided++; src.set(k, g); });
    return { n: list.length, src, won, conv: pct(won, decided), wonVal };
  };
  const lc = l(from, to), lp = l(pFrom, pTo);
  const spend = y => { const s = adSpend?.[y] || {}; return (parseFloat(s.google) || 0) + (parseFloat(s.other) || 0); };
  const spendYear = String(fy); // Lead Tracking keeps ad spend by calendar year

  const top = [...cur.comp.entries()].sort((a, b) => b[1].sales - a[1].sales).slice(0, 5);
  const topShare = pct(top.reduce((s, [, g]) => s + g.sales, 0), cur.sales);
  const cats = [...new Set([...cur.cat.keys(), ...prev.cat.keys()])].map(k => [k, cur.cat.get(k) || 0, prev.cat.get(k) || 0]).sort((a, b) => b[1] - a[1]);
  const catTotal = cats.reduce((s, c) => s + c[1], 0);
  const label = `FY${fy}`, plabel = `FY${fy - 1}`;
  const period = `Dec 1, ${fy - 1} – Nov 30, ${fy}`;

  const print = () => {
    const el = box.current?.cloneNode(true); if (!el) return;
    el.querySelectorAll("[data-noprint]").forEach(n => n.remove());
    const w = window.open("", "_blank"); if (!w) return;
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>BMP Supplies — ${label} Year-End Sales & Marketing Report</title>
      <style>@page{size:letter;margin:12mm}body{font-family:'Helvetica Neue',Arial,sans-serif;margin:0;background:#fff;color:${INK};-webkit-print-color-adjust:exact;print-color-adjust:exact}.pb{break-inside:avoid}</style></head><body>${el.outerHTML}</body></html>`);
    w.document.close(); setTimeout(() => w.print(), 300);
  };

  const sec = { marginTop: 22, breakInside: "avoid" };
  const h2 = txt => <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: ".12em", textTransform: "uppercase", color: GOLD, borderBottom: `2px solid ${GOLD}`, paddingBottom: 4, marginBottom: 10 }}>{txt}</div>;
  const kpi = (k, v, sub) => <div style={{ background: PALE, padding: "10px 12px", borderRadius: 3 }}><div style={{ fontSize: 10, color: SUB, textTransform: "uppercase", letterSpacing: ".06em" }}>{k}</div><div style={{ fontSize: 20, fontWeight: 700, margin: "2px 0" }}>{v}</div><div style={{ fontSize: 11 }}>{sub}</div></div>;
  const th = { fontSize: 10, textTransform: "uppercase", letterSpacing: ".05em", color: SUB, textAlign: "right", padding: "5px 6px", borderBottom: `1px solid ${LINE}` };
  const td = { fontSize: 12, padding: "6px 6px", borderBottom: `1px solid ${LINE}`, textAlign: "right", fontVariantNumeric: "tabular-nums" };
  const maxM = Math.max(1, ...cur.months, ...prev.months), maxT = Math.max(1, ...trend.map(x => x.sales));

  return <div style={{ flex: 1, minWidth: 0 }}>
    <div data-noprint style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 10, flexWrap: "wrap" }}>
      <b style={{ fontSize: 12, color: T.text }}>Fiscal year</b>
      <select value={fy} onChange={e => setFy(+e.target.value)} style={{ height: 28, fontSize: 12 }}>{fys.map(y => <option key={y} value={y}>Fiscal Year {y} (Dec 1, {y - 1} – Nov 30, {y})</option>)}</select>
      <div style={{ flex: 1 }} />
      <button className="btn-gold" style={{ padding: "6px 14px", fontSize: 11 }} onClick={print}>Print / PDF</button>
    </div>
    <div ref={box} style={{ background: "#fff", color: INK, padding: "28px 32px", maxWidth: 980, border: `1px solid ${LINE}`, fontFamily: "'Helvetica Neue',Arial,sans-serif" }}>
      <div style={{ display: "flex", alignItems: "flex-end", gap: 16, borderBottom: `3px solid ${INK}`, paddingBottom: 10 }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 11, letterSpacing: ".2em", textTransform: "uppercase", color: SUB }}>BMP Supplies Inc.</div>
          <div style={{ fontSize: 26, fontWeight: 800, letterSpacing: "-.01em" }}>Fiscal Year {fy}</div>
          <div style={{ fontSize: 13, color: SUB }}>{period} · Year-end sales &amp; marketing report</div>
        </div>
      </div>
      <div style={{ fontSize: 11, color: SUB, background: PALE, padding: "8px 10px", marginTop: 10, lineHeight: 1.5 }}>
        <b style={{ color: INK }}>Sales here are straight sales from order confirmations</b> (Brooks + Calgary, before tax{opts.includeFreight ? ", freight included" : ", freight left out"}) — <b style={{ color: INK }}>not net income or profit</b>. USD orders are converted to CAD at {rate}.
        {!hasPrev && <> There's no order data for {plabel}, so comparisons are blank.</>}
        {inProgress && <> Fiscal Year {fy} isn't finished yet, so its numbers are up to today and will grow until Nov 30.</>}
      </div>

      {/* Headline numbers */}
      <div style={sec} className="pb">
        {h2("The year at a glance")}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8 }}>
          {kpi("Sales", fmtMoney(cur.sales), hasPrev ? <><Chg a={cur.sales} b={prev.sales} /> vs {plabel}</> : "")}
          {kpi("Orders", cur.n.toLocaleString(), hasPrev ? <><Chg a={cur.n} b={prev.n} /> vs {plabel}</> : "")}
          {kpi("Average order", fmtMoney(cur.n ? cur.sales / cur.n : 0), hasPrev ? <Chg a={cur.n ? cur.sales / cur.n : 0} b={prev.n ? prev.sales / prev.n : 0} /> : "")}
          {kpi("Customers who ordered", cur.cust.size, hasPrev ? <><Chg a={cur.cust.size} b={prev.cust.size} /> vs {plabel}</> : "")}
          {kpi("New customers", newCust == null ? "—" : newCust, newCust == null ? "needs an earlier year of data" : "first order ever this year")}
          {kpi("Brooks / Calgary", `${Math.round(pct(cur.bro, cur.sales) || 0)}% / ${Math.round(pct(cur.cal, cur.sales) || 0)}%`, `${fmtMoney(cur.bro)} / ${fmtMoney(cur.cal)}`)}
        </div>
      </div>

      {/* Trend + months */}
      <div style={{ ...sec, display: "grid", gridTemplateColumns: "minmax(0,1fr) minmax(0,2fr)", gap: 24 }} className="pb">
        <div>
          {h2("Sales by year")}
          {trend.map(x => <div key={x.fy} style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6, fontSize: 12 }}>
            <span style={{ width: 54, fontWeight: x.fy === fy ? 700 : 400 }}>FY{x.fy}</span>
            <div style={{ flex: 1, background: PALE, height: 16 }}><div style={{ width: `${x.sales / maxT * 100}%`, height: "100%", background: x.fy === fy ? GOLD : BAR_PREV }} /></div>
            <span style={{ width: 92, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{fmtMoney(x.sales)}</span>
          </div>)}
          <div style={{ fontSize: 10, color: SUB, marginTop: 4 }}>{trend.some(x => x.partial) ? `FY${fyNow} isn't finished yet. ` : ""}{trend.some(x => x.sinceStart) ? `Order data starts ${firstDay}.` : ""}</div>
        </div>
        <div>
          {h2(`Sales by month — ${label} vs ${plabel}`)}
          <div style={{ display: "flex", alignItems: "flex-end", gap: 6, height: 130, borderBottom: `1px solid ${LINE}` }}>
            {MON.map((m, i) => <div key={m} style={{ flex: 1, display: "flex", alignItems: "flex-end", gap: 2, height: "100%" }} title={`${m}: ${fmtMoney(cur.months[i])} vs ${fmtMoney(prev.months[i])}`}>
              <div style={{ flex: 1, height: `${prev.months[i] / maxM * 100}%`, background: BAR_PREV }} />
              <div style={{ flex: 1, height: `${cur.months[i] / maxM * 100}%`, background: GOLD }} />
            </div>)}
          </div>
          <div style={{ display: "flex", gap: 6, fontSize: 10, color: SUB, marginTop: 3 }}>{MON.map(m => <div key={m} style={{ flex: 1, textAlign: "center" }}>{m}</div>)}</div>
          {hasPrev && <div style={{ display: "flex", gap: 6, fontSize: 9.5, marginTop: 2, fontVariantNumeric: "tabular-nums" }} title={`Change vs the same month in ${plabel}`}>{MON.map((m, i) => {
            const d = cur.months[i] - prev.months[i], blank = !cur.months[i] && !prev.months[i];
            const k = Math.abs(d) >= 1000 ? `$${Math.round(Math.abs(d) / 1000).toLocaleString()}k` : `$${Math.round(Math.abs(d))}`;
            return <div key={m} style={{ flex: 1, textAlign: "center", fontWeight: 600, color: blank ? SUB : d >= 0 ? GREEN : RED, whiteSpace: "nowrap" }}>{blank ? "—" : `${d >= 0 ? "+" : "−"}${k}`}</div>;
          })}</div>}
          <div style={{ fontSize: 10, color: SUB, marginTop: 4 }}><span style={{ display: "inline-block", width: 9, height: 9, background: GOLD, marginRight: 4 }} />{label} <span style={{ display: "inline-block", width: 9, height: 9, background: BAR_PREV, margin: "0 4px 0 10px" }} />{plabel}{hasPrev ? <span style={{ marginLeft: 10 }}>· green / red = $ change vs the same month in {plabel}</span> : null}</div>
        </div>
      </div>

      {/* Top 5 companies */}
      <div style={sec} className="pb">
        {h2("Top 5 companies")}
        <div style={{ fontSize: 11, color: SUB, marginBottom: 6 }}>Accounts owned by the same company are added together (Settings → Customer accounts → Parent company). Together these 5 are {Math.round(topShare || 0)}% of sales.</div>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr><th style={{ ...th, textAlign: "left" }}>#</th><th style={{ ...th, textAlign: "left" }}>Company</th><th style={th}>Sales</th><th style={th}>% of sales</th><th style={th}>vs {plabel}</th><th style={th}>Orders</th><th style={{ ...th, textAlign: "left" }}>Top products</th></tr></thead>
          <tbody>{top.map(([name, g], i) => { const p = prev.comp.get(name); return <tr key={name}>
            <td style={{ ...td, textAlign: "left", fontWeight: 700, color: GOLD }}>{i + 1}</td>
            <td style={{ ...td, textAlign: "left" }}><b>{name}</b>{g.accounts.size > 1 || [...g.accounts][0] !== name ? <div style={{ fontSize: 10, color: SUB }}>{[...g.accounts].join(" · ")}</div> : null}</td>
            <td style={{ ...td, fontWeight: 700 }}>{fmtMoney(g.sales)}</td><td style={td}>{Math.round(pct(g.sales, cur.sales) || 0)}%</td>
            <td style={td}>{hasPrev ? <Chg a={g.sales} b={p?.sales || 0} /> : "—"}</td><td style={td}>{g.n}</td>
            <td style={{ ...td, textAlign: "left", fontSize: 11, color: SUB }}>{[...g.prod.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(x => x[0]).join(", ")}</td>
          </tr>; })}</tbody>
        </table>
      </div>

      {/* Categories + mix */}
      <div style={{ ...sec, display: "grid", gridTemplateColumns: "minmax(0,3fr) minmax(0,2fr)", gap: 24 }} className="pb">
        <div>
          {h2("Sales by product category")}
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr><th style={{ ...th, textAlign: "left" }}>Category</th><th style={th}>{label}</th><th style={th}>Share</th><th style={th}>{plabel}</th><th style={th}>Change</th></tr></thead>
            <tbody>{cats.filter(c => c[1] || c[2]).map(([k, a, b]) => <tr key={k}><td style={{ ...td, textAlign: "left" }}>{k}</td><td style={td}>{fmtMoney(a)}</td><td style={td}>{Math.round(pct(a, catTotal) || 0)}%</td><td style={{ ...td, color: SUB }}>{hasPrev ? fmtMoney(b) : "—"}</td><td style={td}>{hasPrev ? <Chg a={a} b={b} /> : "—"}</td></tr>)}</tbody>
          </table>
          <div style={{ fontSize: 10, color: SUB, marginTop: 4 }}>Product lines only (freight and fees left out).</div>
        </div>
        <div>
          {h2("Customer mix")}
          {[["Distributors", cur.dist, prev.dist], ["End users", cur.eu, prev.eu], ["Canada (CAD)", cur.sales - cur.usd, prev.sales - prev.usd], ["USA (USD → CAD)", cur.usd, prev.usd]].map(([k, a, b], i) => <div key={k} style={{ marginBottom: 8, marginTop: i === 2 ? 14 : 0 }}>
            <div style={{ display: "flex", fontSize: 12 }}><span style={{ flex: 1 }}>{k}</span><b>{fmtMoney(a)}</b><span style={{ width: 46, textAlign: "right", color: SUB }}>{Math.round(pct(a, cur.sales) || 0)}%</span></div>
            <div style={{ background: PALE, height: 8, marginTop: 2 }}><div style={{ width: `${pct(a, cur.sales) || 0}%`, height: "100%", background: GOLD }} /></div>
            {hasPrev && <div style={{ fontSize: 10, marginTop: 1 }}><Chg a={a} b={b} /> vs {plabel}</div>}
          </div>)}
        </div>
      </div>

      {/* Quotes + leads */}
      <div style={{ ...sec, display: "grid", gridTemplateColumns: canSeeLeads ? "minmax(0,1fr) minmax(0,1fr)" : "1fr", gap: 24 }} className="pb">
        <div>
          {h2("Quotes")}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            {kpi("Quotes sent", qc.n, <><Chg a={qc.n} b={qp.n} /> vs {plabel}</>)}
            {kpi("Quoted value", fmtMoney(qc.val), <Chg a={qc.val} b={qp.val} />)}
            {kpi("Win rate", qc.rate == null ? "—" : `${Math.round(qc.rate)}%`, qp.rate == null ? "won ÷ decided" : `${plabel}: ${Math.round(qp.rate)}%`)}
            {kpi("Won value", fmtMoney(qc.wonVal), `${qc.won} won · ${qc.lost} lost · ${qc.cold} cold · ${qc.open} open`)}
          </div>
        </div>
        {canSeeLeads && <div>
          {h2("Leads & marketing")}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 8 }}>
            {kpi("New leads", lc.n, <><Chg a={lc.n} b={lp.n} /> vs {plabel}</>)}
            {kpi("Lead conversion", lc.conv == null ? "—" : `${Math.round(lc.conv)}%`, `${lc.won} won · ${fmtMoney(lc.wonVal)} potential`)}
            {kpi(`Marketing spend (${spendYear})`, spend(spendYear) ? fmtMoney(spend(spendYear)) : "—", spend(spendYear) && lc.n ? `${fmtMoney(spend(spendYear) / lc.n)} per lead` : "from Lead Tracking (calendar year)")}
            {kpi("End-user sales", fmtMoney(cur.eu), spend(spendYear) ? `${(cur.eu / spend(spendYear)).toFixed(1)}× marketing spend` : "")}
          </div>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr><th style={{ ...th, textAlign: "left" }}>Lead source</th><th style={th}>Leads</th><th style={th}>Won</th><th style={th}>{plabel}</th></tr></thead>
            <tbody>{[...lc.src.entries()].sort((a, b) => b[1].n - a[1].n).map(([k, g]) => <tr key={k}><td style={{ ...td, textAlign: "left" }}>{k}</td><td style={td}>{g.n}</td><td style={td}>{g.won}</td><td style={{ ...td, color: SUB }}>{lp.src.get(k)?.n ?? 0}</td></tr>)}</tbody>
          </table>
        </div>}
      </div>
      <div style={{ fontSize: 10, color: SUB, marginTop: 22, borderTop: `1px solid ${LINE}`, paddingTop: 6 }}>Prepared from the BMP Sales Hub on {new Date().toLocaleDateString("en-CA", { month: "long", day: "numeric", year: "numeric" })}. Quotes by the date they were made; leads by their last-contact date.</div>
    </div>
  </div>;
}
