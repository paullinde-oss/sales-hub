# BMP Supplies — Sales Hub

Internal sales tool for BMP Supplies Inc. (Brooks & Calgary, Alberta): Quote Maker, Pipeline,
Products/price list, Stock, Load Calculator, Lead Tracking, DIMS, Shipping, and the
**Sales Summary** (order confirmations → sales reporting). Owner: **Paul** (admin).

Live: https://saleshub.bmpsupplies.com (also https://paullinde-oss.github.io/sales-hub/)

## Working with Paul
- Paul is not a developer. Explain in plain business language, keep answers short, avoid jargon.
- **Push straight to `main`** (Paul's standing instruction). Pushing to `main` auto-deploys via
  GitHub Actions → GitHub Pages in ~2 min. Check with `gh run list --repo paullinde-oss/sales-hub`.
- Always `npm run build` before pushing, and test changes before deploying (see Testing).
- Don't commit `node_modules/`, `dist/`, `package-lock.json` (in `.gitignore`).

## Stack & layout
- React 18 + Vite 5, Firebase Firestore (project `bmp-sales-hub`, **free Spark plan**), pdfjs-dist 3.11.174.
- `src/SalesHub.jsx` — the original app (one very large file: all the older tabs, login, layout).
- Left-hand areas (Paul's grouping): Quotes · Sales Summary · Pipeline & Leads (Dashboard /
  Pipeline / Leads / Prospecting) · Products & Price List · Costs & Margins · Shipping (Load Calculator / Turbidity
  Curtain Shipping / Package Dimensions) · Users & Access. Every area uses `TabPage` (in
  `SalesHub.jsx`) for the same top bar as Sales Summary — keep new areas consistent with it.
- `src/pricelist/` — **Price Lists** (Products & Price List → Price Lists; only users with "Edit price
  lists": Paul, Mark, Jeff by default). Firestore `priceLists/{id}`: status current | draft | archived.
  Drafts store only decisions (category/SKU %, exact prices, on-list ticks, notes, customer price
  lists) and are worked out on the live `config/productsCAD`; every price is rounded to the whole
  dollar (per-draft `roundWhole` switch); USD = CAD × `usdMultiplier` (0.95). A draft with a future
  effective date is **scheduled** (`scheduled: true`); the hourly GitHub job (`activateDue` in
  `store.js`, called from `scripts/autosync.mjs` before the Dropbox sync) makes it current on the
  effective date (Alberta time). Past/today date → "Make active now". "Make active" writes the worked-out list to
  `config/productsCAD`, freezes the old current into history, and publishes customer price lists to
  `config/customerPrices` (quotes for a matching company — e.g. White Cap — use those prices). Edits
  go through `updateVersion` (who/when + change log; use `path()` for nested fields — names contain
  dots/spaces). PDF: `pdf.js` (notes on page 1, file "BMP Supplies - 2027 Price List - Customer").
  **The GitHub repo is public — never commit price sheets, customer prices or costs.**
- **Costs & margins** (`src/pricelist/costs.js`, `CostsView.jsx`, `Projection.jsx`): users with "Costs &
  margins" (Paul, Mark, Jeff, Grant). Costs are **AES-encrypted** in `config/productCosts` ({v:2, box}) with a random
  **cost key**; each cost viewer's login entry holds that key locked with their own password, so signing in
  unlocks it (kept in localStorage `bmp_cost_key`, cleared on sign-out). No separate cost password (the old
  v1 list locked with a forgotten cost password was replaced). `costKeyToGive` makes the key the first time. "Refresh costs from
  calculators" reads the ECB + Turbidity Curtain calculators (xlsx, SheetJS) from Dropbox
  `/Documents/Cost Calculators` or an upload: Canada "Total Cost"; 16'/jumbo blankets estimated from the
  8' roll (×2/×5/×10, marked estimate). Margin = (price − cost) ÷ price at the lowest price; optional
  target per category (`__targets`). Draft "Margins & projection": last 12 months / FY of real product
  lines re-priced by each SKU's average % change, with gross profit where costs exist.
  Sales Summary → Reports → **Margins** (`src/sales/marginReports.jsx`, cost viewers only): profit by
  product / customer / category / month on product lines (CAD), with "sales with a cost" coverage.
- **Website product preview** (`src/products/webPages.js`, `ProductPreview.jsx`): clicking a SKU (Products list,
  quote lines — ⓘ while editing — and order lines) shows photo, name and short description from the product's
  page on bmpsupplies.com (Wix) with "View more". SKUs find their page by **product family** (`FAMILIES`
  regexes on the SKU without "BMP"/dashes; size digits ignored), not exact SKU; a hand-picked page wins
  (Products & Price List → **Website pages**, or the ✏ Edit row). Firestore `config/productPages`: `pages`
  + `fetch` written only by the **monthly job** (3rd of each month; `.github/workflows/productpages.yml` → `npm run productpages`
  → `scripts/productPages.mjs`, reads the Wix store sitemap + each page's JSON-LD/Open Graph, 3 s apart with waits + retries when Wix answers 429; a page it can't read keeps its last copy; keeps the old
  copy on failure); `links` {SKUKEY: slug | "" = no page} written by the picker. One listener = 1 read per open.
  New product family on the Products list → add a rule to `FAMILIES`.
- **Costs & Margins** (own left-hand area, Nov 2026 — Grant's approach; everyone with "Costs & margins" = all but John; logging in
  unlocks it, no extra password; `src/margins/`). Tabs: **Product costs** (product lines on the left; one row per SKU: Materials
  [number, or ▸ itemised list using **shared prices** like Jute] + Labour [number / shared price / the line's "Labour for all SKUs"]
  + **Overhead by the line's method** + Extra $ (shipping in) = **Fully loaded cost**; Price from the price list at the chosen level
  (typed only if not listed); Net margin vs the line's **target tier**; 🇺🇸 USA view = USD list × USD rate + commission % + tariff %
  + FOB $), **Overview** (every SKU, problems first, "not costed yet" list), **Overhead & targets** (company rate = Σ G&A ÷ Σ revenue of
  the years typed in, or "rate used"; Brooks G&A × blanket share (75%) ÷ target rolls = $/roll, rest ÷ target wattles = $/wattle, with
  tipping points; tier targets Exclusive 50 / Manufactured 30 / Commodity 20; USD rate; shared prices; blanket labour helper),
  **Volume & break-even** (`VolumeView.jsx`: blanket/wattle units sold in a FY or calendar year from the orders vs the tipping point, with an on-pace marker; profit per truckload per SKU, Canada/USA, with overhead and once it's covered — truck qty from the price list or typed `perTruck`), **Change log**. Overhead methods: company % of M+L · blanket $/roll · wattle $/wattle · fixed $ · none (`model.js`, tested in
  `tests/costs.test.mjs`). Grant reviews the rates yearly; Paul, Mark, Jeff can change them. Book = `config/marginBook` {v:2, box}
  (encrypted with the cost key, `useMarginBook`); one Save button for all tabs; unsaved changes kept in module `DRAFT`. Save (and
  opening the area when they differ, only if the book has lines) rewrites **`config/productCosts`** = Canada fully loaded cost +
  `target` per SKU (`costList`), so Reports → Margins, Price list margin check, product pages and price-list drafts all use it.
  "Import from Excel" (`importExcel.js`): Grant's **BMP Combined Cost Calculator** (SUMMARY tab → lines/SKUs/materials/labour/prices;
  each line's tab → method + rate, shipping column) and the **erosion blanket working file** (itemised materials per SKU → shared
  prices when 2+ SKUs use the same name+price; USA commission/FOB). The old per-column Cost Calculator (`src/costcalc`, `config/costCalcs`)
  was removed. **No cost numbers in the code** — test with made-up numbers.
- **Product page** (`src/products/ProductPage.jsx`; "Open product page →" in the SKU pop-up): information only —
  website photo/name/description, current CAD/USD prices, DIMS rows, stock, sales (this FY vs last, top customers,
  last order; own accounts for John), quotes; cost + margins and a 🧮 Costs & Margins jump for cost viewers.
- `src/pipeline/PipelineDashboard.jsx` — Pipeline & Leads dashboard (lead tiles hidden without "leads").
- **Prospecting** (Pipeline & Leads → Prospecting section since Dec 2026, with a Prospects / Grok bot switch; old `prospecting` tab id → pipeline; `src/prospecting/`; Users & Access → "Prospecting" tick, default Paul, Mark, Grant, Jeff —
  **never John**; `canProspect` in users.js). Firestore `prospects/{id}` + `prospectActivities/{id}` (cachedCollection — write with
  `putDoc`/`dropDoc`). Rules all in `rules.js` (tested: `npm test` → `tests/prospecting.test.mjs`, node:test via esbuild): statuses
  new→enriched→drafted→approved→sent→replied→meeting→no→on_hold; **every status change writes an activity**; touches max 4, next
  touch +3/+7/+14 days; dedupe email → LinkedIn → name+company (warn, "Add anyway"); **block** companies that are customers
  (Sales Summary accounts via `matchAccount`, or a name we have orders from — exact or as the start of the prospect's name) or open
  leads (not won/lost/cold), with a link to that customer/lead; do-not-contact can't be approved/sent; Convert to Lead (people only,
  status replied/meeting) → lead source "Outreach/Prospecting", `prospectId` on the lead, `converted_lead_id` on the prospect =
  read-only. 5 `example: true` prospects seeded once (`config/prospectingBot.examplesSeeded`), "Delete examples" button.
  **Grok bot = no server (Paul chose "B")**: it POSTs `{json:"<request>"}` to `prospectInbox` via the Firestore REST API and reads
  `config/prospectingBot` (`listJson` prospects, `avoidJson` customers/open leads, `recentJson` results) — 1 read. `useProspecting`
  (store.js, mounted in SalesHub for prospecting users) runs `processInbox` when everything has loaded, then deletes the requests.
  Bot = `{api:true}` actor: up to Approved unless `botCanSend`; never converts; switch `botOn` off = refused. Bot instructions in
  `botGuide.js` (shown on Prospecting → Grok bot) and `docs/prospecting-bot.md`.
- `src/admin/` — Users & Access: per-user area access (+ "leads" sub-permission; old ids loadcalc/dims
  map to shipping via `userTabs`), sales-data scope, and **each person's password** (Set password / Reset).
- **Sign-in** (`src/sales/auth.js`): first name + **own password** (Paul, Nov 2026 — hard switch). `config/logins`
  {users: {name: {salt, hash (PBKDF2), wrapSalt/wrap = cost key for cost viewers, setBy, setAt}}}. Passwords
  are never stored readable (the DB is open). 🔑 in the top bar = change my password. The old shared master
  password (`config/auth`) stops when Paul clicks "Switch everyone to personal passwords" (`masterOff: true`).
  Remembered sign-in `bmp_auth` = "u:"+hash; a reset signs that person out. Ticking Costs & margins for
  someone who already has a password → set their password again (the key can only be wrapped with it).
- `src/sales/` — Sales Summary:
  - `SalesSummary.jsx` — the tab UI (Dashboard, Orders, Accounts, Reports, Quote Matches, Settings)
  - `sync.js` — Dropbox → Firestore sync; `dropbox.js` — Dropbox OAuth (PKCE, browser only) + API
  - `ocParser.js` — reads the PDFs; `cleanOrder()` sorts lines into product/freight/fee/tax/credit
  - `orderStore.js` — order storage (see "Firestore & read limits")
  - `salesUtils.js` — dates/fiscal year, money, filters, grouping, quote matching, `enrichOrders()`
  - `accounts.js` — customer accounts & name matching; `cities.js` — ship-to city clean-up
  - `skus.js` — SKU standardising against the Products list
  - `pipelineReports.jsx` — quote/lead/forecast reports; `yearEndReport.js` — fiscal-year comparison on the customer page
  - `logos.js` — customer logos (logo.dev + manual uploads); `auth.js` — master password

## Business rules Paul has confirmed
- **Fiscal year runs Dec 1 – Nov 30.** FY2026 = Dec 1, 2025 – Nov 30, 2026.
- Dashboard defaults to the current **Mon–Fri week**.
- **Sales = before tax.** Keep CAD and USD separate; combined totals convert USD→CAD
  (rate in Sales Summary → Settings). US ship-to addresses are USD.
- Order numbers: **BRO…** (Brooks) and **CAL…** (Calgary). Numbers are sequential — a gap below the
  latest number means a missed order (Settings → Missing order numbers; cancelled ones → "Not used").
- **John is the only sales rep.** Other names on accounts (Mark, Paul, Grant, Jeff) are just who's
  responsible — shown as "Held by", never "Rep". Reports: "John's sales", not "sales by rep".
- Accounts with a holder are **Distributors**; customers not on the list default to **End User**
  (editable). Account list started from Paul's list in `accounts.js` (DEFAULT_ACCOUNTS) and is now
  edited in the app (stored in Firestore).
- Users & access (Admin tab): Paul admin; Mark, Grant, Jeff full access; **John sees only his own
  accounts** in Sales Summary and no Lead Tracking. Sign-in = first name + their own password
  (set by Paul in Users & Access). This is app-level access only, not real security (Firestore is open).
- Order line clean-up (in `cleanOrder`): **GST/PST/HST (and "GTS") are tax — never sales**, removed
  from totals if a PDF added them in. FRT / "Shipping to…" / 4420-0005 etc. are all **"Freight"**.
  Processing fees, expedited service, import duty recovery are **fees** (count in sales, grouped).
  **Labels / Label Fees** are charged items → one product "LABELS". **"Credit Applied" is negative.**
  BRO10480's blank line = tax; BRO10881's blank $350 line = freight.
- **Order corrections** (order row → detail → "✎ Edit products & freight"; Orders tab, account pages, Settings):
  `override.lines` [{sku, desc, qty, price}] + `override.freight` replace what the PDF gave (`applyCorrections` in
  salesUtils.js, applied in `enrichOrders` before `cleanOrder`, so every report uses them; a sync never overwrites
  `override`). Total = products + freight + other charges (typed `override.total` cleared). "Go back to the PDF's
  numbers" removes them. Settings → **"Orders at $0 — check these"** lists `needsLook` orders ($0 / no price, not
  `override.zeroOk`); count badge on the Settings tab; "It's right at $0" sets `zeroOk`.
- **Quantity sanity check** (`fixQty` in salesUtils.js, in `enrichOrders`): if qty × price is ≥10× off the line amount and amount ÷ price is a whole number, that number is the qty (old OCs with Yd² columns — BRO10471 read 30000 for 300 rolls).
- **Order tidy-ups** (`tidyOrder` in salesUtils.js, in `enrichOrders` after `cleanOrder`; Nov 2026 health check):
  a `TBC2550…` line whose description says 2.5' → `TBC2.550…` (older Calgary OCs used the 25' SKU); charges named
  GST/PST/HST/Subtotal dropped; discount/credit charges made negative; a total that equals lines × 1.05/1.11–1.15
  is the pre-tax sum. SKU loose matching (`skus.js` `loosen`) keeps dots.
