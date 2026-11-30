// ─── Sales Summary tab ───────────────────────────────────────────────────────
// Order confirmations synced from Dropbox → Firestore "salesOrders", summarised
// by day / week / month / fiscal year, by customer account, SKU, rep and location.
import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { collection, doc, onSnapshot, setDoc, deleteDoc, deleteField } from "firebase/firestore";
import { DEFAULT_ACCOUNTS, REPS, SALES_REP, normName, matchAccount, DEFAULT_PARENTS } from "./accounts";
import { isDropboxConnected, startDropboxAuth, disconnectDropbox, redirectUri, browseFolder, accountInfo, dropboxRefreshToken } from "./dropbox";
import { syncOrders } from "./sync";
import { Loader } from "../Loader";
import { useTableSort } from "./tableSort";
import { MarginReport, MARGIN_REPORTS, PriceMarginCheck } from "./marginReports";
import { CostGate } from "../pricelist/CostsView";
import { quoteValue, hasOptions, pickWonOption, closestOption } from "../quoteOptions";
import { runFullSync, SYNC_DEFAULTS, PARSER_VERSION } from "./syncRunner";
import { writeOrder, removeOrder, listenOrders, buildPacks } from "./orderStore";
import { useLogos, resizeImage, saveLogo, removeLogo, logoDevUrl, domainOf } from "./logos";
import { yearCompare } from "./yearEndReport";
import { openYearInReview, reviewPeriod } from "./yearInReview";
import WrappedReport from "./WrappedReport";
import { buildCatalog, suggestSkus, isGenericSku } from "./skus";
import { SkuLink } from "../products/ProductPreview";
import IncomeStatement from "./IncomeStatement";
import { FiscalYearReport } from "./fyReport";
import { ProductionReport, PRODUCTION_REPORTS } from "./productionReports";
import { QuoteWinRateReport, OpenPipelineReport, QuoteToOrderReport, LeadReport, SalesForecastReport, ReorderReport, ProductTrendsReport } from "./pipelineReports";
import {
  today, mondayOf, addDays, monthStart, monthEnd, fyOf, fyStart, fyEnd, daysBetween, parseYmd,
  fmtDate, fmtShort, fmtMonth, weekdayName, presetRange, PRESETS,
  fmtMoney, fmtQty, orderCurrency, orderAmount, sumOrders, displayValue,
  enrichOrders, filterOrders, groupBy, downloadCSV, findQuoteMatches, auditWonQuotes, needsLook,
} from "./salesUtils";

const DEFAULT_SETTINGS = {
  accounts: DEFAULT_ACCOUNTS,
  aliases: {},
  custTypes: {},
  usdToCad: 1.37,
  ...SYNC_DEFAULTS,
  quoteLinks: {},
  dismissedMatches: {},
  lastSync: null,
};
const AUTO_SYNC_MINUTES = 10; // opening Sales Summary syncs if the last sync was longer ago than this (Paul, Nov 2026)
const VIEWS = [
  ["dashboard", "Dashboard"], ["orders", "Orders"], ["accounts", "Accounts"],
  ["reports", "Reports"], ["quotes", "Quote Matches"], ["settings", "Settings"],
];

// mobile: phone layout — only the Dashboard, no syncing or other sections
export default function SalesSummary({ T, db, quotes, updateQuoteStatus, loginName, user, bmpLogo, leads = [], adSpend = {}, canSeeLeads = false, products = [], categories = {}, subCategories = {}, mobile = false, costs = null, canCosts = false, loadStock = null, focus = null }) {
  // "own" scope (e.g. John) only sees accounts where they're the rep; admins also get Settings
  const ownOnly = user?.salesScope === "own";
  const isAdmin = !!user?.admin;
  const canSync = !ownOnly;
  const uploadedLogos = useLogos(db);
  const [rawOrders, setRawOrders] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [stored, setStored] = useState(null);
  const [seen, setSeen] = useState({});
  const [view, setView] = useState("dashboard");
  const [accountKey, setAccountKey] = useState(null);
  const [sync, setSync] = useState(null); // { stage, done, total } while running
  const [syncMsg, setSyncMsg] = useState(null);
  const [connected, setConnected] = useState(isDropboxConnected());
  const [currencyMode, setCurrencyMode] = useState("combined");
  const [includeFreight, setIncludeFreight] = useState(true);
  const autoTried = useRef(false);
  // If the database can't be read (e.g. Firebase's free daily limit is used up), syncing must not run:
  // it couldn't see which orders/PDFs it already has and could overwrite good orders.
  const [dbError, setDbError] = useState("");
  const [seenLoaded, setSeenLoaded] = useState(false);
  const [oldFiles, setOldFiles] = useState({});
  const onDbError = e => { console.warn("database read error", e); setDbError(/resource-exhausted|quota/i.test(`${e?.code} ${e?.message}`) ? "quota" : String(e?.message || e)); };
  const scrollRef = useRef(null);
  useEffect(() => { if (scrollRef.current) scrollRef.current.scrollTop = 0; }, [view, accountKey]);

  // Orders are read from 48 combined "pack" documents (see orderStore.js) — far fewer
  // database reads than one per order. Redraws are batched to every 2s during a sync.
  // The browser's saved copy shows straight away; "loaded" (which lets a sync run) waits
  // until Firebase has confirmed what's new.
  const [packCount, setPackCount] = useState(null);
  const loadedRef = useRef(false);
  useEffect(() => {
    let timer = null, latest = null, latestFresh = false, first = true;
    const flush = () => { timer = null; setRawOrders(latest); if (latestFresh) setLoaded(true); };
    const unsub = listenOrders(db, (all, n, fresh) => {
      latest = all; latestFresh = fresh;
      if (fresh) setPackCount(n);
      if (first || (fresh && !loadedRef.current)) { first = false; clearTimeout(timer); flush(); } else if (!timer) timer = setTimeout(flush, 400); // short: batches a sync's burst of saves, but an edit shows almost at once
      if (fresh) loadedRef.current = true;
    }, e => { onDbError(e); setLoaded(true); });
    return () => { unsub(); clearTimeout(timer); };
  }, [db]);
  // First run after this change: an admin's browser copies the existing orders into the packs once
  const packing = useRef(false);
  useEffect(() => {
    if (packCount !== 0 || !isAdmin || packing.current || !stored) return;
    packing.current = true;
    setSync({ stage: "Organising orders (one-time)…", done: 0, total: 0 });
    buildPacks(db).then(n => setSyncMsg({ ok: true, text: `Orders reorganised for faster loading (${n} orders).` }))
      .catch(e => setSyncMsg({ ok: false, text: "Couldn't reorganise orders: " + e.message }))
      .finally(() => setSync(null));
  }, [packCount, isAdmin, stored, db]);
  useEffect(() => onSnapshot(doc(db, "config", "salesSettings"), s => { setStored(s.exists() ? s.data() : {}); setDbError(""); }, e => { onDbError(e); setStored(null); }), [db]);
  useEffect(() => onSnapshot(doc(db, "config", "salesSyncSeen"), s => { setSeen(s.exists() ? (s.data().files || {}) : {}); setOldFiles(s.exists() ? (s.data().old || {}) : {}); setSeenLoaded(true); }, onDbError), [db]);
  const [issues, setIssues] = useState({});
  const [listing, setListing] = useState(null); // { BRO10301: "2025-06-02", … } every numbered PDF in the folders
  useEffect(() => onSnapshot(doc(db, "config", "salesSyncFiles"), s => setListing(s.exists() ? (s.data().numbers || {}) : null)), [db]);
  useEffect(() => onSnapshot(doc(db, "config", "salesSyncIssues"), s => setIssues(s.exists() ? (s.data().files || {}) : {})), [db]);

  const settings = useMemo(() => ({ ...DEFAULT_SETTINGS, ...(stored || {}) }), [stored]);
  // Each account's logo: an uploaded one if there is one, otherwise logo.dev from its website
  const logos = useMemo(() => {
    const m = {};
    if (settings.logoDevKey) settings.accounts.forEach(a => { const url = logoDevUrl(a.website, settings.logoDevKey); if (url) m[a.name] = { key: a.name, dataUrl: url, source: "logo.dev" }; });
    return { ...m, ...uploadedLogos };
  }, [settings.accounts, settings.logoDevKey, uploadedLogos]);
  const saveSettings = useCallback(patch => setDoc(doc(db, "config", "salesSettings"), patch, { merge: true }).catch(e => alert("Couldn't save settings: " + e.message)), [db]);
  const orders = useMemo(() => enrichOrders(rawOrders, settings, products).filter(o => !ownOnly || o.cust.rep === loginName).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.orderNo < b.orderNo ? 1 : -1)), [rawOrders, settings, products, ownOnly, loginName]);
  const opts = useMemo(() => ({ includeFreight, usdToCad: Number(settings.usdToCad) || 1.37, mode: currencyMode }), [includeFreight, settings.usdToCad, currencyMode]);
  const matches = useMemo(() => findQuoteMatches(orders, quotes, settings), [orders, quotes, settings]);
  const wonAudit = useMemo(() => auditWonQuotes(orders, quotes, settings), [orders, quotes, settings]);
  const zeroCount = useMemo(() => orders.filter(needsLook).length, [orders]);

  // Everything a sync needs to know about what's already been done
  const ready = loaded && !!stored && seenLoaded && packCount > 0 && !dbError;
  const runSync = useCallback(async (auto = false) => {
    if (sync) return;
    if (!ready) {
      if (!auto) setSyncMsg({ ok: false, text: dbError === "quota" ? "Can't sync right now — Firebase's free daily limit is used up, so the hub can't see what it already has. It resets at midnight Pacific (1 am Alberta). Nothing is lost." : dbError ? `Can't sync right now — the database isn't responding (${dbError}).` : "Still loading — try Refresh again in a few seconds." });
      return;
    }
    if (!isDropboxConnected()) { setConnected(false); if (!auto) startDropboxAuth(); return; }
    setSyncMsg(null);
    setSync({ stage: "Starting…", done: 0, total: 0 });
    try {
      const r = await runFullSync({ db, settings, seen, oldFiles, issues, rawOrders, loginName, onProgress: setSync });
      setSyncMsg({ ok: !r.errors.length, text: `${r.read ? `Read ${r.read} new or changed PDF${r.read === 1 ? "" : "s"} — ${r.added} new, ${r.updated} updated` : "No new PDFs"}${r.removed.length ? `, ${r.removed.length} out-of-range or duplicate removed` : ""}${r.errors.length ? `, ${r.errors.length} couldn't be read` : ""}.`, errors: r.errors });
    } catch (e) {
      setConnected(isDropboxConnected());
      setSyncMsg({ ok: false, text: String(e.message || e) });
    }
    setSync(null);
  }, [sync, ready, dbError, rawOrders, settings, seen, oldFiles, issues, db, loginName, saveSettings]);

  // Auto-sync on opening (if the last sync was over 10 minutes ago) for whoever has Dropbox connected
  useEffect(() => {
    // Wait until everything has loaded (and the one-time reorganise is done) before deciding
    if (autoTried.current || !ready || sync || !connected || !canSync) return;
    autoTried.current = true;
    const last = stored.lastSync?.at ? new Date(stored.lastSync.at) : null;
    if (!last || Date.now() - last > AUTO_SYNC_MINUTES * 60e3) runSync(true);
  }, [ready, sync, stored, connected, runSync]);

  const openAccount = key => { setAccountKey(key); setView("accounts"); };
  // Jump to one customer (from Prospecting → "Open the customer")
  useEffect(() => { if (focus?.key) openAccount(focus.key); }, [focus?.n]); // eslint-disable-line
  const gaps = useMemo(() => findGaps(rawOrders, issues, settings, listing), [rawOrders, issues, settings, listing]);
  const ctx = { T, db, orders, settings, saveSettings, opts, currencyMode, openAccount, loginName, logos, bmpLogo, ownOnly, products, categories, subCategories, costs, canCosts, loadStock };
  const views = mobile ? [] : VIEWS.filter(([id]) => id !== "settings" || isAdmin);

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", background: T.bg }}>
      {/* Top bar */}
      <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 16px", borderBottom: `1px solid ${T.border}`, background: T.panelBg, flexWrap: "wrap" }}>
        <div style={{ fontSize: 13, fontWeight: 600, letterSpacing: ".06em", marginRight: 12, color: T.text }}>{mobile ? "SALES" : "SALES SUMMARY"}</div>
        {views.map(([id, label]) => (
          <button key={id} onClick={() => { setView(id); if (id === "accounts") setAccountKey(null); }}
            style={{ background: view === id ? T.activeBg : "transparent", border: `1px solid ${view === id ? T.borderLight : "transparent"}`, color: view === id ? T.gold : T.subtext, padding: "5px 11px", fontSize: 11, borderRadius: 2, letterSpacing: ".03em" }}>
            {label}{id === "quotes" && matches.length + wonAudit.length ? <span style={{ marginLeft: 6, background: T.gold, color: "#0a0a0a", borderRadius: 8, padding: "0 6px", fontSize: 9, fontWeight: 700 }}>{matches.length + wonAudit.length}</span> : null}
            {id === "settings" && zeroCount ? <span title="Orders at $0 to check" style={{ marginLeft: 6, background: "#c8a030", color: "#0a0a0a", borderRadius: 8, padding: "0 6px", fontSize: 9, fontWeight: 700 }}>{zeroCount}</span> : null}
          </button>
        ))}
        <div style={{ flex: 1 }} />
        <select value={currencyMode} onChange={e => setCurrencyMode(e.target.value)} style={{ fontSize: 11, height: 26 }} title="How totals are shown">
          <option value="combined">All in CAD (USD converted)</option>
          <option value="CAD">CAD orders only</option>
          <option value="USD">USD orders only</option>
        </select>
        <label style={{ fontSize: 11, color: T.subtext, display: "flex", alignItems: "center", gap: 4 }}>
          <input type="checkbox" checked={includeFreight} onChange={e => setIncludeFreight(e.target.checked)} /> Include freight
        </label>
        {ownOnly && <span style={{ fontSize: 10, color: T.tableHeadText }}>Showing your accounts only</span>}
        {<div style={{ fontSize: 10, color: T.tableHeadText, textAlign: "right", lineHeight: 1.3, minWidth: mobile ? 0 : 120 }}>
          {sync ? <span style={{ color: T.gold, display: "inline-flex", alignItems: "center", gap: 6 }}><Loader T={T} inline label="" />{sync.stage}{sync.total ? ` ${sync.done}/${sync.total}` : ""}</span>
            : settings.lastSync ? <>Last synced {timeAgo(settings.lastSync.at)}<br />by {settings.lastSync.by || "—"}</> : "Never synced"}
        </div>}
        {/* The hourly automatic sync covers everyone, so only admins are offered "Connect Dropbox";
            anyone already connected keeps ↻ Refresh */}
        {canSync && (connected || isAdmin) && <button className="btn-gold" style={{ padding: "6px 14px", fontSize: 11 }} disabled={!!sync} onClick={() => runSync(false)}>
          {sync ? "Syncing…" : connected ? "↻ Refresh" : "Connect Dropbox"}
        </button>}
      </div>
      {dbError && (
        <div style={{ padding: "8px 16px", fontSize: 12, background: "rgba(200,106,90,.12)", color: "#c86a5a" }}>
          {dbError === "quota"
            ? "⚠ Firebase's free daily limit is used up, so the hub can't load or save sales data right now. It resets at midnight Pacific (1 am Alberta) — nothing is lost. Syncing is paused until then."
            : `⚠ The database isn't responding (${dbError}). Syncing is paused — try reloading the page.`}
        </div>
      )}
      {sync && sync.total > 0 && (
        <div style={{ height: 3, background: T.border }}><div style={{ height: 3, width: `${(sync.done / sync.total) * 100}%`, background: T.gold, transition: "width .2s" }} /></div>
      )}
      {syncMsg && (
        <div style={{ padding: "6px 16px", fontSize: 11, background: syncMsg.ok ? "rgba(90,158,90,.12)" : "rgba(200,106,90,.12)", color: syncMsg.ok ? "#5a9e5a" : "#c86a5a", display: "flex", gap: 10, alignItems: "flex-start" }}>
          <div style={{ flex: 1 }}>
            {syncMsg.text}
            {syncMsg.errors?.length > 0 && <details style={{ marginTop: 4 }}><summary style={{ cursor: "pointer" }}>Show files</summary>
              {syncMsg.errors.map((e, i) => <div key={i} style={{ fontSize: 10, color: T.subtext }}>{e.file} — {e.error}</div>)}</details>}
          </div>
          <button onClick={() => setSyncMsg(null)} style={{ background: "none", border: "none", color: "inherit", fontSize: 13 }}>×</button>
        </div>
      )}

      <div ref={scrollRef} style={{ flex: 1, overflow: "auto", padding: 16 }}>
        {!loaded || !stored ? <Loader T={T} label="Loading sales data…" />
          : !orders.length && view !== "settings" ? (
            <Empty T={T}>
              <div style={{ fontSize: 14, color: T.text, marginBottom: 8 }}>No order confirmations yet</div>
              <div style={{ marginBottom: 14 }}>{connected ? "Click Refresh to read your order confirmations from Dropbox." : "Connect Dropbox to pull in your order confirmations. You only need to do this once per computer."}</div>
              {canSync && (connected || isAdmin) && <button className="btn-gold" onClick={() => runSync(false)}>{connected ? "↻ Refresh now" : "Connect Dropbox"}</button>}
            </Empty>
          )
          : view === "dashboard" ? <>
              {isAdmin && !mobile && gaps.length > 0 && (
                <div onClick={() => setView("settings")} style={{ cursor: "pointer", marginBottom: 12, padding: "8px 12px", fontSize: 12, border: "1px solid #6a5420", background: "rgba(200,160,48,.10)", color: "#c8a030", borderRadius: 3, maxWidth: 1400 }}>
                  ⚠ {gaps.length} order number{gaps.length > 1 ? "s are" : " is"} missing: {gaps.slice(0, 6).map(g => g.no).join(", ")}{gaps.length > 6 ? "…" : ""} — click to see why (Settings → Missing order numbers)
                </div>
              )}
              <Dashboard {...ctx} mobile={mobile} />
            </>
          : view === "orders" ? <OrdersView {...ctx} />
          : view === "accounts" ? (accountKey ? <AccountDetail {...ctx} accountKey={accountKey} back={() => setAccountKey(null)} /> : <AccountsView {...ctx} />)
          : view === "reports" ? <ReportsView {...ctx} quotes={quotes} leads={leads} adSpend={adSpend} canSeeLeads={canSeeLeads} />
          : view === "quotes" ? <QuoteMatchesView {...ctx} matches={matches} wonAudit={wonAudit} quotes={quotes} updateQuoteStatus={updateQuoteStatus} />
          : isAdmin ? <SettingsView {...ctx} connected={connected} setConnected={setConnected} seenCount={Object.keys(seen).length} gaps={gaps} issues={issues} /> : null}
      </div>
    </div>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// Dashboard — defaults to the current Mon–Fri week
// ═════════════════════════════════════════════════════════════════════════════
function Dashboard({ T, orders, opts, currencyMode, openAccount, mobile }) {
  const [weekStart, setWeekStart] = useState(mondayOf(today()));
  const [chart, setChart] = useState("daily"); // daily | fy | best
  const [selDay, setSelDay] = useState(null);
  const now = today();
  const thisWeek = mondayOf(now);
  const isCurrent = weekStart === thisWeek;
  const weekEnd = addDays(weekStart, 6);
  const ref = isCurrent ? now : addDays(weekStart, 4); // "to date" anchor
  const fy = fyOf(ref);
  const pool = useMemo(() => orders.filter(o => currencyMode === "combined" || orderCurrency(o) === currencyMode), [orders, currencyMode]);
  const inRange = (a, b) => pool.filter(o => o.date >= a && o.date <= b);

  const weekOrders = inRange(weekStart, weekEnd);
  // compare like-for-like: this week so far vs the same days last week
  const prevWeek = inRange(addDays(weekStart, -7), isCurrent ? addDays(now, -7) : addDays(weekStart, -1));
  const monthOrders = inRange(monthStart(ref), isCurrent ? now : monthEnd(ref));
  const fyOrders = inRange(fyStart(fy), ref);
  const lastFyOrders = inRange(fyStart(fy - 1), addDays(ref, -365));

  const days = [0, 1, 2, 3, 4, 5, 6].map(i => addDays(weekStart, i))
    .filter((d, i) => i < 5 || weekOrders.some(o => o.date === d));
  const daySums = days.map(d => ({ d, orders: weekOrders.filter(o => o.date === d), sum: sumOrders(weekOrders.filter(o => o.date === d), opts) }));

  const wk = sumOrders(weekOrders, opts);
  const tiles = [
    isCurrent && { label: "Today", sub: fmtDate(now), sum: sumOrders(inRange(now, now), opts) },
    { label: isCurrent ? "This week" : "Week", sub: `${fmtShort(weekStart)} – ${fmtShort(addDays(weekStart, 4))}`, sum: wk, cmp: sumOrders(prevWeek, opts), cmpLabel: isCurrent ? "vs same days last week" : "vs previous week" },
    { label: fmtMonth(ref), sub: isCurrent ? "Month to date" : "Full month", sum: sumOrders(monthOrders, opts) },
    { label: `Fiscal ${fy}`, sub: `Dec 1 – ${fmtShort(ref)}`, sum: sumOrders(fyOrders, opts), cmp: sumOrders(lastFyOrders, opts), cmpLabel: `vs FY${fy - 1} same point` },
  ].filter(Boolean);

  const detailOrders = selDay ? weekOrders.filter(o => o.date === selDay) : weekOrders;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Week navigation */}
      {mobile ? (
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <button className="btn" style={{ padding: "6px 12px" }} onClick={() => { setWeekStart(addDays(weekStart, -7)); setSelDay(null); }}>◀</button>
          <div style={{ flex: 1, textAlign: "center", fontSize: 14, fontWeight: 600, color: T.text }}>Week of {fmtDate(weekStart)}</div>
          <button className="btn" style={{ padding: "6px 12px", opacity: isCurrent ? .4 : 1 }} disabled={isCurrent} onClick={() => { setWeekStart(addDays(weekStart, 7)); setSelDay(null); }}>▶</button>
        </div>
      ) :
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <button className="btn" onClick={() => { setWeekStart(addDays(weekStart, -7)); setSelDay(null); }}>◀ Prev week</button>
        <input type="date" value={weekStart} onChange={e => { if (e.target.value) { setWeekStart(mondayOf(e.target.value)); setSelDay(null); } }} style={{ height: 28, fontSize: 12 }} title="Jump to any week" />
        <button className="btn" disabled={isCurrent} style={{ opacity: isCurrent ? .4 : 1 }} onClick={() => { setWeekStart(addDays(weekStart, 7)); setSelDay(null); }}>Next week ▶</button>
        {!isCurrent && <button className="btn" onClick={() => { setWeekStart(thisWeek); setSelDay(null); }}>This week</button>}
        <div style={{ fontSize: 15, fontWeight: 600, marginLeft: 8, color: T.text }}>Week of {fmtDate(weekStart)}</div>
      </div>}

      {/* Tiles */}
      <div style={{ display: "grid", gridTemplateColumns: mobile ? "1fr 1fr" : `repeat(auto-fit, minmax(220px, 1fr))`, gap: mobile ? 8 : 12 }}>
        {tiles.map(t => <Tile key={t.label} T={T} {...t} mode={currencyMode} />)}
      </div>

      {/* Daily breakdown */}
      <Card T={T} title={<div style={{ display: "flex", gap: 4 }}>
          {[["daily", "Daily sales"], ["fy", `FY${fy} sales`], ["best", "Best of"]].map(([k, l]) => (
            <button key={k} onClick={() => setChart(k)} style={{ background: chart === k ? T.activeBg : "transparent", border: `1px solid ${chart === k ? T.borderLight : "transparent"}`, color: chart === k ? T.gold : T.tableHeadText, padding: "3px 10px", fontSize: 11, fontWeight: 600, letterSpacing: ".08em", textTransform: "uppercase", borderRadius: 2 }}>{l}</button>
          ))}
        </div>}
        right={chart !== "daily" ? <span style={{ fontSize: 10, color: T.tableHeadText }}>vs FY{fy - 1}</span> : selDay ? <button className="btn" onClick={() => setSelDay(null)}>Show whole week</button> : <span style={{ fontSize: 10, color: T.tableHeadText }}>{mobile ? "Tap a day" : "Click a day to see its orders"}</span>}>
        {chart === "daily" ? <DayBars T={T} days={daySums} mode={currencyMode} sel={selDay} onSel={d => setSelDay(selDay === d ? null : d)} />
          : chart === "fy" ? <FyMonthBars T={T} pool={pool} opts={opts} mode={currencyMode} fy={fy} mobile={mobile} />
          : <BestOf T={T} pool={pool} opts={opts} mode={currencyMode} fy={fy} mobile={mobile} />}
      </Card>

      {/* On a wide screen the orders and the breakdown sit side by side */}
      <div style={{ display: "grid", gridTemplateColumns: mobile ? "1fr" : "repeat(auto-fit, minmax(680px, 1fr))", gap: 16, alignItems: "start" }}>
        <Card T={T} title={selDay ? `Orders on ${weekdayName(selDay)} ${fmtDate(selDay)}` : "Orders this week"}>
          {mobile ? <MobileOrderList T={T} orders={detailOrders} opts={opts} /> : <OrderTable T={T} orders={detailOrders} opts={opts} openAccount={openAccount} compact />}
        </Card>
        {!mobile && <Breakdown T={T} orders={pool} opts={opts} mode={currencyMode} weekStart={weekStart} refDate={ref} openAccount={openAccount} />}
      </div>
    </div>
  );
}

// Phone: one line per order instead of the wide table
function MobileOrderList({ T, orders, opts }) {
  if (!orders.length) return <div style={{ fontSize: 12, color: T.tableHeadText, padding: 8 }}>No orders.</div>;
  return <div>{[...orders].sort((a, b) => (a.date < b.date ? 1 : -1)).map(o => {
    const s = sumOrders([o], opts);
    return (
      <div key={o.orderNo} style={{ display: "flex", gap: 10, padding: "8px 0", borderBottom: `1px solid ${T.border}`, alignItems: "baseline" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, color: T.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{o.cust?.name || o.customer}</div>
          <div style={{ fontSize: 11, color: T.tableHeadText }}>{o.orderNo} · {fmtShort(o.date)}</div>
        </div>
        <div style={{ fontSize: 13, fontWeight: 600, color: T.text, whiteSpace: "nowrap" }}>{fmtMoney(orderCurrency(o) === "USD" ? s.usd : s.cad)} <span style={{ fontSize: 10, color: T.tableHeadText, fontWeight: 400 }}>{orderCurrency(o)}</span></div>
      </div>);
  })}</div>;
}

function Tile({ T, label, sub, sum, cmp, cmpLabel, mode }) {
  const v = displayValue(sum, mode);
  const pv = cmp ? displayValue(cmp, mode) : null;
  const pct = pv ? ((v - pv) / pv) * 100 : null;
  return (
    <div style={{ background: T.cardBg, border: `1px solid ${T.border}`, borderRadius: 3, padding: "14px 16px" }}>
      <div style={{ fontSize: 10, textTransform: "uppercase", letterSpacing: ".08em", color: T.tableHeadText }}>{label}</div>
      <div style={{ fontSize: 10, color: T.tableHeadText, marginBottom: 6 }}>{sub}</div>
      <div style={{ fontSize: 26, fontWeight: 600, color: T.text, fontVariantNumeric: "tabular-nums" }}>{fmtMoney(v)}</div>
      <div style={{ fontSize: 11, color: T.subtext, marginTop: 4 }}>
        {sum.count} order{sum.count === 1 ? "" : "s"}
        {mode === "combined" && (sum.usd > 0) && <> · CAD {fmtMoney(sum.cad)} · USD {fmtMoney(sum.usd)}</>}
      </div>
      {pct != null && isFinite(pct) && (
        <div style={{ fontSize: 11, marginTop: 4, color: pct >= 0 ? "#5a9e5a" : "#c86a5a" }}>{pct >= 0 ? "▲" : "▼"} {Math.abs(pct).toFixed(0)}% <span style={{ color: T.tableHeadText }}>{cmpLabel}</span></div>
      )}
      {sum.noPrice > 0 && <div style={{ fontSize: 10, color: "#c8a030", marginTop: 4 }}>⚠ {sum.noPrice} order{sum.noPrice > 1 ? "s" : ""} with no pricing</div>}
    </div>
  );
}

// ── FY sales by month vs the previous fiscal year ───────────────────────────
const GREEN = "#4f9a5a", RED = "#c8553f";
const shiftYr = (s, n) => `${+s.slice(0, 4) + n}${s.slice(4)}`;
function Change({ cur, prev, size = 11, stack = false }) {
  if (!prev && !cur) return <span style={{ fontSize: size, color: "#999" }}>—</span>;
  if (!prev) return <span style={{ fontSize: size, color: GREEN, fontWeight: 600 }}>new</span>;
  const d = cur - prev, up = d >= 0;
  return <span style={{ fontSize: size, color: up ? GREEN : RED, fontWeight: 700, whiteSpace: "nowrap" }}>{up ? "▲ +" : "▼ −"}{fmtMoney(Math.abs(d))}{stack ? <br /> : " "}<span style={{ fontWeight: 500 }}>({up ? "+" : "−"}{Math.abs((d / prev) * 100).toFixed(0)}%)</span></span>;
}
function FyMonthBars({ T, pool, opts, mode, fy, mobile }) {
  const now = today();
  const months = useMemo(() => Array.from({ length: 12 }, (_, i) => {
    const d = parseYmd(fyStart(fy)); d.setMonth(d.getMonth() + i);
    const ms = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`, me = monthEnd(ms);
    const future = ms > now, partial = !future && me > now;
    const end = partial ? now : me; // the month so far is compared with the same days last year
    const val = (a, b) => { const l = pool.filter(o => o.date >= a && o.date <= b); return { v: displayValue(sumOrders(l, opts), mode), n: l.length }; };
    return { ms, future, partial, cur: future ? null : val(ms, end), prev: val(shiftYr(ms, -1), shiftYr(end, -1)), prevFull: val(shiftYr(ms, -1), shiftYr(me, -1)) };
  }), [pool, opts, mode, fy, now]);
  const max = Math.max(1, ...months.flatMap(m => [m.cur?.v || 0, m.prevFull.v]));
  const done = months.filter(m => !m.future);
  const tot = done.reduce((s, m) => s + m.cur.v, 0), ptot = done.reduce((s, m) => s + m.prev.v, 0);
  const H = mobile ? 90 : 130;
  return <div>
    <div style={{ display: "flex", gap: 14, alignItems: "baseline", flexWrap: "wrap", marginBottom: 10, fontSize: 12, color: T.subtext }}>
      <span>FY{fy} to date <b style={{ color: T.text, fontSize: 15 }}>{fmtMoney(tot)}</b></span>
      <span>FY{fy - 1} same point {fmtMoney(ptot)}</span>
      <Change cur={tot} prev={ptot} size={12} />
      <span style={{ flex: 1 }} />
      <span style={{ fontSize: 10, display: "flex", gap: 10 }}>
        <span><i style={{ display: "inline-block", width: 9, height: 9, background: T.borderMid, marginRight: 4 }} />FY{fy - 1}</span>
        <span><i style={{ display: "inline-block", width: 9, height: 9, background: GREEN, marginRight: 4 }} />FY{fy} up</span>
        <span><i style={{ display: "inline-block", width: 9, height: 9, background: RED, marginRight: 4 }} />FY{fy} down</span>
      </span>
    </div>
    <div style={{ display: "grid", gridTemplateColumns: `repeat(${mobile ? 6 : 12}, 1fr)`, gap: mobile ? 6 : 8 }}>
      {months.map(m => {
        const up = m.cur && m.cur.v >= m.prev.v;
        const hp = Math.max(m.prevFull.v ? 3 : 0, (m.prevFull.v / max) * H), hc = m.cur ? Math.max(m.cur.v ? 3 : 0, (m.cur.v / max) * H) : 0;
        return <div key={m.ms} title={`${fmtMonth(m.ms)}: ${m.cur ? fmtMoney(m.cur.v) + ` (${m.cur.n} orders)` : "not yet"} · FY${fy - 1}: ${fmtMoney(m.prevFull.v)}`} style={{ display: "flex", flexDirection: "column", alignItems: "center", minWidth: 0 }}>
          <div style={{ height: 30, display: "flex", alignItems: "flex-end", textAlign: "center", lineHeight: 1.2 }}>
            {m.cur ? <span style={{ fontSize: mobile ? 9 : 10 }}><Change cur={m.cur.v} prev={m.prev.v} size={mobile ? 9 : 10} stack /></span> : null}
          </div>
          <div style={{ display: "flex", alignItems: "flex-end", gap: 3, height: H + 4, width: "100%", justifyContent: "center", borderBottom: `1px solid ${T.borderMid}` }}>
            <div style={{ width: "34%", maxWidth: 26, height: hp, background: T.borderMid, borderRadius: "3px 3px 0 0" }} />
            <div style={{ width: "34%", maxWidth: 26, height: hc, background: !m.cur ? "transparent" : m.prev.v ? (up ? GREEN : RED) : GREEN, borderRadius: "3px 3px 0 0", opacity: m.partial ? .75 : 1 }} />
          </div>
          <div style={{ fontSize: 11, fontWeight: 600, color: T.subtext, marginTop: 5 }}>{fmtMonth(m.ms).split(" ")[0]}</div>
          <div style={{ fontSize: mobile ? 9 : 11, fontWeight: 600, color: T.text, fontVariantNumeric: "tabular-nums" }}>{m.cur ? fmtMoney(m.cur.v) : "—"}</div>
          <div style={{ fontSize: mobile ? 8 : 10, color: T.tableHeadText, fontVariantNumeric: "tabular-nums" }}>LY {fmtMoney(m.prevFull.v)}</div>
          {m.partial && <div style={{ fontSize: 8, color: T.tableHeadText }}>to date</div>}
        </div>;
      })}
    </div>
  </div>;
}

// ── Best month / week / day this fiscal year vs last ────────────────────────
function BestOf({ T, pool, opts, mode, fy, mobile }) {
  const now = today();
  const best = (from, to) => {
    const l = pool.filter(o => o.date >= from && o.date <= to);
    const top = keyOf => {
      const g = new Map();
      l.forEach(o => { const k = keyOf(o.date); (g.get(k) || g.set(k, []).get(k)).push(o); });
      let b = null;
      for (const [k, os] of g) { const v = displayValue(sumOrders(os, opts), mode); if (!b || v > b.v) b = { k, v, n: os.length }; }
      return b;
    };
    return { month: top(d => d.slice(0, 7)), week: top(mondayOf), day: top(d => d) };
  };
  const cur = useMemo(() => best(fyStart(fy), now < fyEnd(fy) ? now : fyEnd(fy)), [pool, opts, mode, fy, now]);
  const prev = useMemo(() => best(fyStart(fy - 1), fyEnd(fy - 1)), [pool, opts, mode, fy]);
  const label = { month: k => fmtMonth(k + "-01"), week: k => `Week of ${fmtShort(k)}, ${k.slice(0, 4)}`, day: k => `${weekdayName(k)} ${fmtDate(k)}` };
  const Side = ({ b, kind, title, strong }) => (
    <div style={{ flex: 1, minWidth: 0 }}>
      <div style={{ fontSize: 10, color: T.tableHeadText, textTransform: "uppercase", letterSpacing: ".08em" }}>{title}</div>
      {b ? <>
        <div style={{ fontSize: strong ? 22 : 16, fontWeight: 600, color: strong ? T.text : T.subtext, fontVariantNumeric: "tabular-nums" }}>{fmtMoney(b.v)}</div>
        <div style={{ fontSize: 11, color: T.subtext }}>{label[kind](b.k)} · {b.n} order{b.n === 1 ? "" : "s"}</div>
      </> : <div style={{ fontSize: 13, color: T.tableHeadText, marginTop: 4 }}>No sales yet</div>}
    </div>
  );
  return <div style={{ display: "grid", gridTemplateColumns: mobile ? "1fr" : "repeat(3, 1fr)", gap: 12 }}>
    {[["month", "Best month"], ["week", "Best week"], ["day", "Best day"]].map(([k, l]) => (
      <div key={k} style={{ border: `1px solid ${T.border}`, borderRadius: 3, padding: "12px 14px" }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: T.gold, letterSpacing: ".06em", textTransform: "uppercase", marginBottom: 8 }}>{l}</div>
        <div style={{ display: "flex", gap: 12 }}>
          <Side b={cur[k]} kind={k} title={`FY${fy}${now < fyEnd(fy) ? " so far" : ""}`} strong />
          <Side b={prev[k]} kind={k} title={`FY${fy - 1}`} />
        </div>
        {cur[k] && prev[k] && <div style={{ marginTop: 8 }}><Change cur={cur[k].v} prev={prev[k].v} /> <span style={{ fontSize: 10, color: T.tableHeadText }}>vs FY{fy - 1} best</span></div>}
      </div>
    ))}
  </div>;
}

function DayBars({ T, days, mode, sel, onSel }) {
  const max = Math.max(1, ...days.map(d => displayValue(d.sum, mode)));
  return (
    <div style={{ display: "flex", gap: 10, alignItems: "flex-end", height: 190, padding: "4px 4px 0" }}>
      {days.map(({ d, sum }) => {
        const v = displayValue(sum, mode);
        const h = Math.max(v ? 4 : 0, (v / max) * 130);
        const active = !sel || sel === d;
        return (
          <button key={d} onClick={() => onSel(d)} title={`${weekdayName(d)} ${fmtDate(d)}: ${fmtMoney(v)} · ${sum.count} orders`}
            style={{ flex: 1, background: "none", border: "none", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-end", height: "100%", padding: 0, opacity: active ? 1 : .35 }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: T.text, marginBottom: 4, fontVariantNumeric: "tabular-nums" }}>{v ? fmtMoney(v) : "—"}</div>
            <div style={{ width: "62%", maxWidth: 90, height: h, background: T.gold, borderRadius: "4px 4px 0 0" }} />
            <div style={{ borderTop: `1px solid ${T.borderMid}`, width: "100%", paddingTop: 6, marginTop: 0 }}>
              <div style={{ fontSize: 11, color: sel === d ? T.gold : T.subtext, fontWeight: 600 }}>{weekdayName(d)}</div>
              <div style={{ fontSize: 10, color: T.tableHeadText }}>{fmtShort(d)} · {sum.count} order{sum.count === 1 ? "" : "s"}</div>
            </div>
          </button>
        );
      })}
    </div>
  );
}

const GROUPS = [["customer", "Customer"], ["product", "Product / SKU"], ["rep", "Account holder"], ["type", "Distributor / End User"], ["location", "Location (BRO/CAL)"], ["city", "Ship-to city"], ["month", "Month"]];

function Breakdown({ T, orders, opts, mode, weekStart, refDate, openAccount }) {
  const [period, setPeriod] = useState("selweek");
  const [custom, setCustom] = useState([monthStart(refDate), refDate]);
  const [by, setBy] = useState("customer");
  const [top, setTop] = useState(10);
  const range = period === "selweek" ? [weekStart, addDays(weekStart, 6)]
    : period === "custom" ? custom : presetRange(period, refDate);
  const rows = groupBy(orders.filter(o => o.date >= range[0] && o.date <= range[1]), by, opts);
  const shown = top === "all" ? rows : rows.slice(0, top);
  const max = Math.max(1, ...shown.map(r => displayValue(r, mode)));
  const total = rows.reduce((s, r) => s + displayValue(r, mode), 0);
  return (
    <Card T={T} title="Breakdown" right={
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        <select value={period} onChange={e => setPeriod(e.target.value)} style={{ fontSize: 11, height: 26 }}>
          <option value="selweek">Selected week</option>
          {PRESETS.filter(p => !["week"].includes(p[0])).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        {period === "custom" && <DateRange value={custom} onChange={setCustom} />}
        <span style={{ fontSize: 11, color: T.tableHeadText }}>by</span>
        <select value={by} onChange={e => setBy(e.target.value)} style={{ fontSize: 11, height: 26 }}>
          {GROUPS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <span style={{ fontSize: 11, color: T.tableHeadText }}>show</span>
        <select value={top} onChange={e => setTop(e.target.value === "all" ? "all" : +e.target.value)} style={{ fontSize: 11, height: 26 }}>
          {[5, 10, 25, 50].map(n => <option key={n} value={n}>Top {n}</option>)}<option value="all">All</option>
        </select>
      </div>}>
      <div style={{ fontSize: 11, color: T.tableHeadText, marginBottom: 8 }}>{fmtDate(range[0])} – {fmtDate(range[1])} · {rows.length} {by === "product" ? "products" : "rows"} · total {fmtMoney(total)}</div>
      {!rows.length ? <div style={{ fontSize: 12, color: T.tableHeadText, padding: 12 }}>No orders in this period.</div> : (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          {shown.map(r => {
            const v = displayValue(r, mode);
            const clickable = by === "customer";
            return (
              <div key={r.key} onClick={clickable ? () => openAccount(r.key) : undefined} title={`${r.label}: ${fmtMoney(v, 2)} · ${r.count} orders${r.qty ? ` · qty ${fmtQty(r.qty)}` : ""}`}
                style={{ display: "grid", gridTemplateColumns: "minmax(140px, 260px) 1fr 110px 70px", gap: 10, alignItems: "center", fontSize: 12, cursor: clickable ? "pointer" : "default", padding: "2px 0" }}>
                <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: T.text }}>
                  {r.label}{r.desc && by === "product" ? <span style={{ color: T.tableHeadText }}> · {r.desc}</span> : null}
                </div>
                <div style={{ background: T.border, height: 10, borderRadius: 2 }}><div style={{ width: `${(v / max) * 100}%`, height: 10, background: T.gold, borderRadius: "0 4px 4px 0" }} /></div>
                <div style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", color: T.text }}>{fmtMoney(v)}</div>
                <div style={{ textAlign: "right", fontSize: 10, color: T.tableHeadText }}>{by === "product" ? `qty ${fmtQty(r.qty)}` : `${r.count} ord`}</div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// Orders — every OC with filters
// ═════════════════════════════════════════════════════════════════════════════
function useFilters(initialPreset = "fytd") {
  const [preset, setPreset] = useState(initialPreset);
  const [custom, setCustom] = useState(presetRange("fytd"));
  const [f, setF] = useState({ customer: "", sku: "", orderNo: "", location: "all", rep: "all", type: "all", text: "" });
  const range = preset === "custom" ? custom : presetRange(preset);
  return { preset, setPreset, custom, setCustom, f, setF, filters: { ...f, from: range[0], to: range[1] }, range };
}

function FilterBar({ T, orders, fl, show = ["customer", "sku", "orderNo", "location", "rep", "type"] }) {
  const { preset, setPreset, custom, setCustom, f, setF } = fl;
  const customers = useMemo(() => {
    const m = new Map(); orders.forEach(o => m.set(o.cust.key, o.cust.name));
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [orders]);
  const set = (k, v) => setF(p => ({ ...p, [k]: v }));
  const st = { fontSize: 11, height: 28 };
  return (
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
      <select value={preset} onChange={e => setPreset(e.target.value)} style={st}>
        {PRESETS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      {preset === "custom" && <DateRange value={custom} onChange={setCustom} />}
      {show.includes("customer") && <select value={f.customer} onChange={e => set("customer", e.target.value)} style={{ ...st, maxWidth: 220 }}>
        <option value="">All customers</option>
        {customers.map(([k, n]) => <option key={k} value={k}>{n}</option>)}
      </select>}
      {show.includes("sku") && <input placeholder="SKU or product" value={f.sku} onChange={e => set("sku", e.target.value)} style={{ ...st, width: 130 }} />}
      {show.includes("orderNo") && <input placeholder="Order # / PO (BRO, CAL…)" value={f.orderNo} onChange={e => set("orderNo", e.target.value)} style={{ ...st, width: 170 }} />}
      {show.includes("location") && <select value={f.location} onChange={e => set("location", e.target.value)} style={st}>
        <option value="all">BRO + CAL</option><option value="BRO">Brooks (BRO)</option><option value="CAL">Calgary (CAL)</option>
      </select>}
      {show.includes("rep") && <select value={f.rep} onChange={e => set("rep", e.target.value)} style={st}>
        <option value="all">All account holders</option>{REPS.map(r => <option key={r} value={r}>{r}</option>)}
      </select>}
      {show.includes("type") && <select value={f.type} onChange={e => set("type", e.target.value)} style={st}>
        <option value="all">Distributors + End Users</option><option value="Distributor">Distributors</option><option value="End User">End Users</option>
      </select>}
      <button className="btn" onClick={() => { setF({ customer: "", sku: "", orderNo: "", location: "all", rep: "all", type: "all", text: "" }); setPreset("fytd"); }}>Clear</button>
    </div>
  );
}

function DateRange({ value, onChange }) {
  return (
    <span style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
      <input type="date" value={value[0]} onChange={e => onChange([e.target.value, value[1]])} style={{ fontSize: 11, height: 26 }} />
      <span style={{ fontSize: 11 }}>to</span>
      <input type="date" value={value[1]} onChange={e => onChange([value[0], e.target.value])} style={{ fontSize: 11, height: 26 }} />
    </span>
  );
}

function OrdersView({ T, db, orders, opts, currencyMode, openAccount, settings, saveSettings, products = [] }) {
  const fl = useFilters("fytd");
  const list = filterOrders(orders, { ...fl.filters, currency: currencyMode });
  const sum = sumOrders(list, opts);
  const exportCsv = () => downloadCSV(`orders-${fl.range[0]}-to-${fl.range[1]}.csv`,
    ["Date", "Order #", "Location", "Customer account", "Sold To (as on OC)", "Rep", "Type", "Ship-to city", "PO", "SKU", "Description", "Qty", "Price", "Line amount", "Currency", "Freight", "Order total before tax"],
    list.flatMap(o => (o.lines?.length ? o.lines : [{}]).map((l, i) => [o.date, o.orderNo, o.location, o.cust.name, o.customer, o.cust.rep, o.cust.type, [o.city, o.region].filter(Boolean).join(", "), o.po, l.sku, l.desc, l.qty, l.price, l.amount, orderCurrency(o), i === 0 ? o.freight : "", i === 0 ? orderAmount(o, true) : ""])));
  return (
    <div style={{}}>
      <FilterBar T={T} orders={orders} fl={fl} />
      <div style={{ display: "flex", gap: 16, alignItems: "baseline", marginBottom: 10, fontSize: 12, color: T.subtext }}>
        <span><b style={{ color: T.text, fontSize: 16 }}>{fmtMoney(displayValue(sum, currencyMode), 2)}</b> {currencyMode === "combined" ? "CAD (combined)" : currencyMode}</span>
        <span>{sum.count} orders</span>
        {currencyMode === "combined" && <span>CAD {fmtMoney(sum.cad, 2)} · USD {fmtMoney(sum.usd, 2)}</span>}
        <div style={{ flex: 1 }} />
        <button className="btn" onClick={exportCsv}>Export CSV</button>
      </div>
      <Card T={T} pad={0}><OrderTable T={T} db={db} orders={list} opts={opts} openAccount={openAccount} settings={settings} saveSettings={saveSettings} products={products} editable /></Card>
    </div>
  );
}

function OrderTable({ T, db, orders, opts, openAccount, compact, editable, settings, saveSettings, products = [] }) {
  const [open, setOpen] = useState(null);
  const [limit, setLimit] = useState(200);
  if (!orders.length) return <div style={{ fontSize: 12, color: T.tableHeadText, padding: 12 }}>No orders.</div>;
  return (
    <div style={{ overflowX: "auto" }}>
      <table className="data-table">
        <thead><tr>
          <th>Date</th><th>Order #</th><th>Customer</th>{!compact && <th>Held by</th>}<th>Ship to</th>{!compact && <th>PO</th>}<th>Products</th><th style={{ textAlign: "right" }}>Amount</th>
        </tr></thead>
        <tbody>
          {orders.slice(0, limit).map(o => {
            const cur = orderCurrency(o), amt = orderAmount(o, opts.includeFreight);
            const noPrice = !o.hasPricing && (o.override?.total == null || o.override.total === "");
            const zero = !noPrice && orderAmount(o, true) === 0 && !o.override?.zeroOk;
            return [
              <tr key={o.orderNo} onClick={() => setOpen(open === o.orderNo ? null : o.orderNo)} style={{ cursor: "pointer" }}>
                <td style={{ whiteSpace: "nowrap" }}>{fmtShort(o.date)}{!compact && <span style={{ color: T.tableHeadText }}> {o.date?.slice(0, 4)}</span>}</td>
                <td style={{ whiteSpace: "nowrap", fontWeight: 600 }}>{o.orderNo}</td>
                <td><a onClick={e => { e.stopPropagation(); openAccount(o.cust.key); }} style={{ color: T.text, textDecoration: "underline", textDecorationColor: T.borderLight, cursor: "pointer" }}>{o.cust.name}</a>
                  {!o.cust.matched && <span className="pill" style={{ marginLeft: 6, background: T.tag, color: T.tagText, border: `1px solid ${T.tagBorder}` }}>{o.cust.type}</span>}</td>
                {!compact && <td style={{ color: T.subtext }}>{o.cust.rep}</td>}
                <td style={{ color: T.subtext, whiteSpace: "nowrap" }}>{[o.city, o.region].filter(Boolean).join(", ")}</td>
                {!compact && <td style={{ color: T.subtext }}>{o.po}</td>}
                <td style={{ color: T.subtext, maxWidth: 320, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{(o.lines || []).map(l => `${l.sku} ×${fmtQty(l.qty)}`).join(", ")}</td>
                <td style={{ textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
                  {noPrice ? <span style={{ color: "#c8a030" }} title="Bill of lading only — no pricing">no price</span> : <span style={zero ? { color: "#c8a030" } : undefined} title={zero ? "$0 — click to check and edit" : undefined}>{fmtMoney(amt, 2)}</span>}{o.corrected && <span title="Corrected by hand" style={{ color: T.gold, marginLeft: 4 }}>✎</span>}
                  <span style={{ color: cur === "USD" ? T.gold : T.muted, fontSize: 10, marginLeft: 4 }}>{cur}</span>
                </td>
              </tr>,
              open === o.orderNo && <tr key={o.orderNo + "-d"}><td colSpan={compact ? 6 : 8} style={{ background: T.panelBg, padding: 14 }}>
                <OrderDetail T={T} db={db} o={o} editable={editable} settings={settings} saveSettings={saveSettings} products={products} />
              </td></tr>,
            ];
          })}
        </tbody>
      </table>
      {orders.length > limit && <div style={{ padding: 10, textAlign: "center" }}><button className="btn" onClick={() => setLimit(limit + 500)}>Show more ({orders.length - limit} more)</button></div>}
    </div>
  );
}

function OrderDetail({ T, db, o, editable, products = [] }) {
  // Starting point for editing: the corrected lines if there are any, otherwise what was read from the PDF
  const startLines = () => (o.override?.lines || o.lines || []).map(l => ({ sku: l.sku || "", desc: l.desc || "", qty: l.qty ?? "", price: l.price ?? "" }));
  const startFreight = () => o.override?.freight ?? (o.freight || "");
  const [ov, setOv] = useState({ customer: o.override?.customer || "", currency: o.override?.currency || "", date: o.override?.date || "" });
  const [editing, setEditing] = useState(false);
  const [lines, setLines] = useState(startLines);
  const [freight, setFreight] = useState(startFreight);
  const [msg, setMsg] = useState("");
  const byKey = useMemo(() => new Map(products.map(p => [String(p.sku).toUpperCase(), p])), [products]);
  const n = v => Number(v) || 0;
  const linesTotal = lines.reduce((t, l) => t + n(l.qty) * n(l.price), 0);
  const others = (o.charges || []).filter(c => c.kind !== "freight" && !/freight/i.test(c.label || "")).reduce((t, c) => t + (c.amount || 0), 0);
  const newTotal = linesTotal + n(freight) + others;
  const setLine = (i, patch) => setLines(ls => ls.map((l, j) => {
    if (j !== i) return l;
    const next = { ...l, ...patch };
    // Picking a SKU from the Products list fills in the description and price (if blank)
    if (patch.sku != null) { const p = byKey.get(String(patch.sku).trim().toUpperCase()); if (p) { if (!l.desc) next.desc = p.description || p.product || ""; if (l.price === "" || l.price == null) next.price = parseFloat(String(p.price || "").replace(/[^0-9.]/g, "")) || ""; } }
    return next;
  }));
  const done = t => { setMsg(t); setTimeout(() => setMsg(""), 3500); };
  const save = async () => {
    try {
      const patch = { ...(o.override || {}), customer: ov.customer.trim(), currency: ov.currency, date: ov.date || "", total: "" };
      if (editing) {
        patch.lines = lines.filter(l => String(l.sku).trim() || String(l.desc).trim() || n(l.qty) || n(l.price)).map(l => ({ sku: String(l.sku).trim().toUpperCase(), desc: String(l.desc).trim(), qty: n(l.qty), price: n(l.price) }));
        patch.freight = n(freight);
        delete patch.zeroOk;
      }
      await writeOrder(db, o.orderNo, { override: patch });
      setEditing(false); done("Saved ✓ — reports update straight away.");
    } catch (e) { done("Couldn't save: " + e.message); }
  };
  const undoEdits = async () => {
    if (!confirm("Go back to the products and freight read from the PDF?")) return;
    const patch = { ...(o.override || {}) }; delete patch.lines; delete patch.freight;
    await writeOrder(db, o.orderNo, { override: patch }); setLines(startLines()); setFreight(""); setEditing(false); done("Back to the PDF's numbers ✓");
  };
  const zeroOk = async () => { await writeOrder(db, o.orderNo, { override: { ...(o.override || {}), zeroOk: true } }); done("Marked as correct at $0 ✓"); };
  const remove = () => { if (confirm(`Remove ${o.orderNo} from Sales Summary? (It will come back on the next sync if the PDF is still in Dropbox and is changed.)`)) removeOrder(db, o.orderNo); };
  const inp = { height: 26, fontSize: 11, width: "100%" };
  const isZero = orderAmount(o, true) === 0;
  return (
    <div style={{ display: "flex", gap: 24, flexWrap: "wrap", fontSize: 12 }}>
      <div style={{ flex: "2 1 520px" }}>
        {!editing ? <>
          <table className="data-table" style={{ background: T.cardBg }}>
            <thead><tr><th>SKU</th><th>Description</th><th style={{ textAlign: "right" }}>Qty</th><th style={{ textAlign: "right" }}>Price</th><th style={{ textAlign: "right" }}>Amount</th></tr></thead>
            <tbody>
              {(o.lines || []).map((l, i) => <tr key={i}><td>{isGenericSku(l.sku) ? l.sku : <SkuLink sku={l.sku} />}</td><td>{l.desc}</td><td style={{ textAlign: "right" }}>{fmtQty(l.qty)}</td><td style={{ textAlign: "right" }}>{o.hasPricing ? fmtMoney(l.price, 2) : "—"}</td><td style={{ textAlign: "right" }}>{o.hasPricing ? fmtMoney(l.amount, 2) : "—"}</td></tr>)}
              {(o.charges || []).map((c, i) => <tr key={"c" + i}><td></td><td style={{ color: T.subtext }}>{c.label}{c.note && <span style={{ color: T.tableHeadText, fontSize: 10 }}> · {c.note}</span>}</td><td></td><td></td><td style={{ textAlign: "right" }}>{fmtMoney(c.amount, 2)}</td></tr>)}
              {(o.taxes || []).map((c, i) => <tr key={"t" + i}><td></td><td style={{ color: T.tableHeadText }}>{c.label} <span style={{ fontSize: 10 }}>(tax — not counted in sales)</span></td><td></td><td></td><td style={{ textAlign: "right", color: T.tableHeadText }}>{fmtMoney(c.amount, 2)}</td></tr>)}
              <tr><td></td><td style={{ fontWeight: 600 }}>Total before tax{o.override?.total !== "" && o.override?.total != null ? <span style={{ fontWeight: 400, color: T.gold, fontSize: 10 }}> (typed total)</span> : ""}</td><td></td><td></td><td style={{ textAlign: "right", fontWeight: 600 }}>{fmtMoney(orderAmount(o, true), 2)} {orderCurrency(o)}</td></tr>
            </tbody>
          </table>
          {o.corrected && <div style={{ fontSize: 10, color: T.gold, marginTop: 4 }}>✎ Products / freight corrected by hand {editable && <a style={{ cursor: "pointer", marginLeft: 6 }} onClick={undoEdits}>go back to the PDF's numbers</a>}</div>}
          {editable && <div style={{ marginTop: 8, display: "flex", gap: 8, alignItems: "center" }}>
            <button className="btn-gold" style={{ padding: "5px 14px", fontSize: 11 }} onClick={() => { setLines(startLines().length ? startLines() : [{ sku: "", desc: "", qty: "", price: "" }]); setFreight(startFreight()); setEditing(true); }}>✎ Edit products & freight</button>
            {isZero && !o.override?.zeroOk && <button className="btn" onClick={zeroOk} title="Take it off the $0 list in Settings">It's right at $0</button>}
          </div>}
        </> : (
          <div style={{ background: T.cardBg, border: `1px solid ${T.gold}`, borderRadius: 3, padding: 10 }}>
            <datalist id={"skus-" + o.orderNo}>{products.map(p => <option key={p.sku} value={p.sku}>{p.product}</option>)}</datalist>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
              <thead><tr style={{ fontSize: 10, color: T.tableHeadText, textTransform: "uppercase" }}><th style={{ textAlign: "left", width: 150 }}>SKU</th><th style={{ textAlign: "left" }}>Description</th><th style={{ width: 80, textAlign: "right" }}>Qty</th><th style={{ width: 100, textAlign: "right" }}>Price</th><th style={{ width: 100, textAlign: "right" }}>Amount</th><th style={{ width: 24 }} /></tr></thead>
              <tbody>
                {lines.map((l, i) => <tr key={i}>
                  <td style={{ padding: 2 }}><input list={"skus-" + o.orderNo} value={l.sku} onChange={e => setLine(i, { sku: e.target.value })} placeholder="SKU" style={{ ...inp, fontFamily: "monospace" }} /></td>
                  <td style={{ padding: 2 }}><input value={l.desc} onChange={e => setLine(i, { desc: e.target.value })} placeholder="Description" style={inp} /></td>
                  <td style={{ padding: 2 }}><input type="number" step="any" value={l.qty} onChange={e => setLine(i, { qty: e.target.value })} style={{ ...inp, textAlign: "right" }} /></td>
                  <td style={{ padding: 2 }}><input type="number" step="any" value={l.price} onChange={e => setLine(i, { price: e.target.value })} placeholder="$" style={{ ...inp, textAlign: "right" }} /></td>
                  <td style={{ padding: "2px 6px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{fmtMoney(n(l.qty) * n(l.price), 2)}</td>
                  <td><button className="btn-del" style={{ padding: "0 6px" }} title="Remove this line" onClick={() => setLines(ls => ls.filter((_, j) => j !== i))}>×</button></td>
                </tr>)}
                <tr><td colSpan={6} style={{ padding: "4px 2px" }}><button className="btn" style={{ fontSize: 10 }} onClick={() => setLines(ls => [...ls, { sku: "", desc: "", qty: "", price: "" }])}>＋ Add product</button></td></tr>
                <tr><td></td><td style={{ textAlign: "right", paddingRight: 8, color: T.subtext }}>Freight</td><td /><td style={{ padding: 2 }}><input type="number" step="any" value={freight} onChange={e => setFreight(e.target.value)} placeholder="$0" style={{ ...inp, textAlign: "right" }} /></td><td style={{ padding: "2px 6px", textAlign: "right" }}>{fmtMoney(n(freight), 2)}</td><td /></tr>
                {others ? <tr><td></td><td style={{ textAlign: "right", paddingRight: 8, color: T.subtext }}>Other charges (from the PDF)</td><td /><td /><td style={{ padding: "2px 6px", textAlign: "right" }}>{fmtMoney(others, 2)}</td><td /></tr> : null}
                <tr style={{ borderTop: `1px solid ${T.border}` }}><td></td><td style={{ textAlign: "right", paddingRight: 8, fontWeight: 700 }}>Total before tax</td><td /><td /><td style={{ padding: "6px 6px", textAlign: "right", fontWeight: 700 }}>{fmtMoney(newTotal, 2)} {ov.currency || o.currency || "CAD"}</td><td /></tr>
              </tbody>
            </table>
            <div style={{ fontSize: 10, color: T.tableHeadText, marginTop: 4 }}>Pick a SKU from the Products list to fill in its description and list price, then change the price to what was charged. Before tax.</div>
          </div>
        )}
      </div>
      <div style={{ flex: "1 1 260px", display: "flex", flexDirection: "column", gap: 4, color: T.subtext }}>
        <div><b style={{ color: T.text }}>Sold to (on OC):</b> {o.customer}</div>
        <div><b style={{ color: T.text }}>Ship to:</b> {o.shipTo}</div>
        <div><b style={{ color: T.text }}>PO:</b> {o.po} · <b style={{ color: T.text }}>Freight terms:</b> {o.freightTerms || "—"}{o.pallets ? ` · ${o.pallets} pallets` : ""}</div>
        <div><b style={{ color: T.text }}>Account:</b> {o.cust.name} · {o.cust.rep} · {o.cust.type}</div>
        <div style={{ fontSize: 10, color: T.tableHeadText, wordBreak: "break-all" }}>Dropbox: {o.file?.path}</div>
        {(o.warnings || []).map((w, i) => <div key={i} style={{ color: "#c8a030", fontSize: 11 }}>⚠ {w}</div>)}
        {editable && (
          <div style={{ marginTop: 8, borderTop: `1px solid ${T.border}`, paddingTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ fontSize: 10, textTransform: "uppercase", letterSpacing: ".06em", color: T.tableHeadText }}>Corrections</div>
            <input placeholder="Customer name (if the OC name is wrong)" value={ov.customer} onChange={e => setOv({ ...ov, customer: e.target.value })} style={{ height: 26, fontSize: 11 }} />
            <div style={{ display: "flex", gap: 6 }}>
              <select value={ov.currency} onChange={e => setOv({ ...ov, currency: e.target.value })} style={{ height: 26, fontSize: 11 }}>
                <option value="">Currency: auto ({o.currency})</option><option value="CAD">CAD</option><option value="USD">USD</option>
              </select>
              <input type="date" value={ov.date || o.date} onChange={e => setOv({ ...ov, date: e.target.value })} title="Order date" style={{ height: 26, fontSize: 11 }} />
            </div>
            <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
              <button className="btn-gold" style={{ padding: "5px 14px", fontSize: 11 }} onClick={save}>Save{editing ? " order" : " corrections"}</button>
              {editing && <button className="btn" onClick={() => setEditing(false)}>Cancel</button>}
              <button className="btn-del" onClick={remove}>Remove order</button>
            </div>
            {msg && <div style={{ fontSize: 11, color: /Couldn/.test(msg) ? "#e8472c" : "#34c77b", fontWeight: 600 }}>{msg}</div>}
          </div>
        )}
      </div>
    </div>
  );
}

// Save an edited account list. `renames` = [[oldName, newName]]: OC-name assignments
// and logos follow the account to its new name, and the old name keeps matching OCs.
async function saveAccounts({ db, settings, saveSettings, logos, accounts, renames = [] }) {
  const map = new Map(renames.filter(([a, b]) => a && b && a !== b));
  const next = accounts.map(a => {
    const old = [...map.entries()].find(([, nw]) => nw === a.name)?.[0];
    if (!old) return a;
    const terms = a.terms || [];
    return { ...a, terms: terms.some(t => normName(t) === normName(old)) ? terms : [...terms, old] };
  });
  const aliases = Object.fromEntries(Object.entries(settings.aliases || {}).map(([k, v]) => [k, map.get(v) || v]));
  await saveSettings({ accounts: next, aliases });
  for (const [oldName, newName] of map) {
    const l = logos?.[oldName];
    if (l && !logos[newName]) { await saveLogo(db, newName, l.dataUrl, l.source, l.file ? { file: l.file } : {}); await removeLogo(db, oldName); }
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// Accounts — grouped by rep, click into a customer
// ═════════════════════════════════════════════════════════════════════════════
// One sortable, filterable list of every customer
const ACCT_STATUS = [
  ["any", "Bought this year or last"], ["cur", "Bought this year"], ["growing", "Growing vs last year"],
  ["declining", "Declining vs last year"], ["new", "New this year"], ["stopped", "Bought last year, not this year"],
  ["all", "All accounts (incl. no sales)"],
];
function AccountsView({ T, orders, settings, opts, currencyMode, openAccount, logos, ownOnly, loginName }) {
  const fys = useMemo(() => [...new Set([fyOf(today()), ...orders.map(o => fyOf(o.date))])].sort((a, b) => b - a), [orders]);
  const [fy, setFy] = useState(fyOf(today()));
  const [q, setQ] = useState("");
  const [typeF, setTypeF] = useState("all");
  const [repF, setRepF] = useState("all");
  const [locF, setLocF] = useState("all");
  const [status, setStatus] = useState("any");
  const [cmpFull, setCmpFull] = useState(false);
  const [sort, setSort] = useState({ key: "cur", dir: -1 });

  // Mid-year, compare with the same dates last year unless "all of last year" is ticked
  const inProgress = today() < fyEnd(fy);
  const curTo = inProgress ? today() : fyEnd(fy);
  const prevTo = inProgress && !cmpFull ? addDays(curTo, -365) : fyEnd(fy - 1);
  const prevLabel = inProgress && !cmpFull ? `FY${fy - 1} same dates` : `FY${fy - 1}`;

  const rows = useMemo(() => {
    const pool = orders.filter(o => (currencyMode === "combined" || orderCurrency(o) === currencyMode) && (locF === "all" || o.location === locF));
    const m = new Map();
    settings.accounts.filter(a => !ownOnly || a.rep === loginName).forEach(a => m.set(a.name, { key: a.name, name: a.name, rep: a.rep || "Unassigned", type: a.type, cur: [], prev: [], last: "" }));
    pool.forEach(o => {
      let r = m.get(o.cust.key);
      if (!r) { r = { key: o.cust.key, name: o.cust.name, rep: o.cust.rep, type: o.cust.type, cur: [], prev: [], last: "" }; m.set(o.cust.key, r); }
      if (o.date >= fyStart(fy) && o.date <= curTo) r.cur.push(o);
      else if (o.date >= fyStart(fy - 1) && o.date <= prevTo) r.prev.push(o);
      if (o.date > r.last) r.last = o.date;
    });
    return [...m.values()].map(r => {
      const cur = displayValue(sumOrders(r.cur, opts), currencyMode), prev = displayValue(sumOrders(r.prev, opts), currencyMode);
      return { ...r, cur, prev, orders: r.cur.length, avg: r.cur.length ? cur / r.cur.length : 0, diff: cur - prev, pct: prev ? ((cur - prev) / prev) * 100 : null, days: r.last ? daysBetween(r.last, today()) : null };
    });
  }, [settings.accounts, orders, currencyMode, locF, fy, curTo, prevTo, opts, ownOnly, loginName]);

  const filtered = rows.filter(r =>
    (!q || r.name.toLowerCase().includes(q.toLowerCase())) && (typeF === "all" || r.type === typeF) && (repF === "all" || r.rep === repF) &&
    (status === "all" ? true : status === "any" ? (r.cur || r.prev) : status === "cur" ? r.cur > 0 : status === "growing" ? r.prev > 0 && r.cur > r.prev
      : status === "declining" ? r.prev > 0 && r.cur < r.prev : status === "new" ? r.cur > 0 && !r.prev : status === "stopped" ? r.prev > 0 && !r.cur : true));
  const total = filtered.reduce((s, r) => s + r.cur, 0), ptotal = filtered.reduce((s, r) => s + r.prev, 0);
  const val = (r, k) => (k === "share" ? r.cur : k === "days" ? (r.days ?? 1e9) : r[k]);
  const sorted = [...filtered].sort((a, b) => {
    const x = val(a, sort.key), y = val(b, sort.key);
    if (typeof x === "string" || typeof y === "string") return sort.dir * String(x || "").localeCompare(String(y || ""));
    if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;
    return sort.dir * (x - y) || a.name.localeCompare(b.name);
  });
  const cols = [
    ["name", "Customer", "left"], ["type", "Type", "left"], ["rep", "Held by", "left"],
    ["cur", `FY${fy}${inProgress ? " to date" : ""}`, "right"], ["orders", "Orders", "right"], ["avg", "Avg order", "right"],
    ["prev", prevLabel, "right"], ["diff", "Change $", "right"], ["pct", "Change %", "right"], ["share", "% of total", "right"],
    ["last", "Last order", "left"], ["days", "Days since", "right"],
  ];
  const clickSort = k => setSort(s => s.key === k ? { key: k, dir: -s.dir } : { key: k, dir: ["name", "type", "rep", "days"].includes(k) ? 1 : -1 });
  const exportCsv = () => downloadCSV(`accounts-FY${fy}.csv`, cols.map(c => c[1]),
    sorted.map(r => [r.name, r.type, r.rep, r.cur.toFixed(2), r.orders, r.avg.toFixed(2), r.prev.toFixed(2), r.diff.toFixed(2), r.pct == null ? "" : r.pct.toFixed(1), total ? ((r.cur / total) * 100).toFixed(1) : "", r.last, r.days ?? ""]));
  const st = { height: 28, fontSize: 12 };
  const green = "#5a9e5a", red = "#c86a5a";

  return (
    <div style={{}}>
      <div style={{ display: "flex", gap: 8, marginBottom: 10, alignItems: "center", flexWrap: "wrap" }}>
        <input placeholder="Search customers" value={q} onChange={e => setQ(e.target.value)} style={{ ...st, width: 200 }} />
        <select value={fy} onChange={e => setFy(+e.target.value)} style={st}>{fys.map(y => <option key={y} value={y}>Fiscal {y} (Dec {y - 1} – Nov {y})</option>)}</select>
        <select value={status} onChange={e => setStatus(e.target.value)} style={st}>{ACCT_STATUS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <select value={typeF} onChange={e => setTypeF(e.target.value)} style={st}><option value="all">Distributors + End Users</option><option value="Distributor">Distributors</option><option value="End User">End Users</option></select>
        {!ownOnly && <select value={repF} onChange={e => setRepF(e.target.value)} style={st}><option value="all">All account holders</option>{REPS.map(r => <option key={r} value={r}>{r === "Unassigned" ? "Unassigned" : `${r}'s accounts`}</option>)}</select>}
        <select value={locF} onChange={e => setLocF(e.target.value)} style={st}><option value="all">BRO + CAL</option><option value="BRO">Brooks (BRO) orders</option><option value="CAL">Calgary (CAL) orders</option></select>
        {inProgress && <label style={{ fontSize: 11, color: T.subtext, display: "flex", gap: 4, alignItems: "center" }}><input type="checkbox" checked={cmpFull} onChange={e => setCmpFull(e.target.checked)} /> Compare with all of FY{fy - 1}</label>}
        <button className="btn" onClick={() => { setQ(""); setTypeF("all"); setRepF("all"); setLocF("all"); setStatus("any"); setSort({ key: "cur", dir: -1 }); }}>Clear</button>
        <div style={{ flex: 1 }} />
        <button className="btn" onClick={exportCsv}>Export CSV</button>
      </div>
      <div style={{ fontSize: 12, color: T.subtext, marginBottom: 8 }}>
        {sorted.length} customers · FY{fy}: <b style={{ color: T.text }}>{fmtMoney(total)}</b> · {prevLabel}: {fmtMoney(ptotal)}
        {ptotal > 0 && <span style={{ color: total >= ptotal ? green : red }}> ({total >= ptotal ? "▲" : "▼"} {Math.abs(((total - ptotal) / ptotal) * 100).toFixed(0)}%)</span>}
        <span style={{ color: T.tableHeadText }}> · click a column heading to sort</span>
      </div>
      <Card T={T} pad={0}>
        <div style={{ overflowX: "auto" }}>
          <table className="data-table">
            <thead><tr>{cols.map(([k, l, align]) => (
              <th key={k} onClick={() => clickSort(k)} style={{ textAlign: align, cursor: "pointer", whiteSpace: "nowrap", color: sort.key === k ? T.gold : undefined }}>
                {l}{sort.key === k ? (sort.dir < 0 ? " ▼" : " ▲") : ""}
              </th>))}</tr></thead>
            <tbody>{sorted.map(r => (
              <tr key={r.key} onClick={() => openAccount(r.key)} style={{ cursor: "pointer" }}>
                <td style={{ fontWeight: 500 }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                    <span style={{ width: 34, height: 22, background: logos[r.key] ? "#fff" : "transparent", borderRadius: 2, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                      {logos[r.key] && <img src={logos[r.key].dataUrl} alt="" onError={e => { e.currentTarget.style.visibility = "hidden"; }} style={{ maxWidth: 32, maxHeight: 20, objectFit: "contain" }} />}
                    </span>{r.name}
                  </span>
                </td>
                <td style={{ color: T.subtext }}>{r.type}</td>
                <td style={{ color: T.subtext }}>{r.rep}</td>
                <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{r.cur ? fmtMoney(r.cur) : "—"}</td>
                <td style={{ textAlign: "right", color: T.subtext }}>{r.orders || ""}</td>
                <td style={{ textAlign: "right", color: T.subtext, fontVariantNumeric: "tabular-nums" }}>{r.avg ? fmtMoney(r.avg) : ""}</td>
                <td style={{ textAlign: "right", color: T.subtext, fontVariantNumeric: "tabular-nums" }}>{r.prev ? fmtMoney(r.prev) : "—"}</td>
                <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", color: !r.diff ? T.tableHeadText : r.diff > 0 ? green : red }}>{r.diff ? `${r.diff > 0 ? "+" : "−"}${fmtMoney(Math.abs(r.diff))}` : ""}</td>
                <td style={{ textAlign: "right", color: r.pct == null ? T.tableHeadText : r.pct >= 0 ? green : red }}>{r.pct == null ? (r.cur ? "new" : "") : `${r.pct >= 0 ? "▲" : "▼"} ${Math.abs(r.pct).toFixed(0)}%`}</td>
                <td style={{ textAlign: "right", color: T.subtext }}>{total && r.cur ? ((r.cur / total) * 100).toFixed(1) + "%" : ""}</td>
                <td style={{ color: T.subtext, whiteSpace: "nowrap" }}>{r.last ? fmtDate(r.last) : "—"}</td>
                <td style={{ textAlign: "right", color: r.days > 90 ? red : T.subtext }}>{r.days ?? ""}</td>
              </tr>))}</tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

function AccountDetail({ T, db, orders, settings, saveSettings, opts, currencyMode, accountKey, back, openAccount, logos, bmpLogo, ownOnly, products: productList = [], categories = {} }) {
  const acct = settings.accounts.find(a => a.name === accountKey);
  const allMine = orders.filter(o => o.cust.key === accountKey);
  const mine = allMine.filter(o => currencyMode === "combined" || orderCurrency(o) === currencyMode);
  const name = acct?.name || mine[0]?.cust.name || accountKey;
  // This customer was just assigned to (or made into) an account: show that account instead
  const movedTo = !acct ? settings.aliases?.[accountKey] : null;
  useEffect(() => { if (movedTo && settings.accounts.some(a => a.name === movedTo)) openAccount(movedTo); }, [movedTo, settings.accounts]);
  const fys = [...new Set([fyOf(today()), ...mine.map(o => fyOf(o.date))])].sort((a, b) => b - a);
  const [fy, setFy] = useState(fyOf(today()));
  const [cmpFull, setCmpFull] = useState(false);
  const fileRef = useRef(null);
  const fyOrders = mine.filter(o => fyOf(o.date) === fy);
  const products = groupBy(fyOrders, "product", opts);
  const allProducts = groupBy(mine, "product", opts);
  const months = Array.from({ length: 12 }, (_, i) => { const dt = parseYmd(fyStart(fy)); dt.setMonth(dt.getMonth() + i); return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-01`; });
  const monthVals = months.map(m => ({ m, v: displayValue(sumOrders(fyOrders.filter(o => o.date.slice(0, 7) === m.slice(0, 7)), opts), currencyMode), pv: displayValue(sumOrders(mine.filter(o => o.date.slice(0, 7) === `${+m.slice(0, 4) - 1}${m.slice(4, 7)}`), opts), currencyMode) }));
  const maxM = Math.max(1, ...monthVals.flatMap(x => [x.v, x.pv]));
  const raws = [...new Set(allMine.map(o => (o.override?.customer || o.customer || "Unknown").trim()))];
  const unmatched = !acct;
  const custType = acct ? acct.type : (settings.custTypes?.[accountKey] || "End User");
  const logo = logos[accountKey];
  const cmp = yearCompare(mine, fy, opts.usdToCad, { samePeriod: cmpFull ? false : undefined });
  const prevLabel = cmp.inProgress && !cmpFull ? `same period FY${fy - 1}` : `FY${fy - 1}`;
  const changes = [
    ...cmp.more.map(s => ({ ...s, tag: "More" })), ...cmp.less.map(s => ({ ...s, tag: "Less" })),
    ...cmp.added.map(s => ({ ...s, tag: "New" })), ...cmp.dropped.map(s => ({ ...s, tag: "Not reordered" })),
  ].sort((a, b) => Math.abs(b.sales - b.psales) - Math.abs(a.sales - a.psales));

  const setAcct = patch => saveSettings({ accounts: settings.accounts.map(a => a.name === accountKey ? { ...a, ...patch } : a) });
  const setType = t => acct ? setAcct({ type: t }) : saveSettings({ custTypes: { ...(settings.custTypes || {}), [accountKey]: t } });
  const assignTo = target => {
    if (!target) return;
    // Opens the "Create account" form (name, holder, type); saving it switches to the new account
    if (target === "__new") { startEdit(); return; }
    if (!confirm(`Attach "${name}" to "${target}"?\n\nAll of ${name}'s orders will count toward ${target}, and future OCs with this name will go there too.\n(You can undo this from ${target}'s page with the ✕ next to the name.)`)) return;
    saveSettings({ aliases: { ...settings.aliases, ...Object.fromEntries(raws.map(r => [normName(r).trim(), target])) } });
    openAccount(target);
  };
  const [edit, setEdit] = useState(null); // { name, rep, type, terms } while editing
  const startEdit = () => setEdit({ name, rep: acct?.rep || "Unassigned", type: custType, terms: (acct?.terms || []).join(", "), website: acct?.website || "" });
  const saveEdit = async () => {
    const nm = edit.name.trim();
    if (!nm) return alert("The account needs a name.");
    if (nm !== name && settings.accounts.some(a => a.name.toLowerCase() === nm.toLowerCase())) return alert(`There's already an account called "${nm}". Use "Assign to an account" to merge into it.`);
    const terms = edit.terms.split(",").map(t => t.trim()).filter(Boolean);
    if (acct) {
      await saveAccounts({ db, settings, saveSettings, logos, accounts: settings.accounts.map(a => a.name === accountKey ? { ...a, name: nm, rep: edit.rep, type: edit.type, terms, website: domainOf(edit.website) } : a), renames: [[accountKey, nm]] });
    } else {
      // Not on the list yet: create the account and point this customer's OC names at it
      await saveSettings({ accounts: [...settings.accounts, { name: nm, rep: edit.rep, type: edit.type, terms, website: domainOf(edit.website) }], aliases: { ...settings.aliases, ...Object.fromEntries(raws.map(r => [normName(r).trim(), nm])) } });
      const l = logos[accountKey];
      if (l && !logos[nm]) { await saveLogo(db, nm, l.dataUrl, l.source); await removeLogo(db, accountKey); }
    }
    setEdit(null);
    if (nm !== accountKey) openAccount(nm);
  };
  // Fold this account into another: its names/spellings move over so its OCs count there from now on
  const mergeInto = async target => {
    const tgt = settings.accounts.find(a => a.name === target);
    if (!tgt || !acct) return;
    if (!confirm(`Merge "${name}" into "${target}"?\n\nAll of ${name}'s orders will count toward ${target}, and "${name}" will be removed from the account list.`)) return;
    const terms = [...new Set([...(tgt.terms || []), acct.name, ...(acct.terms || [])])];
    const aliases = Object.fromEntries(Object.entries(settings.aliases || {}).map(([k, v]) => [k, v === acct.name ? target : v]));
    await saveSettings({ accounts: settings.accounts.filter(a => a.name !== acct.name).map(a => a.name === target ? { ...a, terms } : a), aliases });
    const l = logos[acct.name];
    if (l) { if (!logos[target]) await saveLogo(db, target, l.dataUrl, l.source); await removeLogo(db, acct.name); }
    openAccount(target);
  };
  // Undo an Assign/Merge for one name on the OCs: its orders stop counting here
  const detachName = async raw => {
    const key = normName(raw).trim();
    const terms = (acct.terms || []).filter(t => normName(t).trim() !== key);
    const stillMatches = normName(raw).includes(normName(acct.name)) || terms.some(t => normName(raw).includes(normName(t)));
    if (!confirm(`Detach "${raw}" from ${name}?\n\nOrders under "${raw}" will no longer count toward ${name}.${stillMatches ? `\n\nNote: "${raw}" still contains one of this account's names or "Also matches" spellings, so check those under Edit account too.` : ""}`)) return;
    const aliases = { ...(settings.aliases || {}) };
    const hadAlias = aliases[key] === acct.name;
    await saveSettings({
      accounts: settings.accounts.map(a => a.name === acct.name ? { ...a, terms } : a),
      ...(hadAlias ? { aliases: { [key]: deleteField() } } : {}),
    });
    delete aliases[key];
    // Open wherever that name lands now so it can be assigned properly
    const lands = matchAccount(raw, settings.accounts.map(a => a.name === acct.name ? { ...a, terms } : a), aliases);
    // (short pause so the saved settings are in place before the page switches)
    setTimeout(() => openAccount(lands && lands.name !== acct.name ? lands.name : key), 400);
  };
  const upload = async e => {
    const f = e.target.files?.[0]; e.target.value = "";
    if (!f) return;
    try { await saveLogo(db, accountKey, await resizeImage(f), "manual", { fileName: f.name }); }
    catch (err) { alert("Couldn't use that image: " + err.message); }
  };
  // Year in Review = calendar year: the current year from November on, otherwise last year
  const reviewYear = (() => { const t = today(); return +t.slice(5, 7) >= 11 ? +t.slice(0, 4) : +t.slice(0, 4) - 1; })();
  const report = () => openYearInReview({ customers: [{ key: accountKey, name, orders: allMine }], year: reviewYear, allOrders: orders, products: productList, categories, usdToCad: opts.usdToCad, logos, bmpLogo });
  const kpi = (label, v, pv, fmt) => {
    const p = pv ? ((v - pv) / pv) * 100 : null;
    return (
      <div style={{ padding: "4px 16px 4px 0" }}>
        <div style={{ fontSize: 10, textTransform: "uppercase", letterSpacing: ".08em", color: T.tableHeadText }}>{label}</div>
        <div style={{ fontSize: 22, fontWeight: 600, color: T.text, fontVariantNumeric: "tabular-nums" }}>{fmt(v)}</div>
        <div style={{ fontSize: 11, color: p == null ? T.tableHeadText : p >= 0 ? "#5a9e5a" : "#c86a5a" }}>{p == null ? `${prevLabel}: ${fmt(pv || 0)}` : `${p >= 0 ? "▲" : "▼"} ${Math.abs(p).toFixed(0)}% vs ${fmt(pv)}`}</div>
      </div>
    );
  };
  const editable = !ownOnly;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <button className="btn" onClick={back}>← All accounts</button>
        <div onClick={() => editable && fileRef.current?.click()} title={editable ? (logo ? "Click to replace the logo" : "Click to add a logo (PNG or JPG)") : ""}
          style={{ width: 84, height: 56, border: `1px ${logo ? "solid" : "dashed"} ${T.borderLight}`, borderRadius: 4, background: "#fff", display: "flex", alignItems: "center", justifyContent: "center", cursor: editable ? "pointer" : "default", overflow: "hidden", flexShrink: 0 }}>
          {logo ? <img src={logo.dataUrl} alt="" onError={e => { e.currentTarget.style.visibility = "hidden"; }} style={{ maxWidth: "92%", maxHeight: "88%", objectFit: "contain" }} /> : <span style={{ fontSize: 10, color: "#999", textAlign: "center" }}>{editable ? "+ Add logo" : name.slice(0, 2).toUpperCase()}</span>}
        </div>
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" style={{ display: "none" }} onChange={upload} />
        <div>
          <div style={{ fontSize: 20, fontWeight: 600, color: T.text }}>{name}</div>
          <div style={{ fontSize: 11, color: T.tableHeadText }}>
            {custType} · {acct?.rep || "Unassigned"}
            {acct?.website && <> · <a href={`https://${domainOf(acct.website)}`} target="_blank" rel="noreferrer" style={{ color: T.tableHeadText }}>{domainOf(acct.website)}</a></>}
            {logo?.source === "manual" && editable && <> · <a style={{ cursor: "pointer", textDecoration: "underline" }} onClick={() => confirm("Remove the uploaded logo?" + (acct?.website && settings.logoDevKey ? " The logo.dev logo will show instead." : "")) && removeLogo(db, accountKey)}>remove uploaded logo</a></>}
          </div>
        </div>
        {editable && <button className="btn" onClick={startEdit}>✎ Edit account</button>}
        {editable && <>
          <select value={acct?.rep || "Unassigned"} disabled={!acct} onChange={e => setAcct({ rep: e.target.value })} style={{ height: 26, fontSize: 11 }} title={acct ? "Account holder" : "Create an account to set a rep"}>
            {REPS.map(r => <option key={r} value={r}>{r}</option>)}
          </select>
          <select value={custType} onChange={e => setType(e.target.value)} style={{ height: 26, fontSize: 11 }}>
            <option>Distributor</option><option>End User</option>
          </select>
          {acct && (
            <select value="" onChange={e => mergeInto(e.target.value)} style={{ height: 26, fontSize: 11 }} title="Combine this account with another one">
              <option value="">Merge into…</option>
              {[...settings.accounts].filter(a => a.name !== acct.name).sort((x, y) => x.name.localeCompare(y.name)).map(a => <option key={a.name} value={a.name}>{a.name}</option>)}
            </select>
          )}
          {unmatched && (
            <select value="" onChange={e => assignTo(e.target.value)} style={{ height: 26, fontSize: 11 }}>
              <option value="">Assign to an account…</option>
              <option value="__new">+ Make this its own account</option>
              {[...settings.accounts].sort((x, y) => x.name.localeCompare(y.name)).map(a => <option key={a.name} value={a.name}>{a.name}</option>)}
            </select>
          )}
        </>}
        <div style={{ flex: 1 }} />
        <select value={fy} onChange={e => setFy(+e.target.value)} style={{ height: 28, fontSize: 12 }}>
          {fys.map(y => <option key={y} value={y}>Fiscal {y}</option>)}
        </select>
        <button className="btn-gold" style={{ padding: "6px 14px", fontSize: 11 }} onClick={report}>Year-End Report (PDF)</button>
      </div>
      {raws.length > 0 && <div style={{ fontSize: 11, color: T.tableHeadText, display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
        Names on OCs:
        {raws.map(r => (
          <span key={r} style={{ display: "inline-flex", alignItems: "center", gap: 4, border: `1px solid ${T.border}`, borderRadius: 10, padding: "1px 4px 1px 8px", color: T.subtext }}>
            {r}
            {editable && acct && (settings.aliases?.[normName(r).trim()] === acct.name || (acct.terms || []).some(t => normName(t).trim() === normName(r).trim())) && (
              <button title={`Detach "${r}" from ${name}`} onClick={() => detachName(r)}
                style={{ background: "none", border: "none", color: T.tableHeadText, fontSize: 12, padding: "0 4px", lineHeight: 1 }}>✕</button>
            )}
          </span>))}
      </div>}

      {edit && (
        <Card T={T} title={acct ? "Edit account" : "Create account for this customer"}>
          <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr 1.6fr 2.4fr", gap: 10, alignItems: "end" }}>
            <label style={{ fontSize: 10, color: T.tableHeadText, textTransform: "uppercase", letterSpacing: ".06em" }}>Account name
              <input value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} style={{ display: "block", width: "100%", height: 28, fontSize: 12, marginTop: 4 }} /></label>
            <label style={{ fontSize: 10, color: T.tableHeadText, textTransform: "uppercase", letterSpacing: ".06em" }}>Held by
              <select value={edit.rep} onChange={e => setEdit({ ...edit, rep: e.target.value })} style={{ display: "block", width: "100%", height: 28, fontSize: 12, marginTop: 4 }}>{REPS.map(r => <option key={r}>{r}</option>)}</select></label>
            <label style={{ fontSize: 10, color: T.tableHeadText, textTransform: "uppercase", letterSpacing: ".06em" }}>Type
              <select value={edit.type} onChange={e => setEdit({ ...edit, type: e.target.value })} style={{ display: "block", width: "100%", height: 28, fontSize: 12, marginTop: 4 }}><option>Distributor</option><option>End User</option></select></label>
            <label style={{ fontSize: 10, color: T.tableHeadText, textTransform: "uppercase", letterSpacing: ".06em" }}>Website (for the logo)
              <input value={edit.website} onChange={e => setEdit({ ...edit, website: e.target.value })} placeholder="e.g. whitecap.com" style={{ display: "block", width: "100%", height: 28, fontSize: 12, marginTop: 4 }} />
              {edit.website && settings.logoDevKey && <img src={logoDevUrl(edit.website, settings.logoDevKey, 64)} alt="" style={{ height: 28, marginTop: 4, background: "#fff", borderRadius: 2 }} onError={e => { e.currentTarget.style.display = "none"; }} />}</label>
            <label style={{ fontSize: 10, color: T.tableHeadText, textTransform: "uppercase", letterSpacing: ".06em" }}>Also matches these names on OCs (comma separated)
              <input value={edit.terms} onChange={e => setEdit({ ...edit, terms: e.target.value })} placeholder="e.g. emco corporation, emco waterworks" style={{ display: "block", width: "100%", height: 28, fontSize: 12, marginTop: 4 }} /></label>
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 10, alignItems: "center" }}>
            <button className="btn-gold" style={{ padding: "6px 14px", fontSize: 11 }} onClick={saveEdit}>Save</button>
            <button className="btn" onClick={() => setEdit(null)}>Cancel</button>
            <span style={{ fontSize: 11, color: T.tableHeadText }}>Renaming keeps the logo, and OCs with the old name still count toward this account.</span>
          </div>
        </Card>
      )}

      <Card T={T} title={`FY${fy}${cmp.inProgress ? " to date" : ""} vs ${prevLabel}`} right={
        <div style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 11, color: T.subtext }}>
          {cmp.inProgress && <label style={{ display: "flex", gap: 4, alignItems: "center" }}><input type="checkbox" checked={cmpFull} onChange={e => setCmpFull(e.target.checked)} /> Compare with all of FY{fy - 1}</label>}
          <span>{cmp.currency}{cmp.mixed ? " (USD converted)" : ""}</span>
        </div>}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 8 }}>
          {kpi("Purchases", cmp.cur.total, cmp.prev.total, n => fmtMoney(n))}
          {kpi("Orders", cmp.cur.orders, cmp.prev.orders, n => String(n))}
          {kpi("Average order", cmp.cur.avg, cmp.prev.avg, n => fmtMoney(n))}
          {kpi("Units", cmp.cur.units, cmp.prev.units, fmtQty)}
          {kpi("Different products", cmp.top.filter(s => s.qty).length, cmp.more.length + cmp.less.length + cmp.same.length + cmp.dropped.length, n => String(n))}
        </div>
      </Card>

      <Card T={T} title={`Monthly sales — FY${fy} vs FY${fy - 1}`} right={<Legend T={T} items={[[T.gold, `FY${fy}`], [T.tableHeadText, `FY${fy - 1}`]]} />}>
        <div style={{ display: "flex", gap: 6, alignItems: "flex-end", height: 150 }}>
          {monthVals.map(({ m, v, pv }) => (
            <div key={m} title={`${fmtMonth(m)}: ${fmtMoney(v)} · prior year ${fmtMoney(pv)}`} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", height: "100%", justifyContent: "flex-end" }}>
              <div style={{ display: "flex", gap: 2, alignItems: "flex-end", height: 120, width: "100%", justifyContent: "center" }}>
                <div style={{ width: "34%", height: (pv / maxM) * 120, background: T.tableHeadText, borderRadius: "3px 3px 0 0" }} />
                <div style={{ width: "34%", height: (v / maxM) * 120, background: T.gold, borderRadius: "3px 3px 0 0" }} />
              </div>
              <div style={{ fontSize: 10, color: T.tableHeadText, borderTop: `1px solid ${T.borderMid}`, width: "100%", textAlign: "center", paddingTop: 3 }}>{fmtMonth(m).slice(0, 3)}</div>
            </div>
          ))}
        </div>
      </Card>

      <Card T={T} title={`Ordering more or less — FY${fy} vs ${prevLabel}`} pad={0} right={<span style={{ fontSize: 11, color: T.subtext }}>{cmp.more.length} more · {cmp.less.length} less · {cmp.added.length} new · {cmp.dropped.length} not reordered</span>}>
        {!changes.length ? <div style={{ fontSize: 12, color: T.tableHeadText, padding: 12 }}>No changes to compare yet.</div> : (
          <table className="data-table">
            <thead><tr><th></th><th>SKU</th><th>Description</th><th style={{ textAlign: "right" }}>Qty {prevLabel.replace("same period ", "")}</th><th style={{ textAlign: "right" }}>Qty FY{fy}</th><th style={{ textAlign: "right" }}>Change</th><th style={{ textAlign: "right" }}>Sales {prevLabel.replace("same period ", "")}</th><th style={{ textAlign: "right" }}>Sales FY{fy}</th></tr></thead>
            <tbody>{changes.map(s => {
              const up = s.tag === "More" || s.tag === "New";
              return (
                <tr key={s.sku + s.desc}>
                  <td><span className="pill" style={{ background: up ? "rgba(90,158,90,.14)" : "rgba(200,106,90,.14)", color: up ? "#5a9e5a" : "#c86a5a" }}>{up ? "▲" : "▼"} {s.tag}</span></td>
                  <td style={{ fontWeight: 500 }}>{s.sku}</td><td style={{ color: T.subtext }}>{s.desc}</td>
                  <td style={{ textAlign: "right" }}>{s.pqty ? fmtQty(s.pqty) : "—"}</td><td style={{ textAlign: "right" }}>{s.qty ? fmtQty(s.qty) : "—"}</td>
                  <td style={{ textAlign: "right", color: up ? "#5a9e5a" : "#c86a5a" }}>{s.qty - s.pqty >= 0 ? "+" : "−"}{fmtQty(Math.abs(s.qty - s.pqty))}{s.pqty && s.qty ? ` (${(((s.qty - s.pqty) / s.pqty) * 100).toFixed(0)}%)` : ""}</td>
                  <td style={{ textAlign: "right" }}>{fmtMoney(s.psales)}</td><td style={{ textAlign: "right" }}>{fmtMoney(s.sales)}</td>
                </tr>);
            })}</tbody>
          </table>
        )}
      </Card>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
        {fys.slice(0, 4).map(y => {
          const s = sumOrders(mine.filter(o => fyOf(o.date) === y), opts);
          return <Tile key={y} T={T} label={`Fiscal ${y}`} sub={y === fyOf(today()) ? "To date" : `Dec ${y - 1} – Nov ${y}`} sum={s} mode={currencyMode} />;
        })}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(460px, 1fr))", gap: 14 }}>
        <Card T={T} title={`What they ordered — FY${fy}`} pad={0}><ProductTable T={T} rows={products} mode={currencyMode} /></Card>
        <Card T={T} title="What they ordered — all years" pad={0}><ProductTable T={T} rows={allProducts} mode={currencyMode} /></Card>
      </div>
      <Card T={T} title={`Orders (${mine.length})`} pad={0}><OrderTable T={T} db={db} orders={mine} opts={opts} openAccount={() => {}} editable={editable} products={productList} /></Card>
    </div>
  );
}

function ProductTable({ T, rows, mode }) {
  if (!rows.length) return <div style={{ fontSize: 12, color: T.tableHeadText, padding: 12 }}>Nothing ordered.</div>;
  return (
    <table className="data-table">
      <thead><tr><th>SKU</th><th>Description</th><th style={{ textAlign: "right" }}>Qty</th><th style={{ textAlign: "right" }}>Sales</th><th style={{ textAlign: "right" }}>Orders</th></tr></thead>
      <tbody>{rows.map(r => <tr key={r.key}><td style={{ fontWeight: 500 }}>{r.label}</td><td style={{ color: T.subtext }}>{r.desc}</td><td style={{ textAlign: "right" }}>{r.qty ? fmtQty(r.qty) : ""}</td><td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{fmtMoney(displayValue(r, mode))}</td><td style={{ textAlign: "right", color: T.subtext }}>{r.count}</td></tr>)}</tbody>
    </table>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// Reports
// ═════════════════════════════════════════════════════════════════════════════
const REPORTS = [
  ["__h", "Sales"],
  ["fyreport", "Fiscal year-end report (sales & marketing)", "team"],
  ["yearend", "Year-End customer reports (PDF)"],
  ["wrapped", "🎉 BMP Supplies Wrapped (year in fun facts)"],
  ["salesrep", `${SALES_REP}'s sales`],
  ["customer", "Sales by customer"],
  ["product", "Sales by product / SKU"],
  ["custprod", "Customer × product (who ordered what)"],
  ["skubuyers", "Who buys a product (by category / SKU)"],
  ["monthly", "Monthly sales — fiscal year vs previous years"],
  ["location", "Sales by location (BRO vs CAL)"],
  ["type", "Distributors vs End Users"],
  ["city", "Sales by ship-to city"],
  ["__h", "Quotes & pipeline"],
  ["winrate", "Quote win rate"],
  ["wintype", "Win rate: Distributors vs End Users"],
  ["pipeline", "Open pipeline & expected wins"],
  ["quoteorder", "Won quotes → orders"],
  ["__h", "Production"],
  ["punits", "Units sold by month"],
  ["pplan", "Next-year build plan"],
  ["pseason", "Seasonality"],
  ["pstock", "Stock vs demand"],
  ["pquotes", "Upcoming demand from open quotes"],
  ["ppallets", "Pallets & truckloads shipped"],
  ["__h", "Financials", "margins"],
  ["income", "Income Statement", "margins"],
  ["__h", "Margins", "margins"],
  ["mcheck", "Price list margin check", "margins"],
  ["mproduct", "Profit by product (SKU)", "margins"],
  ["mcustomer", "Profit by customer", "margins"],
  ["mcategory", "Profit by category", "margins"],
  ["mmonth", "Profit by month", "margins"],
  ["__h", "Leads", "leads"],
  ["leads", "Lead tracking (End Users)", "leads"],
  ["__h", "Forecasting"],
  ["forecast", "Sales forecast (this fiscal year)"],
  ["reorder", "Customers due to reorder"],
  ["trends", "Product trends"],
  ["inactive", "Accounts that haven't ordered lately"],
];
const PIPELINE_REPORTS = ["winrate", "wintype", "pipeline", "quoteorder", "leads", "forecast", "reorder", "trends"];

// Pick a whole category (from the Products & Price List page) or one SKU
function SkuGroupPicker({ T, value, onChange, products, categories, orders }) {
  const catOf = sku => categories[sku] || products.find(p => p.sku === sku)?.category || "";
  const cats = [...new Set(products.map(p => catOf(p.sku)).filter(Boolean))].sort();
  // Every SKU on the Products list plus any other SKU that appears on orders, A → Z
  const names = new Map(products.map(p => [String(p.sku).toUpperCase(), [p.sku, p.product || p.description || ""]]));
  orders.forEach(o => (o.lines || []).forEach(l => { const k = String(l.sku || "").toUpperCase(); if (k && !names.has(k) && !/^(CUSTOM|LABELS)$/.test(k)) names.set(k, [l.sku, ""]); }));
  const skus = [...names.values()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
  return (
    <select value={value} onChange={e => onChange(e.target.value)} style={{ fontSize: 12, height: 30, minWidth: 320, borderColor: value ? undefined : T.gold }}>
      <option value="">Choose a category or SKU…</option>
      {cats.length > 0 && <optgroup label="Categories (all SKUs in it)">{cats.map(c => <option key={c} value={"cat:" + c}>{c}</option>)}</optgroup>}
      <optgroup label="SKUs (A–Z)">{skus.map(([sku, name]) => <option key={sku} value={"sku:" + sku}>{sku}{name ? ` — ${name}` : ""}</option>)}</optgroup>
    </select>
  );
}

function ReportsView({ T, db, orders, settings, opts, currencyMode, openAccount, logos, bmpLogo, quotes, leads, adSpend, canSeeLeads, ownOnly, loginName, products = [], categories = {}, subCategories = {}, costs, canCosts, loadStock }) {
  const [rep, setRep] = useState("salesrep");
  const [pick, setPick] = useState(""); // "cat:Name" | "sub:Name" | "sku:SKU" for "Who buys a product"
  const ts = useTableSort();
  useEffect(() => ts.reset(), [rep]);
  const fl = useFilters("fytd");
  const [fy, setFy] = useState(fyOf(today()));
  const [days, setDays] = useState(60);
  const list = filterOrders(orders, { ...fl.filters, currency: currencyMode });
  const cur = currencyMode === "combined" ? "CAD (combined)" : currencyMode;
  const money = r => displayValue(r, currencyMode);

  let headers = [], rows = [], csvRows = [];
  if (rep === "salesrep") {
    // John's accounts for the chosen period, against the same dates a year earlier
    const shift = d => `${+d.slice(0, 4) - 1}${d.slice(4)}`;
    const mineNow = list.filter(o => o.cust.rep === SALES_REP);
    const minePrev = filterOrders(orders, { ...fl.filters, from: shift(fl.filters.from), to: shift(fl.filters.to), currency: currencyMode }).filter(o => o.cust.rep === SALES_REP);
    const g = groupBy(mineNow, "customer", opts), pg = new Map(groupBy(minePrev, "customer", opts).map(r => [r.key, r]));
    pg.forEach((r, k) => { if (!g.some(x => x.key === k)) g.push({ ...r, cad: 0, usd: 0, combined: 0, count: 0, prevOnly: true }); });
    const total = g.reduce((s, r) => s + money(r), 0), ptotal = minePrev.length ? [...pg.values()].reduce((s, r) => s + money(r), 0) : 0;
    const ch = (a, b) => (b ? `${a >= b ? "+" : "−"}${Math.abs(((a - b) / b) * 100).toFixed(0)}%` : a ? "new" : "");
    headers = ["Customer", "Type", "Orders", `Sales ${cur}`, "Sales same dates last year", "Change", "% of total"];
    rows = g.map(r => { const p = pg.get(r.key); const pv = p ? money(p) : 0; return [r.label, r.type, r.count, fmtMoney(money(r), 2), fmtMoney(pv, 2), ch(money(r), pv), total ? ((money(r) / total) * 100).toFixed(1) + "%" : ""]; });
    csvRows = g.map(r => { const p = pg.get(r.key); const pv = p ? money(p) : 0; return [r.label, r.type, r.count, money(r).toFixed(2), pv.toFixed(2), ch(money(r), pv), total ? ((money(r) / total) * 100).toFixed(1) : ""]; });
    rows.push(["Total", "", mineNow.length, fmtMoney(total, 2), fmtMoney(ptotal, 2), ch(total, ptotal), ""]);
  } else if (["customer", "product", "location", "type", "city"].includes(rep)) {
    const g = groupBy(list, rep, opts);
    const total = g.reduce((s, r) => s + money(r), 0);
    headers = [REPORTS.find(r => r[0] === rep)[1].replace("Sales by ", "").replace(/^\w/, c => c.toUpperCase()), ...(rep === "product" ? ["Description", "Qty"] : []), ...(rep === "customer" ? ["Held by", "Type"] : []), "Orders", `Sales ${cur}`, "% of total"];
    rows = g.map(r => [r.label, ...(rep === "product" ? [r.desc, fmtQty(r.qty)] : []), ...(rep === "customer" ? [r.rep, r.type] : []), r.count, fmtMoney(money(r), 2), total ? ((money(r) / total) * 100).toFixed(1) + "%" : ""]);
    csvRows = g.map(r => [r.label, ...(rep === "product" ? [r.desc, r.qty] : []), ...(rep === "customer" ? [r.rep, r.type] : []), r.count, money(r).toFixed(2), total ? ((money(r) / total) * 100).toFixed(1) : ""]);
    rows.push(["Total", ...(rep === "product" ? ["", ""] : []), ...(rep === "customer" ? ["", ""] : []), list.length, fmtMoney(total, 2), ""]);
  } else if (rep === "custprod") {
    const m = new Map();
    list.forEach(o => (o.lines || []).forEach(l => {
      const k = o.cust.key + "|" + l.sku;
      let r = m.get(k); if (!r) { r = { cust: o.cust.name, rep: o.cust.rep, sku: l.sku, desc: l.desc, qty: 0, cad: 0, usd: 0, combined: 0, orders: new Set(), last: "" }; m.set(k, r); }
      const c = orderCurrency(o); r.qty += l.qty || 0; if (c === "USD") r.usd += l.amount || 0; else r.cad += l.amount || 0;
      r.combined += c === "USD" ? (l.amount || 0) * opts.usdToCad : (l.amount || 0); r.orders.add(o.orderNo); if (o.date > r.last) r.last = o.date;
    }));
    const g = [...m.values()].sort((a, b) => a.cust.localeCompare(b.cust) || money(b) - money(a));
    headers = ["Customer", "Held by", "SKU", "Description", "Qty", "Orders", "Last ordered", `Sales ${cur}`];
    rows = g.map(r => [r.cust, r.rep, r.sku, r.desc, fmtQty(r.qty), r.orders.size, fmtDate(r.last), fmtMoney(money(r), 2)]);
    csvRows = g.map(r => [r.cust, r.rep, r.sku, r.desc, r.qty, r.orders.size, r.last, money(r).toFixed(2)]);
  } else if (rep === "skubuyers") {
    // Everyone who ordered the chosen SKU / category / sub-category, ranked by sales
    const [kind, val] = [pick.slice(0, 3), pick.slice(4)];
    const up = x => String(x || "").trim().toUpperCase();
    const catOf = sku => categories[sku] || products.find(p => p.sku === sku)?.category || "";
    const want = !pick ? null : kind === "sku" ? new Set([up(val)])
      : new Set(products.map(p => p.sku).filter(sku => (kind === "cat" ? catOf(sku) : subCategories[sku] || "") === val).map(up));
    const m = new Map();
    if (want) list.forEach(o => (o.lines || []).forEach(l => {
      if (!want.has(up(l.sku))) return;
      let r = m.get(o.cust.key); if (!r) { r = { key: o.cust.key, cust: o.cust.name, type: o.cust.type, rep: o.cust.rep, qty: 0, cad: 0, usd: 0, combined: 0, orders: new Set(), last: "" }; m.set(o.cust.key, r); }
      const c = orderCurrency(o), a = l.amount || 0;
      r.qty += l.qty || 0; if (c === "USD") r.usd += a; else r.cad += a; r.combined += c === "USD" ? a * opts.usdToCad : a;
      r.orders.add(o.orderNo); if (o.date > r.last) r.last = o.date;
    }));
    const g = [...m.values()].filter(r => r.qty > 0 || money(r) > 0).sort((a, b) => money(b) - money(a));
    const total = g.reduce((s, r) => s + money(r), 0), tq = g.reduce((s, r) => s + r.qty, 0);
    headers = ["Customer", "Type", "Held by", "Qty", `Sales ${cur}`, "% of sales", "Avg price", "Orders", "Last ordered"];
    rows = g.map(r => [r.cust, r.type, r.rep, fmtQty(r.qty), fmtMoney(money(r), 2), total ? ((money(r) / total) * 100).toFixed(1) + "%" : "", r.qty ? fmtMoney(money(r) / r.qty, 2) : "—", r.orders.size, fmtDate(r.last)]);
    csvRows = g.map(r => [r.cust, r.type, r.rep, r.qty, money(r).toFixed(2), total ? ((money(r) / total) * 100).toFixed(1) : "", r.qty ? (money(r) / r.qty).toFixed(2) : "", r.orders.size, r.last]);
    if (g.length) rows.push(["Total", `${g.length} customer${g.length === 1 ? "" : "s"}`, "", fmtQty(tq), fmtMoney(total, 2), "100%", tq ? fmtMoney(total / tq, 2) : "—", new Set(g.flatMap(r => [...r.orders])).size, ""]);
  } else if (rep === "monthly") {
    const pool = filterOrders(orders, { ...fl.filters, from: "", to: "", currency: currencyMode });
    // Two years back is added once there is data for it (sales records start Dec 2024)
    const two = pool.some(o => o.date >= fyStart(fy - 2) && o.date <= fyEnd(fy - 2));
    headers = ["Month", `FY${fy} ${cur}`, `FY${fy - 1} ${cur}`, "Change", ...(two ? [`FY${fy - 2} ${cur}`, `Change vs FY${fy - 2}`] : []), `FY${fy} orders`, `FY${fy - 1} orders`, ...(two ? [`FY${fy - 2} orders`] : [])];
    let a = 0, b = 0, c2 = 0;
    const pct = (x, y) => y ? (((x - y) / y) * 100).toFixed(0) + "%" : "";
    for (let i = 0; i < 12; i++) {
      const d = parseYmd(fyStart(fy)); d.setMonth(d.getMonth() + i);
      const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      const pym = `${d.getFullYear() - 1}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      const s1 = sumOrders(pool.filter(o => o.date.slice(0, 7) === ym), opts), s2 = sumOrders(pool.filter(o => o.date.slice(0, 7) === pym), opts);
      const p2ym = `${d.getFullYear() - 2}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      const s3 = sumOrders(pool.filter(o => o.date.slice(0, 7) === p2ym), opts);
      const v1 = money(s1), v2 = money(s2), v3 = money(s3); a += v1; b += v2; c2 += v3;
      const ch = pct(v1, v2);
      rows.push([fmtMonth(ym + "-01"), fmtMoney(v1, 2), fmtMoney(v2, 2), ch, ...(two ? [fmtMoney(v3, 2), pct(v1, v3)] : []), s1.count, s2.count, ...(two ? [s3.count] : [])]);
      csvRows.push([ym, v1.toFixed(2), v2.toFixed(2), ch, ...(two ? [v3.toFixed(2), pct(v1, v3)] : []), s1.count, s2.count, ...(two ? [s3.count] : [])]);
    }
    rows.push(["Total", fmtMoney(a, 2), fmtMoney(b, 2), pct(a, b), ...(two ? [fmtMoney(c2, 2), pct(a, c2)] : []), "", "", ...(two ? [""] : [])]);
  } else if (rep === "inactive") {
    const last = new Map();
    orders.forEach(o => { const r = last.get(o.cust.key); if (!r || o.date > r.date) last.set(o.cust.key, { date: o.date, cust: o.cust }); });
    settings.accounts.forEach(a => { if (!last.has(a.name)) last.set(a.name, { date: "", cust: { key: a.name, name: a.name, rep: a.rep, type: a.type } }); });
    const fySum = new Map(groupBy(orders.filter(o => fyOf(o.date) === fyOf(today())), "customer", opts).map(r => [r.key, r]));
    const lastFy = new Map(groupBy(orders.filter(o => fyOf(o.date) === fyOf(today()) - 1), "customer", opts).map(r => [r.key, r]));
    const g = [...last.values()].filter(r => !r.date || daysBetween(r.date, today()) >= days)
      .filter(r => (fl.f.rep === "all" || r.cust.rep === fl.f.rep) && (fl.f.type === "all" || r.cust.type === fl.f.type))
      .sort((a, b) => (a.date || "0") < (b.date || "0") ? 1 : -1);
    headers = ["Customer", "Rep", "Type", "Last order", "Days since", "Sales this FY", "Sales last FY"];
    rows = g.map(r => [r.cust.name, r.cust.rep, r.cust.type, r.date ? fmtDate(r.date) : "No orders on file", r.date ? daysBetween(r.date, today()) : "", fySum.get(r.cust.key) ? fmtMoney(money(fySum.get(r.cust.key))) : "", lastFy.get(r.cust.key) ? fmtMoney(money(lastFy.get(r.cust.key))) : ""]);
    csvRows = g.map(r => [r.cust.name, r.cust.rep, r.cust.type, r.date, r.date ? daysBetween(r.date, today()) : "", fySum.get(r.cust.key) ? money(fySum.get(r.cust.key)).toFixed(2) : "", lastFy.get(r.cust.key) ? money(lastFy.get(r.cust.key)).toFixed(2) : ""]);
  }
  const fys = [...new Set([fyOf(today()), ...orders.map(o => fyOf(o.date))])].sort((a, b) => b - a);
  const title = REPORTS.find(r => r[0] === rep)[1];
  const custCol = (rep === "customer" || rep === "custprod" || rep === "inactive" || rep === "skubuyers") ? 0 : -1;
  const keyFor = label => orders.find(o => o.cust.name === label)?.cust.key || label;

  const shownRows = ts.apply(rows, r => r, r => r[0] === "Total");
  return (
    <div style={{ display: "flex", gap: 16,}}>
      <div style={{ width: 230, flexShrink: 0, display: "flex", flexDirection: "column", gap: 2 }}>
        {REPORTS.filter(r => (r[2] !== "leads" || canSeeLeads) && (r[2] !== "margins" || canCosts) && (r[2] !== "team" || !ownOnly)).map(([k, l], i) => k === "__h" ? (
          // Section heading: gold title with a rule running under it, extra space above each new section
          <div key={"h" + i} style={{ margin: i ? "20px 0 6px" : "0 0 6px", padding: "0 10px 6px", borderBottom: `2px solid ${T.gold}`, fontSize: 11, textTransform: "uppercase", letterSpacing: ".12em", color: T.gold, fontWeight: 700 }}>{l}</div>
        ) : (
          <button key={k} onClick={() => setRep(k)} style={{ textAlign: "left", background: rep === k ? T.activeBg : "transparent", border: "none", borderLeft: `2px solid ${rep === k ? T.gold : "transparent"}`, color: rep === k ? T.text : T.subtext, padding: "7px 10px 7px 14px", fontSize: 12 }}>{l}</button>
        ))}
      </div>
      {rep === "fyreport" && !ownOnly ? <FiscalYearReport T={T} orders={orders} quotes={quotes} leads={leads} adSpend={adSpend} settings={settings} opts={opts} categories={categories} canSeeLeads={canSeeLeads} />
      : PRODUCTION_REPORTS.includes(rep) ? <div style={{ flex: 1, minWidth: 0 }}><ProductionReport key={rep} T={T} rep={rep} orders={orders} products={products} categories={categories} quotes={quotes} loadStock={loadStock} /></div>
      : rep === "income" && canCosts ? <div style={{ flex: 1, minWidth: 0 }}><CostGate T={T} costs={costs} loginName={loginName}><IncomeStatement T={T} costs={costs} loginName={loginName} /></CostGate></div>
      : rep === "mcheck" && canCosts ? <div style={{ flex: 1, minWidth: 0 }}><CostGate T={T} costs={costs} loginName={loginName}><PriceMarginCheck T={T} products={products} categories={categories} costs={costs?.costs || {}} /></CostGate></div>
      : MARGIN_REPORTS.includes(rep) && canCosts ? <div style={{ flex: 1, minWidth: 0 }}><CostGate T={T} costs={costs} loginName={loginName}><MarginReport key={rep} T={T} rep={rep} orders={orders} settings={settings} costs={costs?.costs || {}} categories={categories} /></CostGate></div>
      : PIPELINE_REPORTS.includes(rep) ? (() => {
        const pp = { T, orders, opts, currencyMode, settings, quotes, ownOnly, loginName, openAccount };
        return rep === "winrate" ? <QuoteWinRateReport key="winrate" {...pp} />
          : rep === "wintype" ? <QuoteWinRateReport key="wintype" {...pp} initialBy="type" title="Win rate: Distributors vs End Users" />
          : rep === "pipeline" ? <OpenPipelineReport {...pp} />
          : rep === "quoteorder" ? <QuoteToOrderReport {...pp} />
          : rep === "leads" ? <LeadReport {...pp} leads={leads} adSpend={adSpend} />
          : rep === "forecast" ? <SalesForecastReport {...pp} />
          : rep === "reorder" ? <ReorderReport {...pp} />
          : <ProductTrendsReport {...pp} />;
      })() : rep === "wrapped" ? <WrappedReport T={T} db={db} orders={orders} quotes={quotes} products={products} />
      : rep === "yearend" ? <YearEndPicker T={T} orders={orders} settings={settings} opts={opts} logos={logos} bmpLogo={bmpLogo} openAccount={openAccount} products={products} categories={categories} /> :
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
          <div style={{ fontSize: 15, fontWeight: 600, color: T.text }}>{title}</div>
          <div style={{ flex: 1 }} />
          <button className="btn" onClick={() => downloadCSV(`${rep}-report.csv`, headers, csvRows)}>Export CSV</button>
          <button className="btn" onClick={() => printReport(title, rep === "monthly" ? `Fiscal ${fy} vs ${fy - 1}${orders.some(o => o.date >= fyStart(fy - 2) && o.date <= fyEnd(fy - 2)) ? ` and ${fy - 2}` : ""}` : rep === "inactive" ? `No orders in ${days}+ days` : `${fmtDate(fl.range[0])} – ${fmtDate(fl.range[1])}`, headers, shownRows)}>Print / PDF</button>
        </div>
        {rep === "monthly" ? (
          <div style={{ display: "flex", gap: 8, marginBottom: 12, alignItems: "center", flexWrap: "wrap" }}>
            <select value={fy} onChange={e => setFy(+e.target.value)} style={{ fontSize: 11, height: 28 }}>{fys.map(y => <option key={y} value={y}>Fiscal {y}</option>)}</select>
            <FilterBar T={T} orders={orders} fl={fl} show={["customer", "sku", "location", "rep", "type"]} />
          </div>
        ) : rep === "inactive" ? (
          <div style={{ display: "flex", gap: 8, marginBottom: 12, alignItems: "center", fontSize: 12 }}>
            No orders in the last <input type="number" value={days} onChange={e => setDays(+e.target.value || 0)} style={{ width: 70, height: 28 }} /> days
            <select value={fl.f.rep} onChange={e => fl.setF(p => ({ ...p, rep: e.target.value }))} style={{ fontSize: 11, height: 28 }}><option value="all">All account holders</option>{REPS.map(r => <option key={r}>{r}</option>)}</select>
            <select value={fl.f.type} onChange={e => fl.setF(p => ({ ...p, type: e.target.value }))} style={{ fontSize: 11, height: 28 }}><option value="all">Distributors + End Users</option><option>Distributor</option><option>End User</option></select>
          </div>
        ) : rep === "skubuyers" ? (
          <div style={{ display: "flex", gap: 8, marginBottom: 12, alignItems: "center", flexWrap: "wrap" }}>
            <SkuGroupPicker T={T} value={pick} onChange={setPick} products={products} categories={categories} orders={orders} />
            <FilterBar T={T} orders={orders} fl={fl} show={["location", "rep", "type"]} />
          </div>
        ) : <FilterBar T={T} orders={rep === "salesrep" ? orders.filter(o => o.cust.rep === SALES_REP) : orders} fl={fl} show={rep === "salesrep" ? ["customer", "sku", "location", "type"] : ["customer", "sku", "location", "rep", "type"]} />}
        {rows.length > 3 && <div style={{ marginBottom: 8 }}><input value={ts.q} onChange={e => ts.setQ(e.target.value)} placeholder="Filter rows…" style={{ fontSize: 11, height: 26, width: 220 }} /> <span style={{ fontSize: 10, color: T.tableHeadText }}>Click a column heading to sort</span></div>}
        <Card T={T} pad={0}>
          {!rows.length ? <div style={{ fontSize: 12, color: T.tableHeadText, padding: 12 }}>{rep === "skubuyers" && !pick ? "Choose a category or SKU above to see who buys it." : "No data for these filters."}</div> : (
            <div style={{ overflowX: "auto" }}>
              <table className="data-table">
                <thead><tr>{headers.map((h, i) => <th key={i} onClick={() => ts.toggle(i)} title="Click to sort" style={{ textAlign: i > 0 && /Sales|Qty|Orders|%|Change|Days|FY/.test(h) ? "right" : "left", cursor: "pointer", userSelect: "none", whiteSpace: "nowrap" }}>{h}{ts.arrow(i)}</th>)}</tr></thead>
                <tbody>{shownRows.map((r, i) => (
                  <tr key={i} style={{ fontWeight: r[0] === "Total" ? 600 : 400 }}>
                    {r.map((c, j) => <td key={j} onClick={j === custCol && r[0] !== "Total" ? () => openAccount(keyFor(c)) : undefined}
                      style={{ textAlign: j > 0 && /Sales|Qty|Orders|%|Change|Days|FY/.test(headers[j]) ? "right" : "left", cursor: j === custCol ? "pointer" : "default", fontVariantNumeric: "tabular-nums" }}>{c}</td>)}
                  </tr>))}</tbody>
              </table>
            </div>
          )}
        </Card>
      </div>}
    </div>
  );
}

// Pick customers and a fiscal year → one PDF with a "Year in Review" for each
function YearEndPicker({ T, orders, settings, opts, logos, bmpLogo, openAccount, products = [], categories = {} }) {
  // Calendar years (Paul: "2027 compared to 2026", not fiscal). Default: this year from November on.
  const thisYear = +today().slice(0, 4);
  const years = [...new Set([thisYear, ...orders.map(o => +o.date.slice(0, 4))])].sort((a, b) => b - a);
  const [fy, setFy] = useState(+today().slice(5, 7) >= 11 ? thisYear : thisYear - 1);
  const per = reviewPeriod(fy);
  const [typeF, setTypeF] = useState("Distributor");
  const [repF, setRepF] = useState("all");
  const [sel, setSel] = useState({});
  const rows = useMemo(() => {
    const m = new Map();
    orders.forEach(o => {
      let r = m.get(o.cust.key);
      if (!r) { r = { key: o.cust.key, name: o.cust.name, rep: o.cust.rep, type: o.cust.type, orders: [] }; m.set(o.cust.key, r); }
      r.orders.push(o);
    });
    return [...m.values()].map(r => ({ ...r, cur: sumOrders(r.orders.filter(o => o.date >= per.from && o.date <= per.to), { ...opts, includeFreight: false }).combined, prev: sumOrders(r.orders.filter(o => o.date >= per.pfrom && o.date <= per.pto), { ...opts, includeFreight: false }).combined }))
      .filter(r => (r.cur || r.prev) && (typeF === "all" || r.type === typeF) && (repF === "all" || r.rep === repF))
      .sort((a, b) => b.cur - a.cur);
  }, [orders, fy, typeF, repF, opts]); // eslint-disable-line
  const chosen = rows.filter(r => sel[r.key]);
  const make = list => openYearInReview({ customers: list, year: fy, allOrders: orders, products, categories, usdToCad: opts.usdToCad, logos, bmpLogo });
  const all = rows.length && chosen.length === rows.length;
  return (
    <div style={{ flex: 1, minWidth: 0 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
        <div style={{ fontSize: 15, fontWeight: 600, color: T.text }}>Year-End customer reports</div>
        <div style={{ flex: 1 }} />
        <button className="btn-gold" style={{ padding: "6px 14px", fontSize: 11, opacity: chosen.length ? 1 : .5 }} disabled={!chosen.length} onClick={() => make(chosen)}>Create PDF for {chosen.length || ""} selected</button>
      </div>
      <div style={{ fontSize: 11, color: T.tableHeadText, marginBottom: 10, lineHeight: 1.5 }}>
        Each customer gets a two-page "Year in Review" for the calendar year vs the year before: total purchases, orders and average order, month by month, spending by category, their top 10 products, what's new for them, and products popular with distributors like them.
        The report opens in a new window — choose "Save as PDF" in the print dialog.
      </div>
      <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
        <select value={fy} onChange={e => setFy(+e.target.value)} style={{ fontSize: 11, height: 28 }}>{years.map(y => <option key={y} value={y}>{y}{y === thisYear ? " (so far)" : ""} vs {y - 1}</option>)}</select>
        <select value={typeF} onChange={e => setTypeF(e.target.value)} style={{ fontSize: 11, height: 28 }}><option value="Distributor">Distributors</option><option value="End User">End Users</option><option value="all">Distributors + End Users</option></select>
        <select value={repF} onChange={e => setRepF(e.target.value)} style={{ fontSize: 11, height: 28 }}><option value="all">All account holders</option>{REPS.map(r => <option key={r}>{r}</option>)}</select>
      </div>
      <Card T={T} pad={0}>
        {!rows.length ? <div style={{ fontSize: 12, color: T.tableHeadText, padding: 12 }}>No customers with purchases in {fy} or {fy - 1}.</div> : (
          <table className="data-table">
            <thead><tr>
              <th style={{ width: 30 }}><input type="checkbox" checked={!!all} onChange={() => setSel(all ? {} : Object.fromEntries(rows.map(r => [r.key, true])))} /></th>
              <th>Customer</th><th>Held by</th><th style={{ textAlign: "right" }}>{fy}{per.inProgress ? " so far" : ""} (CAD)</th><th style={{ textAlign: "right" }}>{fy - 1}{per.inProgress ? " same dates" : ""} (CAD)</th><th style={{ textAlign: "right" }}>Change</th><th></th>
            </tr></thead>
            <tbody>{rows.map(r => {
              const ch = r.prev ? ((r.cur - r.prev) / r.prev) * 100 : null;
              return (
                <tr key={r.key}>
                  <td><input type="checkbox" checked={!!sel[r.key]} onChange={() => setSel(p => ({ ...p, [r.key]: !p[r.key] }))} /></td>
                  <td><a style={{ cursor: "pointer" }} onClick={() => openAccount(r.key)}>{r.name}</a></td>
                  <td style={{ color: T.subtext }}>{r.rep}</td>
                  <td style={{ textAlign: "right" }}>{fmtMoney(r.cur)}</td><td style={{ textAlign: "right", color: T.subtext }}>{fmtMoney(r.prev)}</td>
                  <td style={{ textAlign: "right", color: ch == null ? T.tableHeadText : ch >= 0 ? "#5a9e5a" : "#c86a5a" }}>{ch == null ? "new" : `${ch >= 0 ? "▲" : "▼"} ${Math.abs(ch).toFixed(0)}%`}</td>
                  <td><button className="btn" onClick={() => make([r])}>PDF</button></td>
                </tr>);
            })}</tbody>
          </table>
        )}
      </Card>
    </div>
  );
}

function printReport(title, sub, headers, rows) {
  const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const w = window.open("", "_blank");
  if (!w) return;
  w.document.write(`<html><head><title>${esc(title)}</title><style>body{font-family:Helvetica,Arial,sans-serif;font-size:11px;padding:24px}h1{font-size:16px;margin:0}div{color:#777;margin:4px 0 14px}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #ddd;padding:4px 6px;text-align:left}th{background:#f2f2f0;font-size:10px;text-transform:uppercase}</style></head><body><h1>BMP Supplies — ${esc(title)}</h1><div>${esc(sub)} · printed ${new Date().toLocaleDateString("en-CA")}</div><table><thead><tr>${headers.map(h => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table><script>window.onload=()=>window.print()</script></body></html>`);
  w.document.close();
}

// ═════════════════════════════════════════════════════════════════════════════
// Quote matches — orders that look like they came from a quote in the hub
// ═════════════════════════════════════════════════════════════════════════════
// When a quote is marked won, its lines become what was actually ordered (products, then
// freight and fees). The original quoted lines are kept once in quotedLineItems.
let lineSeq = Date.now();
function quoteFromOrder(quote, order, wonOption = null) {
  const base = {};
  (quote.lineItems || []).forEach(li => { if (li.sku) base[String(li.sku).toUpperCase()] = li.basePrice; });
  const item = (sku, description, qty, unitPrice) => ({ id: ++lineSeq, sku, description, qty, unitPrice: Math.round(unitPrice * 100) / 100,
    increase: 0, basePrice: base[String(sku).toUpperCase()] ?? Math.round(unitPrice * 100) / 100 });
  const lines = (order.lines || []).map(l => item(l.sku || "", l.desc || "", l.qty || 1, l.price ?? (l.qty ? (l.amount || 0) / l.qty : l.amount || 0)));
  (order.charges || []).filter(c => c.amount).forEach(c => lines.push(item("", c.label || "Freight", 1, c.amount)));
  return {
    lineItems: lines.length ? lines : quote.lineItems,
    quotedLineItems: quote.quotedLineItems || quote.lineItems || [],
    // Options collapse to what was actually ordered; the offered options are kept for reference
    ...(hasOptions(quote) ? { quotedOptions: quote.options, options: null, wonOption, wonOptionName: quote.options[wonOption - 1]?.name || "" } : {}),
    currency: order.currency || quote.currency,
    wonOrderNo: order.orderNo,
  };
}
// Every Won quote should have its order attached: list the ones that don't, with the likeliest orders
function WonQuoteAudit({ T, audit, orders, quotes = [], settings, saveSettings, opts, openAccount, loginName }) {
  const [typed, setTyped] = useState({});
  const [open, setOpen] = useState(true);
  const [showIgnored, setShowIgnored] = useState(false);
  const ignoredMap = settings.wonNoOrder || {};
  const ignored = quotes.filter(q => ignoredMap[String(q.id)] && q.quoteStatus === "won");
  const ignore = q => saveSettings({ wonNoOrder: { [String(q.id)]: { by: loginName || "", at: new Date().toISOString() } } });
  const unignore = q => saveSettings({ wonNoOrder: { [String(q.id)]: deleteField() } });
  const ignoredList = ignored.length > 0 && (
    <div style={{ fontSize: 11, color: T.tableHeadText, padding: "8px 14px" }}>
      {ignored.length} Won quote{ignored.length > 1 ? "s" : ""} marked "no order needed" · <a style={{ cursor: "pointer" }} onClick={() => setShowIgnored(!showIgnored)}>{showIgnored ? "hide" : "show"}</a>
      {showIgnored && ignored.map(q => <div key={q.id} style={{ marginTop: 4 }}>{q.quoteNum} · {q.company || q.name} · {fmtMoney(quoteValue(q), 2)} <span style={{ color: T.tableHeadText }}>({ignoredMap[String(q.id)]?.by || "—"})</span> <a style={{ cursor: "pointer", marginLeft: 6 }} onClick={() => unignore(q)}>undo</a></div>)}
    </div>
  );
  if (!audit.length) return ignoredList ? <Card T={T} title="Won quotes without an order (0)" pad={0}>{ignoredList}</Card> : null;
  const linkedOrders = settings.quoteLinks || {};
  const link = (orderNo, q) => saveSettings({ quoteLinks: { [orderNo]: String(q.id) } });
  // One click for the clear-cut ones: best order scores 85%+ and no other quote wants the same order
  const strong = [], used = new Set();
  audit.map(a => ({ a, c: a.candidates[0] })).filter(x => x.c && x.c.score >= 0.85 && (!x.a.candidates[1] || x.a.candidates[1].score < x.c.score - 0.1))
    .sort((x, y) => y.c.score - x.c.score).forEach(x => { if (!used.has(x.c.order.orderNo)) { used.add(x.c.order.orderNo); strong.push(x); } });
  const linkTyped = a => {
    const no = String(typed[a.quote.id] || "").trim().toUpperCase();
    const o = orders.find(x => x.orderNo.toUpperCase() === no);
    if (!o) return alert(`Order ${no} isn't in the Sales Summary. Check the number (e.g. BRO10912 or CAL16401).`);
    if (linkedOrders[o.orderNo]) return alert(`${o.orderNo} is already linked to another quote. Unlink it below first if that one is wrong.`);
    link(o.orderNo, a.quote); setTyped(t => ({ ...t, [a.quote.id]: "" }));
  };
  const head = { fontSize: 10, textTransform: "uppercase", color: T.tableHeadText, letterSpacing: ".06em" };
  return (
    <Card T={T} title={`Won quotes without an order (${audit.length})`} pad={0}
      right={<div style={{ display: "flex", gap: 8 }}>
        {strong.length > 0 && <button className="btn-gold" style={{ padding: "5px 12px", fontSize: 11 }} onClick={() => {
          if (!confirm(`Link ${strong.length} Won quote${strong.length > 1 ? "s" : ""} to the order that clearly matches (85%+)?\n\n` + strong.map(x => `${x.a.quote.quoteNum} → ${x.c.order.orderNo}`).join("\n"))) return;
          saveSettings({ quoteLinks: Object.fromEntries(strong.map(x => [x.c.order.orderNo, String(x.a.quote.id)])) });
        }}>Link {strong.length} clear match{strong.length > 1 ? "es" : ""}</button>}
        <button className="btn" onClick={() => setOpen(!open)}>{open ? "Hide" : "Show"}</button>
      </div>}>
      <div style={{ fontSize: 12, color: T.subtext, padding: "10px 14px", borderBottom: `1px solid ${T.border}` }}>
        Every Won quote should have its order attached. These are marked Won but aren't linked yet — pick the right order, or type the order number if it isn't suggested.
        Linking doesn't change the quote; it just connects it to the order (for the Won quotes → orders report).
        No order to attach (e.g. paid by Square)? Click <b>No order needed</b> — it stays Won and drops off this list.
      </div>
      {open && audit.map(a => (
        <div key={a.quote.id} style={{ padding: "12px 14px", borderBottom: `1px solid ${T.border}`, display: "grid", gridTemplateColumns: "minmax(220px, 1fr) 2fr", gap: 16 }}>
          <div>
            <div style={head}>Won quote</div>
            <div style={{ fontSize: 13, fontWeight: 600, color: T.text }}>{a.quote.quoteNum} · {a.quote.company || a.quote.name}</div>
            <div style={{ fontSize: 11, color: T.subtext }}>{a.quoteDate ? fmtDate(a.quoteDate) : "—"} · {fmtMoney(a.value, 2)} {a.quote.currency || ""} · by {a.quote.savedBy || "—"}</div>
            <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
              <input value={typed[a.quote.id] || ""} onChange={e => setTyped(t => ({ ...t, [a.quote.id]: e.target.value }))} onKeyDown={e => e.key === "Enter" && linkTyped(a)} placeholder="Order # e.g. BRO10912" style={{ fontSize: 11, height: 26, width: 150 }} />
              <button className="btn" disabled={!typed[a.quote.id]} onClick={() => linkTyped(a)}>Link</button>
            </div>
            <button className="btn" style={{ marginTop: 6, fontSize: 10, padding: "3px 10px" }} onClick={() => ignore(a.quote)}>No order needed</button>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {!a.candidates.length && <div style={{ fontSize: 12, color: T.tableHeadText, alignSelf: "center", marginTop: 14 }}>No likely order found — type the order number on the left.</div>}
            {a.candidates.map(c => (
              <div key={c.order.orderNo} style={{ display: "flex", gap: 12, alignItems: "center" }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: T.text }}>{c.order.orderNo} · <a style={{ cursor: "pointer" }} onClick={() => openAccount(c.order.cust.key)}>{c.order.cust.name}</a> <span style={{ fontWeight: 400, color: T.subtext }}>· {fmtDate(c.order.date)} · {fmtMoney(orderAmount(c.order, opts.includeFreight), 2)} {orderCurrency(c.order)} · {Math.round(c.score * 100)}% match</span></div>
                  <div style={{ fontSize: 11, color: T.tableHeadText, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.reasons.join(" · ")} — {(c.order.lines || []).map(l => `${l.sku} ×${fmtQty(l.qty)}`).join(", ")}</div>
                </div>
                <button className="btn-gold" style={{ padding: "4px 12px", fontSize: 11 }} onClick={() => link(c.order.orderNo, a.quote)}>Link</button>
              </div>
            ))}
          </div>
        </div>
      ))}
      {ignoredList}
    </Card>
  );
}

function QuoteMatchesView({ T, matches, wonAudit = [], loginName, settings, saveSettings, opts, quotes, updateQuoteStatus, openAccount, orders }) {
  const link = (m, markWon) => {
    if (markWon) {
      // A quote with options: confirm which option they chose (the closest one is pre-picked)
      if (hasOptions(m.quote)) return pickWonOption(m.quote, m.option || closestOption(m.quote, m.order.total || 0)).then(n => {
        if (!n) return;
        updateQuoteStatus(m.quote, "won", quoteFromOrder(m.quote, m.order, n));
        saveSettings({ quoteLinks: { ...(settings.quoteLinks || {}), [m.order.orderNo]: String(m.quote.id) } });
      });
      updateQuoteStatus(m.quote, "won", quoteFromOrder(m.quote, m.order));
    }
    saveSettings({ quoteLinks: { ...(settings.quoteLinks || {}), [m.order.orderNo]: String(m.quote.id) } });
  };
  const dismiss = m => saveSettings({ dismissedMatches: { ...(settings.dismissedMatches || {}), [`${m.order.orderNo}|${m.quote.id}`]: true } });
  const linked = Object.entries(settings.quoteLinks || {}).map(([no, qid]) => ({ order: orders.find(o => o.orderNo === no), quote: quotes.find(q => String(q.id) === qid), no }))
    .filter(x => x.order).sort((a, b) => (a.order.date < b.order.date ? 1 : -1));
  const unlink = no => saveSettings({ quoteLinks: { [no]: deleteField() } });
  const qTotal = q => quoteValue(q); // options: the average (or the won option)

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ fontSize: 12, color: T.subtext, lineHeight: 1.5 }}>
        These orders look like they came from a quote in the Quote Maker — same customer, the same SKUs, and quoted before the order date.
        Mark the quote <b>Won</b> to keep Pipeline and Lead Tracking accurate, or dismiss it if it's not the same deal.
      </div>
      <WonQuoteAudit T={T} audit={wonAudit} orders={orders} quotes={quotes} settings={settings} saveSettings={saveSettings} opts={opts} openAccount={openAccount} loginName={loginName} />
      {!matches.length && <Empty T={T}>No possible quote matches right now.</Empty>}
      {matches.map(m => (
        <div key={m.order.orderNo + m.quote.id} style={{ background: T.cardBg, border: `1px solid ${T.border}`, borderRadius: 3, padding: 14, display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 16, alignItems: "center" }}>
          <div>
            <div style={{ fontSize: 10, textTransform: "uppercase", color: T.tableHeadText, letterSpacing: ".06em" }}>Order</div>
            <div style={{ fontSize: 13, fontWeight: 600, color: T.text }}>{m.order.orderNo} · <a style={{ cursor: "pointer" }} onClick={() => openAccount(m.order.cust.key)}>{m.order.cust.name}</a></div>
            <div style={{ fontSize: 11, color: T.subtext }}>{fmtDate(m.order.date)} · {fmtMoney(orderAmount(m.order, opts.includeFreight), 2)} {orderCurrency(m.order)}</div>
            <div style={{ fontSize: 11, color: T.tableHeadText }}>{(m.order.lines || []).map(l => `${l.sku} ×${fmtQty(l.qty)}`).join(", ")}</div>
          </div>
          <div>
            <div style={{ fontSize: 10, textTransform: "uppercase", color: T.tableHeadText, letterSpacing: ".06em" }}>Possible quote · {Math.round(m.score * 100)}% match</div>
            <div style={{ fontSize: 13, fontWeight: 600, color: T.text }}>{m.quote.quoteNum} · {m.quote.company || m.quote.name} <span className="pill" style={{ background: T.tag, color: T.tagText, border: `1px solid ${T.tagBorder}` }}>{m.quote.quoteStatus || "inprogress"}</span></div>
            <div style={{ fontSize: 11, color: T.subtext }}>{m.quoteDate ? fmtDate(m.quoteDate) : m.quote.savedDate} · {fmtMoney(qTotal(m.quote), 2)} {m.quote.currency || ""} · by {m.quote.savedBy || "—"}</div>
            <div style={{ fontSize: 11, color: T.tableHeadText }}>{m.reasons.join(" · ")}</div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <button className="btn-gold" style={{ padding: "6px 12px", fontSize: 11 }} onClick={() => link(m, true)}>{m.quote.quoteStatus === "won" ? "Link (already Won)" : "Mark quote Won"}</button>
            <button className="btn" onClick={() => dismiss(m)}>Not a match</button>
          </div>
        </div>
      ))}
      {linked.length > 0 && (
        <Card T={T} title={`Linked orders & quotes (${linked.length})`} pad={0}>
          <table className="data-table">
            <thead><tr><th>Order</th><th>Date</th><th>Customer</th><th>Quote</th><th>Quote status</th><th></th></tr></thead>
            <tbody>{linked.map(x => <tr key={x.no}><td>{x.no}</td><td>{fmtDate(x.order.date)}</td><td>{x.order.cust.name}</td><td>{x.quote ? `${x.quote.quoteNum} · ${x.quote.company || x.quote.name}` : "(quote deleted)"}</td><td>{x.quote?.quoteStatus || ""}</td><td><button className="btn-del" onClick={() => unlink(x.no)}>Unlink</button></td></tr>)}</tbody>
          </table>
        </Card>
      )}
    </div>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// Settings
// ═════════════════════════════════════════════════════════════════════════════
// Hourly automatic sync on GitHub (scripts/autosync.mjs) — status and one-time setup
const SECRET_URL = "https://github.com/paullinde-oss/sales-hub/settings/secrets/actions/new";
function AutoSyncCard({ T, settings, connected }) {
  const [copied, setCopied] = useState(false);
  const a = settings.autoSync;
  const fresh = a && Date.now() - new Date(a.at) < 3 * 3600e3;
  const copy = async () => { try { await navigator.clipboard.writeText(dropboxRefreshToken()); setCopied(true); } catch { prompt("Copy this key:", dropboxRefreshToken()); } };
  return (
    <Card T={T} title="Automatic sync (every hour)">
      <div style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 12, marginBottom: 10 }}>
        <span style={{ color: !a ? "#c8a030" : a.ok && fresh ? "#5a9e5a" : "#c86a5a" }}>●</span>
        {!a ? "Not set up yet — new orders only come in when someone with Dropbox connected opens Sales Summary."
          : a.ok ? <>Running. Last automatic sync {timeAgo(a.at)}{a.added || a.updated ? ` (${a.added} new, ${a.updated} updated)` : ""}.{!fresh && " That's longer ago than expected — check the steps below."}</>
          : <>Last automatic sync {timeAgo(a.at)} failed: {a.error}</>}
      </div>
      <div style={{ fontSize: 11, color: T.tableHeadText, lineHeight: 1.6 }}>
        Once set up, new order confirmations are read every hour on their own, even when nobody has the hub open. One-time setup (or redo it if the sync says Dropbox expired):
        <ol style={{ margin: "6px 0 0 18px", padding: 0 }}>
          <li>Make sure Dropbox is connected on this computer (above).</li>
          <li><button className="btn" style={{ padding: "2px 10px" }} disabled={!connected} onClick={copy}>{copied ? "✓ Copied" : "Copy Dropbox key"}</button> — keep it private; it gives access to the Dropbox.</li>
          <li>Open <a href={SECRET_URL} target="_blank" rel="noreferrer" style={{ color: T.gold }}>GitHub → New secret</a>, Name: <code style={{ color: T.text }}>DROPBOX_REFRESH_TOKEN</code>, paste the key into Secret, click <b>Add secret</b>. (If it already exists, open it and click Update.)</li>
          <li>Done — the first automatic sync runs within the hour and shows here.</li>
        </ol>
      </div>
    </Card>
  );
}

// Orders that came out at $0 / no price — open one to fix the products & freight, or confirm it's really $0
function ZeroOrdersCard({ T, db, orders, opts, openAccount, settings, saveSettings, products }) {
  const list = orders.filter(needsLook);
  return (
    <Card T={T} title={`Orders at $0 — check these (${list.length})`} pad={0}>
      <div style={{ fontSize: 11, color: T.tableHeadText, padding: "8px 12px" }}>
        Orders whose amount came out at $0 or with no price (e.g. the PDF couldn't be read, or only a bill of lading was found). Click one to add its products and freight, or "It's right at $0" if it really was free.
      </div>
      {list.length ? <OrderTable T={T} db={db} orders={list} opts={opts} openAccount={openAccount} settings={settings} saveSettings={saveSettings} products={products} editable />
        : <div style={{ fontSize: 12, color: "#34c77b", padding: "4px 12px 12px" }}>✓ None — every order has an amount.</div>}
    </Card>
  );
}

function SettingsView({ T, db, orders, opts, settings, saveSettings, connected, setConnected, seenCount, loginName, openAccount, logos, gaps = [], issues = {}, products = [] }) {
  const [folders, setFolders] = useState(settings.folders.join("\n"));
  const [since, setSince] = useState(settings.since);
  const [rate, setRate] = useState(settings.usdToCad);
  const withOrig = list => list.map(a => ({ ...a, _orig: a.name }));
  const [accts, setAccts] = useState(withOrig(settings.accounts));
  const [dirty, setDirty] = useState(false);
  const [logoKey, setLogoKey] = useState(settings.logoDevKey || "");
  const [siteMsg, setSiteMsg] = useState("");
  const [picker, setPicker] = useState(null); // "oc" | "logo" while the folder browser is open
  useEffect(() => { if (!dirty) setAccts(withOrig(settings.accounts)); }, [settings.accounts, dirty]);

  const unmatched = useMemo(() => {
    const m = new Map();
    orders.filter(o => !o.cust.matched).forEach(o => { const r = m.get(o.cust.key) || { key: o.cust.key, name: o.cust.name, n: 0, type: o.cust.type }; r.n++; m.set(o.cust.key, r); });
    return [...m.values()].sort((a, b) => b.n - a.n);
  }, [orders]);

  const upd = (i, patch) => { setDirty(true); setAccts(a => a.map((x, j) => (j === i ? { ...x, ...patch } : x))); };
  const saveAccts = async () => {
    const list = accts.filter(a => a.name.trim()).map(a => ({ ...a, name: a.name.trim() }));
    const names = list.map(a => a.name.toLowerCase());
    if (new Set(names).size !== names.length) return alert("Two accounts have the same name — please make them different.");
    await saveAccounts({ db, settings, saveSettings, logos, accounts: list.map(({ _orig, ...a }) => a), renames: list.filter(a => a._orig && a._orig !== a.name).map(a => [a._orig, a.name]) });
    setDirty(false);
  };
  const lbl = { fontSize: 10, textTransform: "uppercase", letterSpacing: ".06em", color: T.tableHeadText, marginBottom: 4 };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <Card T={T} title="Dropbox">
        <div style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 12, marginBottom: 12 }}>
          <span style={{ color: connected ? "#5a9e5a" : "#c8a030" }}>●</span>
          {connected ? "Dropbox is connected on this computer." : "Dropbox isn't connected on this computer."}
          {connected ? <button className="btn" onClick={() => { disconnectDropbox(); setConnected(false); }}>Disconnect</button>
            : <button className="btn-gold" style={{ padding: "5px 12px", fontSize: 11 }} onClick={startDropboxAuth}>Connect Dropbox</button>}
        </div>
        <div style={{ fontSize: 11, color: T.tableHeadText, marginBottom: 12, lineHeight: 1.5 }}>
          Only one person needs Dropbox connected for everyone to see the numbers — synced orders are shared with the whole team.
          Redirect URI to register in the Dropbox app settings: <code style={{ color: T.text }}>{redirectUri()}</code>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr", gap: 14 }}>
          <div><div style={lbl}>Order confirmation folders (one per line, path inside Dropbox)</div>
            <textarea value={folders} onChange={e => setFolders(e.target.value)} rows={3} style={{ width: "100%", fontSize: 12 }} />
            {connected && <button className="btn" style={{ marginTop: 4 }} onClick={() => setPicker("oc")}>📁 Browse Dropbox to add a folder…</button>}
            </div>
          <div><div style={lbl}>Read orders dated on or after</div>
            <input type="date" value={since} onChange={e => setSince(e.target.value)} style={{ height: 28, fontSize: 12 }} />
            <div style={{ fontSize: 10, color: T.tableHeadText, marginTop: 4 }}>Quick pick (saves right away):</div>
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 3 }}>
              {Array.from({ length: fyOf(today()) - 2023 }, (_, i) => 2024 + i).map(y => {
                const d = `${y - 1}-12-01`;
                return <button key={y} className="btn" style={{ padding: "3px 8px", fontSize: 10, borderColor: since === d ? T.gold : undefined }}
                  onClick={() => { setSince(d); saveSettings({ since: d }); }}>From FY{y}</button>;
              })}
            </div>
            <div style={{ fontSize: 10, color: T.tableHeadText, marginTop: 4 }}>Saved: {fmtDate(settings.since)}</div></div>
          <div><div style={lbl}>USD → CAD rate (for combined totals)</div>
            <input type="number" step="0.0001" value={rate} onChange={e => setRate(e.target.value)} style={{ height: 28, fontSize: 12, width: 100 }} /></div>
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 12, alignItems: "center" }}>
          <button className="btn" onClick={() => saveSettings({ folders: folders.split("\n").map(s => s.trim()).filter(Boolean), since, usdToCad: Number(rate) || 1.37 })}>Save</button>
          <span style={{ fontSize: 11, color: T.tableHeadText }}>{orders.length} orders on file · {seenCount} PDFs read so far</span>
          <div style={{ flex: 1 }} />
          <button className="btn-del" onClick={() => { if (confirm("Re-read every PDF on the next Refresh? Corrections you've made are kept.")) setDoc(doc(db, "config", "salesSyncSeen"), { files: {} }); }}>Re-read all PDFs on next refresh</button>
        </div>
      </Card>

      <AutoSyncCard T={T} settings={settings} connected={connected} />

      {picker && <FolderPicker T={T} title="Pick an Order Confirmations folder"
        onClose={() => setPicker(null)}
        onPick={path => {
          // picked folders are saved straight away so the next Refresh uses them
          const list = [...folders.split("\n").map(x => x.trim()).filter(Boolean), path].filter((x, i, a) => a.indexOf(x) === i);
          setFolders(list.join("\n")); saveSettings({ folders: list });
          setPicker(null);
        }} />}

      <Card T={T} title="Customer logos (logo.dev)">
        <div style={{ fontSize: 11, color: T.tableHeadText, marginBottom: 8, lineHeight: 1.5 }}>
          Logos load from <a href="https://logo.dev" target="_blank" rel="noreferrer" style={{ color: T.gold }}>logo.dev</a> using each account's <b>Website</b> (set it under Customer accounts below or with Edit account on the customer's page).
          Paste your logo.dev <b>publishable key</b> (starts with pk_). A logo uploaded on a customer's page always takes priority.
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <input value={logoKey} onChange={e => setLogoKey(e.target.value.trim())} placeholder="pk_…" style={{ height: 28, fontSize: 12, width: 280 }} />
          <button className="btn" onClick={() => { if (logoKey && !/^pk_/.test(logoKey)) return alert("That doesn't look like a publishable key — it should start with pk_. (Never paste the secret sk_ key here.)"); saveSettings({ logoDevKey: logoKey }); setSiteMsg("Key saved."); }}>Save key</button>
          <span style={{ fontSize: 11, color: T.subtext }}>{settings.accounts.filter(a => a.website).length} of {settings.accounts.length} accounts have a website{siteMsg ? ` · ${siteMsg}` : ""}</span>
        </div>
      </Card>

      <SkuCleanup T={T} orders={orders} products={products} settings={settings} saveSettings={saveSettings} />

      <ZeroOrdersCard T={T} db={db} orders={orders} opts={opts} openAccount={openAccount} settings={settings} saveSettings={saveSettings} products={products} />
      <Card T={T} title={`Missing order numbers (${gaps.length})`} right={
        Object.keys(issues).length > 0 && <button className="btn" onClick={() => setDoc(doc(db, "config", "salesSyncSeen"), { files: Object.fromEntries(Object.keys(issues).map(id => [id, deleteField()])) }, { merge: true }).then(() => alert("Those PDFs will be tried again on the next Refresh."))}>Retry problem PDFs on next refresh</button>}>
        <div style={{ fontSize: 11, color: T.tableHeadText, marginBottom: 8 }}>
          BRO and CAL numbers between the first and latest order on file that the hub doesn't have. If a number was cancelled or never used, mark it "Not used" and it won't be flagged again.
        </div>
        {!gaps.length ? <div style={{ fontSize: 12, color: "#5a9e5a" }}>✓ No gaps — every BRO and CAL number up to the latest one is here.</div> : (
          <table className="data-table">
            <thead><tr><th>Order #</th><th>Between</th><th>Why it's missing</th><th></th></tr></thead>
            <tbody>{gaps.slice(0, 300).map(g => (
              <tr key={g.no}>
                <td style={{ fontWeight: 600 }}>{g.no}</td>
                <td style={{ color: T.subtext, whiteSpace: "nowrap" }}>{g.between}</td>
                <td style={{ color: g.file ? "#c86a5a" : T.subtext }}>{g.reason}{g.file && <div style={{ fontSize: 10, color: T.tableHeadText, wordBreak: "break-all" }}>{g.file}</div>}</td>
                <td><button className="btn" onClick={() => saveSettings({ voidNumbers: { [g.no]: true } })}>Not used</button></td>
              </tr>))}</tbody>
          </table>
        )}
      </Card>

      {unmatched.length > 0 && (
        <Card T={T} title={`Customers not on any account list (${unmatched.length})`}>
          <div style={{ fontSize: 11, color: T.tableHeadText, marginBottom: 8 }}>These are treated as unassigned End Users. Click one to assign it to an account or change its type.</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {unmatched.map(u => <button key={u.key} className="btn" onClick={() => openAccount(u.key)}>{u.name} <span style={{ color: T.tableHeadText }}>· {u.n} · {u.type}</span></button>)}
          </div>
        </Card>
      )}

      <Card T={T} title="Customer accounts" right={<div style={{ display: "flex", gap: 6 }}>
        <button className="btn" onClick={() => { setDirty(true); setAccts([{ name: "", rep: "Unassigned", type: "Distributor", terms: [] }, ...accts]); }}>+ Add account</button>
        <button className="btn-gold" style={{ padding: "5px 14px", fontSize: 11, opacity: dirty ? 1 : .5 }} disabled={!dirty} onClick={saveAccts}>Save accounts</button>
      </div>}>
        <datalist id="acct-parents">{[...new Set([...Object.values(DEFAULT_PARENTS), ...accts.map(a => a.parent).filter(Boolean)])].map(p => <option key={p} value={p} />)}</datalist>
        <div style={{ fontSize: 11, color: T.tableHeadText, marginBottom: 8 }}><b>Parent company</b>: accounts owned by the same company (e.g. Terrafix and Hanes Geo → Hanes) are added together in the Fiscal year-end report. "Also matches" are other spellings that appear on OCs (comma separated). The longest match wins, so "Core and Main Earth Savers" goes to Earth Savers, not Core and Main.</div>
        <table className="data-table">
          <thead><tr><th>Account</th><th>Held by</th><th>Type</th><th title="Accounts owned by the same company roll up under it in the Fiscal year-end report">Parent company</th><th>Website (for logo)</th><th>Also matches</th><th></th></tr></thead>
          <tbody>{accts.map((a, i) => (
            <tr key={i}>
              <td><input value={a.name} onChange={e => upd(i, { name: e.target.value })} style={{ width: "100%", height: 24, fontSize: 12 }} /></td>
              <td><select value={a.rep} onChange={e => upd(i, { rep: e.target.value })} style={{ height: 24, fontSize: 11 }}>{REPS.map(r => <option key={r}>{r}</option>)}</select></td>
              <td><select value={a.type} onChange={e => upd(i, { type: e.target.value })} style={{ height: 24, fontSize: 11 }}><option>Distributor</option><option>End User</option></select></td>
              <td><input list="acct-parents" value={a.parent !== undefined ? a.parent : DEFAULT_PARENTS[a.name] || ""} placeholder="—" title="Same company as other accounts? Type the parent's name (e.g. Hanes)" onChange={e => upd(i, { parent: e.target.value })} style={{ width: 130, height: 24, fontSize: 11 }} /></td>
              <td><input value={a.website || ""} placeholder="e.g. whitecap.com" onChange={e => upd(i, { website: e.target.value })} style={{ width: 150, height: 24, fontSize: 11 }} /></td>
              <td><input value={(a.terms || []).join(", ")} onChange={e => upd(i, { terms: e.target.value.split(",").map(s => s.trim()).filter(Boolean) })} style={{ width: "100%", height: 24, fontSize: 11 }} /></td>
              <td><button className="btn-del" onClick={() => { setDirty(true); setAccts(accts.filter((_, j) => j !== i)); }}>×</button></td>
            </tr>))}</tbody>
        </table>
      </Card>

    </div>
  );
}