- **"CUSTOM" SKU can be anything** — match those lines by description, never treat as one product.
- SKUs are standardised to the **Products list** (Settings → Product SKU clean-up for the rest).
  Renaming a SKU on the Products tab also maps past orders' old SKU to the new one.
- Ship-to cities roll up to one "City, PR" (e.g. every Calgary variant → "Calgary, AB").
- **Quote options** (`src/quoteOptions.jsx`): a quote can offer up to 5 options (`quote.options`,
  `li.option` 1–5, 0 = common to all, added to each option's total). No grand total. Dollar value
  everywhere = `quoteValue()`: won → chosen option (`wonOption`, asked via `pickWonOption`), otherwise
  the **average** of the options. Win/loss counts are per quote. Quote Matches matches any option;
  "Mark quote won" pre-picks the closest option and collapses the quote to the actual order.
- **Leads follow their quote** (Dec 2026, `leadQuoteLinks` in SalesHub.jsx, runs once quotes + leads have loaded from Firebase):
  a lead's status = its quote's Won / Lost / Cold whichever screen changed the quote; a lead whose quote (`quoteNumber`) was
  deleted moves to another quote for the same company (won first, else newest; `normName` match); with none it's listed in a
  Leads banner "linked to a deleted quote" with a Delete button (never deleted automatically).
- **Quotes never go Cold automatically** (Paul): an ignored quote stays in Pipeline "Overdue / Expires Soon"
  (expired or ≤7 days left; good for `validFor` days, default 30, restarted by a follow-up) until someone
  marks it Won, Lost or Cold. The old 60-day auto-cold rule was removed.
- **Stock Check on quotes** (`StockCheck` in SalesHub.jsx, under Coverage Totals; replaced the old "Check Stock"
  button/drawer): reads the 3 published Google stock sheets (`STOCK_SHEETS`: Calgary Stock, Turbidity Curtains,
  ECB/Wattles — blankets compared in Rolls) automatically (5-min cache), shows only sheets carrying a quoted SKU,
  in stock vs need (with options: most any one option needs + common), plus "Not on the stock sheets".
- **Stock column on Products & Price List** (replaced the Stock Levels tab, Nov 2026): `stockBySku` / `StockBadges`
  in SalesHub.jsx read the 3 stock sheets (Calgary Stock = **Calgary**; Turbidity Curtains + ECB/Wattles = **Brooks**;
  blankets/wattles show pallets + trucks). Green = in stock, neutral = 0 / not stocked, red = negative only; two
  badges if a SKU is on two sheets. "Stocked, not on price list (N)" button lists sheet items not on the Products list.
  Price columns grouped with dividers/shading (Price/Unit+Pallet $ · Prepaid+Pre.Pallet · Trk Qty+FTL $).
- **Product pop-up** (click a SKU; `src/products/ProductPreview.jsx`) also shows the current CAD price list prices
  (from `productsCAD`, whatever list was clicked), DIMS rows for the SKU and stock from the 3 stock sheets
  (`productExtras` in SalesHub.jsx, passed as `extras`; DIMS cached 10 min, stock 5 min).
- **Income Statement** (Reports → Financials; `src/sales/IncomeStatement.jsx`, cost viewers only, behind
  `CostGate`): shows ONLY the Google Sheet tab "Income Statement" (Sage 50 figures) — A1 title, A2 source,
  A4:G5 summary boxes, table in AA:AJ (Account, 6 value cols, RowType, ShowInSummary, Section); "Show detail
  for" = None / All / a section. The published-CSV link is stored **inside the encrypted cost store**
  (`costs.__incomeSheet`) — never commit it; figures are read fresh, never saved in Firestore.
- **Production reports** (Reports → Production; `src/sales/productionReports.jsx`): quantities only (each product's
  unit), Brooks + Calgary, BOLs included, CUSTOM/LABELS left out; product picker = any mix of categories + SKUs.
  Units sold by month (FY Dec→Nov or chosen months; "Compare to previous year" toggle, off by default) · Next-year
  build plan (per-month average of past FYs' finished months × this FY's YTD growth vs last year, capped −50%…+100%,
  + manual %) · Seasonality (avg share of FY volume per month) · Stock vs demand (stock sheets via `loadStock` prop →
  `stockBySku`, blankets in rolls; avg of last 12 full months; flags short vs same 3 months last year) · Upcoming demand
  from open quotes (qty × 12-month win rate; option lines ÷ number of options) · Pallets & truckloads (qty ÷ pallet qty;
  trucks = ÷ truck qty or 26 pallets).
- Quote Matches: only suggest when the quote total is **within $3,000** of the order; skip quotes
  already marked Won.
- **Every Won quote should have an order attached** (Paul). Quote Matches → "Won quotes without an order"
  (`auditWonQuotes` in salesUtils.js) lists unlinked Won quotes with up to 3 likely orders (customer, SKUs,
  amount closeness, −7…240 days) + type-an-order-# + "Link N clear matches" (85%+, clear winner). Linking
  only adds `quoteLinks` — it doesn't change the quote. "No order needed" (`settings.wonNoOrder[quoteId]` {by, at}, undo-able)
  keeps the quote Won but drops it from the audit; the report shows it as "No order needed". Reports → Won quotes → orders lists all Won quotes
  ("Not linked yet" rows).
- **Fiscal year-end report** (Reports → Sales → "Fiscal year-end report (sales & marketing)"; `src/sales/fyReport.jsx`; hidden for
  "own accounts only" users = not John): pick a FY; vs the same dates of the year before (year in progress = to date); sales = order
  confirmations before tax (freight per the toggle) — **not net income** (said on the report). KPIs, sales by FY (every year with data),
  months vs last FY, **Top 5 companies rolled up by parent company** (`parentOf` / `DEFAULT_PARENTS` in accounts.js — Hanes = Hanes Geo +
  Terrafix; Core and Main = Core and Main + Earth Savers + ACF West; editable per account in Settings → Customer accounts → Parent
  company), categories, customer mix, quotes (by quote date), leads (by last-contact date) + ad spend (calendar year). Print / PDF.
- **Year in Review** (`src/sales/yearInReview.js`, Reports → Year-End customer reports and the customer
  page button): two pages, **calendar year vs previous calendar year** (year in progress = Jan 1 →
  today vs same dates), dollars shown, mainly for distributors. Page 1: KPIs, month chart, spending by
  category; page 2: top 10 products, new this year, "Popular with distributors like you" (SKUs bought
  by ≥2 other distributors who share products with them, on the current product list; never names
  others). No "bought less / stopped" section (Paul). File: `Customer — 2026 BMP Supplies Year in Review`.
- **Fun facts for posts** (Reports → Sales; `funFacts.js` + `FunFactsReport.jsx`; replaced "BMP Supplies Wrapped" Dec 2026 —
  Paul makes the graphics in Canva): pick a fiscal or calendar year → generic, shareable lines with Copy buttons, no dollars,
  mostly comparisons (blanket area → football fields / hockey rinks / Prince's Island Parks, blanket & wattle length, curtain
  height in CN Towers, pallets stacked, truck convoy, places: cities, smallest town by population, furthest, four corners,
  × around the Earth, busiest weekday/month/day, repeat customers %, a quote every N hours, top product). **Effectiveness (estimates)** with the assumption shown (`EST` in funFacts.js): soil saved by blankets (bare slope ~50 t/ha/season × 90%), slope guarded by wattles (~5 m spacing), sediment kept out of storm drains (~50 kg per donut/sack/guard per season), water work zones fenced by curtain (per order, half-circle L²÷2π). Facts that reveal
  quantities are marked "shows a quantity" and left out of "Copy all". Towns: OpenStreetMap (position + population, 1/sec,
  saved in `config/geoCache.places`; older `config/geoCache.map` positions still used).
  **🎨 Wrapped poster** (`wrappedPoster.js`): one 1080×1350 PNG in the "Slack Wrapped" style, BMP colours — Top 5 destinations /
  products (ranked, no counts), tiles (football fields covered, peak month + busiest weekday, furthest delivery, smallest town,
  × around the world, busiest day "(N orders)"), BMP personality "The Spring Rush Champions" (Paul's pick), footer; every text
  editable on the page before download (not saved).
- Must keep working for many years: nothing hard-coded to a year; FY lists grow from the data.

## Dropbox & order confirmations
- Dropbox app **"BMP Sales Hub Connector"** (Full Dropbox), app key in `dropbox.js`. Each browser
  connects itself; refresh token stays in that browser's localStorage. Redirect URIs registered for
  both site URLs.
- Folders (set in the app): `/Brooks Division/Brooks BOL/Brooks Order Confirmations` and
  `/Calgary BOL/Calgary Order Confirmations` — read recursively, so yearly subfolders
  (e.g. "… – 2025") are included automatically. Start date setting (currently FY2025 = Dec 1, 2024).
- PDFs are made by **Leon** (Grant's Claude tool). Layouts seen: Brooks OC ("ORDER CONFRIMATION",
  sic), newer Calgary OC, older OCs (Yd²/M² columns, "Disclaimer:", "Frieght Charges"), Calgary
  bills of lading ("FOR PRINT", no prices — a priced OC always wins), and occasionally a customer PO
  or Square invoice (read from file name + pre-tax Subtotal, flagged).
- File name wins over the PDF for the order number; dates: if PDF and file name differ by >7 days,
  use the one closer to the Dropbox save time. "January 0, 1900" = blank date.
- Sync runs when someone with Dropbox connected opens Sales Summary — computer or phone (if last sync >10 min, `AUTO_SYNC_MINUTES`) or clicks
  ↻ Refresh. It only reads new/changed PDFs. **Never sync unless orders, settings and sync history
  have loaded** (a blind sync can let a BOL overwrite its priced OC).
- **"Hourly" automatic sync** (GitHub runs it only every ~4–8 h in practice — scheduled jobs are best effort): `.github/workflows/autosync.yml` (cron :17 every hour) runs
  `npm run autosync` → `scripts/autosync.mjs` (esbuild-bundled; Node pdfjs legacy build) with the
  `DROPBOX_REFRESH_TOKEN` repo secret (Paul copies it via Settings → Automatic sync). It uses the same
  `runFullSync` (`src/sales/syncRunner.js`) as ↻ Refresh, reads the 48 packs (~50 reads/run), and
  writes `config/salesSettings.autoSync` {at, ok, error} for the status shown in Settings.
  Without the secret it skips harmlessly.
- Bump `PARSER_VERSION` in `syncRunner.js` only when a parsing fix must be re-applied to every
  synced PDF (it forces a full re-read on the next Refresh).

## Firestore & read limits (important)
- Free plan = **50,000 reads/day**, resets midnight Pacific (1 am Alberta). It has been hit twice.
  Paul has been advised to move to the pay-as-you-go **Blaze** plan with a small budget alert.
- Orders are stored twice: `salesOrders/{orderNo}` and grouped in **`orderPacks/p0…p47`**; the app
  reads only the 48 packs (and only the changed ones — see browser copies below). Always write via `writeOrder` / `removeOrder` in `orderStore.js`.
- Other docs: `config/salesSettings` (accounts, aliases, skuMap, logo key, folders, since…),
  `config/salesSyncSeen` (files done / too-old files), `config/salesSyncFiles`, `config/salesSyncIssues`,
  `config/users`, `config/auth` (password hash), `customerLogos/*` (manual uploads).
- **Browser copies (`src/cachedCollection.js`)**: `quotes`, `leads` and `orderPacks` are kept in each
  browser's IndexedDB; on open only docs with `_updated` newer than the last seen are read (a normal
  open ≈ a handful of reads). Full re-read once a week per browser as a safety net. Every write to
  these collections must carry `_updated: serverTimestamp()` — use `putDoc` / `dropDoc` /
  `stamp()` / `deletedMarker()`; deletes are `_deleted: true` markers, never `deleteDoc`.
  Sales Summary shows the browser copy at once but only allows syncing once Firebase has answered.
- Avoid reading the live database from scripts unless needed; one full read of orders ≈ 48 reads
  (packs) — never page through `salesOrders` (≈1,500+ reads).

## Loading animation
Leon's BMP "stripes" loader (five logo-proportion bars filling in turn): `src/Loader.jsx` (`Loader` card, `Loader inline`
for status lines, `Stripes`), dark/light colours from the hub theme; the same markup is in `index.html` inside `#root`
so it shows before the app starts. Use `<Loader T={T} label="…"/>` for anything that loads — no other spinners/GIFs.

## Logos
logo.dev CDN: each account's **Website** + publishable key (`pk_…`, saved in Settings). An uploaded
logo on a customer page wins. Dropbox logos were dropped.

## Testing
- No test suite. Test UI changes with Playwright against a Vite dev server whose
  `firebase/firestore` import is aliased to an in-memory mock, seeded with fake orders — never test
  against the live database. Parser changes: run sample PDFs through `parseOrderPdf` with
  `pdfjs-dist/legacy/build/pdf.js` in Node. Bundle with esbuild when Node ESM import paths complain.
- A ready test copy lives in `.autosync/h/` (gitignored; recreate if the workspace was reset): `mockfs.js` (in-memory
  firebase/firestore), `main.jsx` seeds orders via `writeOrder`; run `npx vite --config .autosync/h/vite.config.js`
  (port 5310), sign in as Paul / BMP2026.
- Chromium for Playwright is preinstalled in the cloud environment (`PLAYWRIGHT_BROWSERS_PATH`).