// BRO/CAL numbers missing between the first and latest order on file, with the likeliest reason
function findGaps(rawOrders, issues, settings, listing) {
  const voided = settings.voidNumbers || {};
  const since = settings.since || "";
  const issueList = Object.values(issues || {});
  const out = [];
  for (const prefix of ["BRO", "CAL"]) {
    // Only orders in the synced date range; a stray early number would otherwise flag hundreds of older orders
    const have = new Map(rawOrders.filter(o => o.orderNo?.startsWith(prefix) && (!o.date || o.date >= since)).map(o => [+o.orderNo.slice(3), o]));
    if (have.size < 2) continue;
    const nums = [...have.keys()].sort((a, b) => a - b);
    for (let i = 1; i < nums.length; i++) {
      if (nums[i] - nums[i - 1] > 200) continue; // a jump this big is a numbering change, not missing orders
      for (let n = nums[i - 1] + 1; n < nums[i]; n++) {
        const no = prefix + n;
        if (voided[no]) continue;
        const named = listing ? listing[no] : undefined;
        if (named && named !== "?" && named < since) continue; // its PDF is dated before the start date — not missing
        const iss = issueList.find(x => x.name && x.name.toUpperCase().replace(/[\s_-]/g, "").includes(no));
        const a = have.get(nums[i - 1]), b = have.get(nums[i]);
        out.push({
          no, between: `${a.orderNo} (${fmtShort(a.date || "")}) – ${b.orderNo} (${fmtShort(b.date || "")})`,
          reason: iss ? iss.reason
            : named ? `PDF found${named !== "?" ? ` (dated ${fmtDate(named)})` : ""} but not synced yet — click ↻ Refresh. If it's still here after a Refresh, click Retry problem PDFs.`
            : listing ? "No PDF with this number in the Dropbox folders (not saved yet, misnamed, or in another folder)"
            : "Not found — click Refresh so the hub can check the folders",
          file: iss?.path || "",
        });
      }
    }
  }
  return out;
}

// SKUs on orders that don't match the Products list, with the closest suggestions
function SkuCleanup({ T, orders, products, settings, saveSettings }) {
  const [pick, setPick] = useState({}); // key → chosen SKU / "__keep" / "__other"
  const [typed, setTyped] = useState({});
  const [showDone, setShowDone] = useState(false);
  const squash = s => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const catalog = useMemo(() => buildCatalog(products, orders.flatMap(o => o.lines || [])), [products, orders]);
  const rows = useMemo(() => {
    const m = new Map();
    for (const o of orders) for (const l of o.lines || []) {
      if (l.skuStatus !== "unmatched") continue;
      const generic = isGenericSku(l.sku);
      const key = generic ? `desc:${String(l.desc || "").toLowerCase().replace(/\s+/g, " ").trim()}` : `sku:${squash(l.sku)}`;
      const r = m.get(key) || { key, sku: l.sku, generic, desc: l.desc, spellings: new Set(), orders: new Set(), qty: 0, sales: 0 };
      if (l.origSku) r.spellings.add(l.origSku); if (!generic) r.spellings.add(l.sku);
      r.orders.add(o.orderNo); r.qty += l.qty || 0; r.sales += l.amount || 0;
      m.set(key, r);
    }
    return [...m.values()].map(r => ({ ...r, sugg: suggestSkus({ sku: r.generic ? "" : r.sku, desc: r.desc }, catalog, 5) })).sort((a, b) => b.sales - a.sales);
  }, [orders, catalog]);
  const done = Object.entries(settings.skuMap || {});
  const apply = r => {
    const v = pick[r.key] ?? r.sugg[0]?.sku ?? "__keep";
    const value = v === "__other" ? (typed[r.key] || "").trim().toUpperCase() : v;
    if (!value) return alert("Type the SKU to use.");
    saveSettings({ skuMap: { ...(settings.skuMap || {}), [r.key]: value } });
  };
  const label = k => k.startsWith("desc:") ? `"${k.slice(5)}" (no SKU)` : k.slice(4);
  return (
    <Card T={T} title={`Product SKU clean-up (${rows.length} to review)`} right={done.length > 0 && <button className="btn" onClick={() => setShowDone(!showDone)}>{showDone ? "Hide" : "Show"} saved matches ({done.length})</button>}>
      <div style={{ fontSize: 11, color: T.tableHeadText, marginBottom: 8, lineHeight: 1.5 }}>
        SKUs on orders are matched to the <b>Products list</b>. Differences like a "BMP-" prefix, dashes, spaces or capitals are matched automatically.
        These ones didn't match — pick the right SKU (suggestions are closest first) or keep it as its own SKU. Your choice applies to every past and future order.
      </div>
      {!rows.length ? <div style={{ fontSize: 12, color: "#5a9e5a" }}>✓ Every SKU on your orders matches the Products list or has been reviewed.</div> : (
        <div style={{ maxHeight: 520, overflowY: "auto" }}>
          <table className="data-table">
            <thead><tr><th>SKU on orders</th><th>Description</th><th style={{ textAlign: "right" }}>Orders</th><th style={{ textAlign: "right" }}>Sales</th><th>Use this SKU</th><th></th></tr></thead>
            <tbody>{rows.map(r => {
              const v = pick[r.key] ?? r.sugg[0]?.sku ?? "__keep";
              return (
                <tr key={r.key}>
                  <td style={{ fontWeight: 600 }}>{r.generic ? <span style={{ color: T.tableHeadText }}>{r.sku || "(blank)"}</span> : r.sku}
                    {r.spellings.size > 1 && <div style={{ fontSize: 10, color: T.tableHeadText, fontWeight: 400 }}>also: {[...r.spellings].filter(x => x !== r.sku).join(", ")}</div>}</td>
                  <td style={{ color: T.subtext, maxWidth: 280 }}>{r.desc}</td>
                  <td style={{ textAlign: "right" }}>{r.orders.size}</td>
                  <td style={{ textAlign: "right" }}>{fmtMoney(r.sales)}</td>
                  <td>
                    <select value={v} onChange={e => setPick({ ...pick, [r.key]: e.target.value })} style={{ height: 26, fontSize: 11, maxWidth: 340 }}>
                      {r.sugg.map(s => <option key={s.sku} value={s.sku}>{s.sku} — {String(s.desc).slice(0, 40)}{s.source !== "Products list" ? " (used on orders)" : ""}</option>)}
                      <option value="__keep">Keep "{r.generic ? r.desc?.slice(0, 30) : r.sku}" as its own SKU</option>
                      <option value="__tax">Not a product — it's tax (ignore it)</option>
                      <option value="__freight">Not a product — it's freight</option>
                      <option value="__fee">Not a product — it's a fee</option>
                      <option value="__other">Type a different SKU…</option>
                    </select>
                    {v === "__other" && <input list="sku-catalog" value={typed[r.key] || ""} onChange={e => setTyped({ ...typed, [r.key]: e.target.value })} placeholder="SKU" style={{ height: 26, fontSize: 11, width: 130, marginLeft: 4 }} />}
                  </td>
                  <td><button className="btn" onClick={() => apply(r)}>Apply</button></td>
                </tr>);
            })}</tbody>
          </table>
          <datalist id="sku-catalog">{catalog.all.map(p => <option key={p.sku} value={p.sku}>{p.desc}</option>)}</datalist>
        </div>
      )}
      {showDone && (
        <table className="data-table" style={{ marginTop: 10 }}>
          <thead><tr><th>On orders</th><th>Reported as</th><th></th></tr></thead>
          <tbody>{done.sort().map(([k, v]) => (
            <tr key={k}><td>{label(k)}</td><td style={{ fontWeight: 600 }}>{{ __keep: "kept as its own SKU", __tax: "tax (ignored)", __freight: "freight", __fee: "fee" }[v] ? <span style={{ color: T.tableHeadText }}>{{ __keep: "kept as its own SKU", __tax: "tax (ignored)", __freight: "freight", __fee: "fee" }[v]}</span> : v}</td>
              <td><button className="btn-del" onClick={() => saveSettings({ skuMap: { [k]: deleteField() } })}>Undo</button></td></tr>))}</tbody>
        </table>
      )}
    </Card>
  );
}

// Browse the folders the hub can see in Dropbox and pick one
function FolderPicker({ T, title, onPick, onClose }) {
  const [path, setPath] = useState("");
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [who, setWho] = useState(null);
  useEffect(() => { accountInfo().then(setWho); }, []);
  useEffect(() => {
    let live = true;
    setData(null); setErr("");
    browseFolder(path).then(d => live && setData(d)).catch(e => live && setErr(String(e.message).slice(0, 200)));
    return () => { live = false; };
  }, [path]);
  const parts = path.split("/").filter(Boolean);
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 620 }} onClick={e => e.stopPropagation()}>
        <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>{title}</div>
        {who && <div style={{ fontSize: 11, color: T.tableHeadText, marginBottom: 10 }}>Signed in to Dropbox as {who.name?.display_name} ({who.email}){who.team ? ` · team: ${who.team.name}` : ""}</div>}
        <div style={{ fontSize: 12, marginBottom: 8, display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center" }}>
          <a style={{ cursor: "pointer", color: T.gold }} onClick={() => setPath("")}>Dropbox</a>
          {parts.map((p, i) => <span key={i}> / <a style={{ cursor: "pointer", color: T.gold }} onClick={() => setPath("/" + parts.slice(0, i + 1).join("/"))}>{p}</a></span>)}
        </div>
        <div style={{ border: `1px solid ${T.border}`, borderRadius: 2, height: 320, overflowY: "auto", background: T.panelBg }}>
          {err ? <div style={{ padding: 12, fontSize: 12, color: "#c86a5a" }}>{err}</div>
            : !data ? <Loader T={T} />
            : !data.folders.length ? <div style={{ padding: 12, fontSize: 12, color: T.tableHeadText, lineHeight: 1.5 }}>
                No folders here{data.files ? ` (${data.files} files)` : ""}.
                {!path && <><br /><br />If you expected to see your Dropbox folders, the Dropbox app is probably set to <b>App folder</b> access. In dropbox.com/developers/apps, create the app again with <b>Full Dropbox</b> access, tick files.metadata.read and files.content.read, add the same redirect URIs, and send me the new App key.</>}
              </div>
            : data.folders.map(f => (
              <div key={f.path} onClick={() => setPath(f.path)} style={{ padding: "7px 12px", fontSize: 12, cursor: "pointer", borderBottom: `1px solid ${T.border}` }}
                onMouseOver={e => e.currentTarget.style.background = T.rowHover} onMouseOut={e => e.currentTarget.style.background = "transparent"}>📁 {f.name}</div>
            ))}
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 12, alignItems: "center" }}>
          <span style={{ fontSize: 11, color: T.tableHeadText, flex: 1 }}>{data && path ? `${data.folders.length} folders · ${data.files} files in this folder` : ""}</span>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn-gold" style={{ padding: "6px 14px", fontSize: 11, opacity: path ? 1 : .5 }} disabled={!path} onClick={() => onPick(path)}>Use this folder</button>
        </div>
      </div>
    </div>
  );
}

// ── Small shared pieces ──────────────────────────────────────────────────────
function Card({ T, title, right, children, pad = 14, style }) {
  return (
    <div style={{ background: T.cardBg, border: `1px solid ${T.border}`, borderRadius: 3, ...style }}>
      {(title || right) && (
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", borderBottom: `1px solid ${T.border}`, flexWrap: "wrap" }}>
          <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: ".08em", color: T.tableHeadText, fontWeight: 600 }}>{title}</div>
          <div style={{ flex: 1 }} />{right}
        </div>
      )}
      <div style={{ padding: pad }}>{children}</div>
    </div>
  );
}
function Legend({ T, items }) {
  return <div style={{ display: "flex", gap: 12, fontSize: 11, color: T.subtext }}>{items.map(([c, l]) => <span key={l} style={{ display: "flex", alignItems: "center", gap: 5 }}><span style={{ width: 10, height: 10, background: c, borderRadius: 2 }} />{l}</span>)}</div>;
}
function Empty({ T, children }) {
  return <div style={{ textAlign: "center", padding: "60px 20px", color: T.tableHeadText, fontSize: 12 }}>{children}</div>;
}
function timeAgo(iso) {
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  if (m < 1) return "just now"; if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}
