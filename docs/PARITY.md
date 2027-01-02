# Parity with WCPOS v2

What this till has and lacks against WCPOS v2 (the till at demo.wcpos.com/pos), row by row.

Generated on 2026-11-23 from the front desk's parity read of the same day (the till's rows only). It replaces this
file's 28 Sep version and `docs/v2-parity/AUDIT.md` and `docs/v2-parity/DEMO-PARITY.md`: all three were written
against TallyUI 3.10 to 3.19 and the monorepo's old `next` lane. Those versions are in git history.

- **Read at:** monorepo `origin/main` 3a43096a3 (v2 shipped to `main` on 9 Nov), tallyui `origin/main` aa45d28c,
  this repo `origin/main` 1778057.
- **How it was read:** from code. Nothing was run and no pixels were compared. Structure, columns, breakpoints and
  controls were read; spacing, colour and motion were not. The last pixel round (12 Nov, TallyUI 3.19.0) scored 8 of
  45 screens as matching, so "looks like" is lower than the figure below.
- **Since then** rows are updated one by one, each in the PR that changes it; v2 is then read at the monorepo's `next`.
- **The pin:** the till pins `@tallyui/*` 6.64.0 (1 Jan 2027).

**Where it stands (counted from the table, 2 Jan 2027): 68 of 178 judged rows match (38%); 80 partial, 30 missing, 3 not planned.** The frame is v2's:
rail, sale screen, cash tender, register and browse screens. Most of what a v2 cashier does beyond a plain cash sale
is not there yet.

## The ten gaps that most stop it

Brought up to date from the table on 30 Dec 2026.

1. **Payment:** the tiles follow the store's list, but a card is a typed reference: no per-method fields, no order-pay
   webview, no card readers, and the order status after payment is hard-coded (rows 95, 96, 102 to 104, 114).
2. **No refunds in the till** (rows 131, 132); an order refunded in the store shows as refunded.
3. **No real printing:** every print is the browser dialog, saved printers are never used, no drawer kick (rows 118, 126,
   128, 129).
4. **Management writes:** orders and customers can be edited. Missing: re-open and delete an order, product price and
   the product dialog, coupon add and edit (rows 154, 155, 160, 162, 174, 175).
5. **Orders and customers are fetched online, page by page** (v2 is local-first).
6. **Tax fidelity:** what is still open in rows 82 to 84; the till's tax and number-format overrides are locked on purpose
   (rows 39, 41).
7. **Cart depth:** no decimal quantities (row 66); line edit without tax status, tax class and the virtual and downloadable
   switches (row 70).
8. **No store pick, no store switch, no manager approval at close** (rows 4, 6, 139).
9. **English is hard-coded; no translations** (row 21).
10. **Online legs:** no online product lookup on search or scan, and carts are never saved to the server (rows 53, 88).

The order they close in: A, the wiring pass (mount what `@tallyui/*` already has, and bump the pin when a release
carries cash rounding); B, money correctness; C, refunds; D, payment from the store's descriptors, then readers;
E, printing and the drawer; F, local-first orders and customers, then the management writes; G, store and register
pick and approval; H, safety nets; I, translations; then the periphery (customer display, bell feed, mini-apps).

## How to read the table

- **State:**
  - **MATCH:** same capability and same shape of UI, as far as code shows.
  - **PARTIAL:** some of it is there.
  - **MISSING:** none of it is there.
  - **UNVISITED:** not reached, and left out of the percentage.
  - **NOT PLANNED:** left out on purpose; the row gives the reason. It is not an open row.
- **Kind:** look, behaviour or money. **Size:** S is one small PR, M several PRs, L a workstream.
- **Paths:**
  - `core/` is the monorepo's `packages/core/src/screens/main/`;
  - `W/` is this repo's `apps/pos/`;
  - `L/` is tallyui's `packages/`;
  - `C/` is tallyui's `connectors/woocommerce/src/`.
- A library component counts only when this app mounts it on a reachable route.
- **Capability gates:** several cart features are gated on the store's `orderCreate` version
  (`W/components/sale-screen.tsx:82`, default 3). A stock WCPOS 2.0.4+ store gets 6 (fees, shipping, custom items,
  coupons). Address-based tax (8) and cash rounding need the TallyUI fork of the plugin.
- **Updating a row:** a PR that changes a row's state edits that row here and names the row number in its body. The figures above and under Counts are the read's and are not recounted per PR.

## The table

### Connect, login, store, cashier

| # | Row | v2 file | TallyUI file | State | Kind | Size | What differs |
|---|---|---|---|---|---|---|---|
| 1 | Connect a store: URL, staged checks, demo button | core/../auth/hooks/use-url-discovery.ts:269 | W/components/connect-form.tsx:65, W/lib/auth/site.ts:47 | PARTIAL | behaviour | S | A page address works when the page links to the store’s API index, also where the store renamed `/wp-json/`. The till tries that link if the first check cannot reach or recognise WordPress. Open: stores with plain permalinks (`?rest_route=`), which v2 supports. A host that blocks the login token is named with its own message, as v2; v2 then sends the token in the address, which the connector cannot do. |
| 2 | Saved sites and WordPress users, re-authenticate, remove | core/../auth/components/wp-user.tsx:222 | W/components/saved-sites.tsx:62,153, W/lib/auth/session.ts:63 | MATCH | – | – | A saved user shows a spinner until the store has answered, then “Signed in” or “Sign in again” with Re-authenticate. A connection failure keeps “Signed in”. v2 can also list the user’s roles, but the store’s sign-in answer does not send them to either app. A saved site whose WCPOS plugin is too old says so on its card, as v2. |
| 3 | Cloudflare bot-challenge handling | core/../auth/hooks/use-url-discovery.ts:152,301 | W/lib/auth/site.ts:62,76,98, W/components/connect-form.tsx:70 | MATCH | – | – | A challenge on the API or on the page check shows a hosting warning and a help link. After an API time-out the page is not asked, so a challenge there is not seen. |
| 4 | Store pick (multi-store) | auth store select | W/lib/catalogue/store-info.ts:97 | MISSING | behaviour | M | `const [store] = await response.json()`: always the first store, no picker. Sites with several Pro stores are not supported yet: orders do not say which store they were sold in, so WCPOS taxes them at the site's base address and they are missing from every store's reports (TallyUI/tallyui#3339; read in the code of plugin 2.0.11, not yet seen on a store). Sites with one store are not affected |
| 5 | User sheet: sales today, in the drawer, hand the till to, sign out | core/pos/cart/user-sheet.tsx | W/components/cashier-sheet.tsx | PARTIAL | look | S | At the till as v2. In the other areas the sheet asks about the open register before signing out and holds the hand-over during a count, as at the till; it leaves out today's sales, the drawer's figures and the open carts |
| 6 | User sheet: switch store, desktop app, open-carts count | user-sheet.tsx | cashier-sheet.tsx:189,207 | PARTIAL | behaviour | M | The sheet shows each cashier's open-carts count. Switch store and desktop app are still missing. |
| 7 | Capability gating by WordPress caps | core/hooks/user-capabilities.ts:110 | W/lib/auth/capabilities.ts:102, W/components/cart-settings.tsx:263, W/lib/register/register-context.tsx:263 | PARTIAL | behaviour | M | Permissions refresh while signed in. From 2.1, price locks cover fees and shipping too. Tax controls lock separately. The controls to add or remove a line discount stay visible without permission but refuse the change. The till checks coupons, custom lines, voids, stock, other cashiers’ sales, reopening, status, customer changes and Reports. Blind counts use the expected cash permission from 2.1 and Reports on 2.0, even with store registers off. Cash movements, opening the drawer, viewing customer details, refunds and reassignment still lack checks. |
| 8 | About dialog | core/components/drawer-content/version.tsx | W/components/about-dialog.tsx | PARTIAL | look | S | No licence status or release-notes link (WCPOS product facts) |

### Shell and layouts

| # | Row | v2 file | TallyUI file | State | Kind | Size | What differs |
|---|---|---|---|---|---|---|---|
| 9 | Rail: nine areas, order, labels, health badge | apps/main drawer layout | W/lib/layout/rail-routes.ts | MATCH | – | – | |
| 10 | Rail width follows Scale | drawer rail 56/64/80 | W/components/app-rail.tsx | MATCH | – | – | `w-16` is 16 spacing units, as v2's `useRailWidth`, and Scale sets the unit; read from code, not measured |
| 11 | Phone drawer | drawer | W/components/drawer-content.tsx | MATCH | – | – | |
| 12 | Screen bar: menu, store, offline badge, bell, avatar | core/components/bar-controls | W/components/register-bar-shell.tsx | MATCH | – | – | |
| 13 | Notification bell feed | core/components/notification-bell | W/components/notification-bell.tsx | NOT PLANNED | behaviour | L | No notification feed: the app keeps its own notices (ruled 26 Dec 2026) |
| 14 | Wide breakpoint (768 wide, 480 high) | device.ts | W/lib/layout/wide.ts | MATCH | – | – | |
| 15 | Sale screen splits into two panes | split at 768 × 480 | W/lib/layout/wide.ts `useIsSaleSplit` 900 × 480 | PARTIAL | look | S | 768 to 899 px wide gets the phone layout (small tablets in portrait); under 480 tall gets it too, as in v2 |
| 16 | Resizable panes | packages/resizable-panels/src/PanelResizeHandle.tsx:94 | W/components/panel-resize-handle.tsx:49,82 | MATCH | behaviour | S | Drag to resize and double-tap to reset. The three dots stay visible on touch screens. The 12 px gutter takes the drag, in a browser as in v2: v2 asks for a wider touch area, but its gesture library listens on the handle only on the web. To do with the native app. |
| 17 | Phone tab bar (Products / Cart) | pos tabs | W/components/pos-phone-tab-bar.tsx | PARTIAL | look | S | No haptic (native only) |
| 18 | Splash and loading | screens/splash | W/components/catalogue-unavailable.tsx | PARTIAL | look | S | v2's progress bar shows above "Connecting to…" and moves as each step of the start ends. Left: the mark above it, once the app has one of its own (ruled 26 Dec 2026) |
| 19 | Light, dark, system | theme settings | W/components/settings/theme-settings.tsx | MATCH | – | – | |
| 20 | Themes, fonts, Scale, icon set | theme settings | theme-settings.tsx, W/themes.css | PARTIAL | look | S | Ten themes, fonts and Scale are there; no icon-set choice |
| 21 | Translations | i18n throughout | none in W; L/components/src/i18n is en only | MISSING | behaviour | L | The app hard-codes English and does not use the library's `useT` |
| 22 | App hotkeys and the shortcuts sheet | pos hooks | W/lib/sale/till-chords.ts, keyboard-shortcuts-sheet.tsx | MATCH | – | – | Same eight bindings |

### Offline, sync, errors, health

| # | Row | v2 file | TallyUI file | State | Kind | Size | What differs |
|---|---|---|---|---|---|---|---|
| 23 | Online, offline and unreachable toasts and pill | core/components/online-status | W/lib/online/online-status-logger.tsx | MATCH | – | – | |
| 24 | Session hold banner | core/components/session-hold-banner | W/components/session-hold-banner.tsx | MATCH | – | – | |
| 25 | App-too-old gate | core/update-required.tsx | W/components/update-required.tsx | MATCH | – | – | |
| 26 | Plugin-too-old gate | core/compat-gate.tsx, upgrade-required.tsx | W/components/upgrade-required.tsx | MATCH | behaviour | M | Checked when the till cannot start; the minimum is 1.10, not v2's 2.0 |
| 27 | Root error screen with reset and unsent count | root error | W/components/root-error-screen.tsx | MATCH | behaviour | M | Try again remounts; reset counts unsent and asks first (v2 root-error.tsx) |
| 28 | Per-route error boundaries | per-route | W/app/catalogue.tsx:18 | MATCH | behaviour | S | The till, Products, Coupons, Customers, Orders and Reports have the route error screen. The four lists also have the inline bar around the list and any filter row; on Reports the hero, each card, an open table and the closures list each have their own. Settings and Store health pages have the inline bar. Not caught inline, on purpose: a damaged order in the figures above the markup shows the route error screen. |
| 29 | Till open in another tab: take over | live tab gate | W/components/live-tab-gate.tsx | MATCH | behaviour | S | One tab has the till; a second one shows "Take over here" and the first one parks. Beyond v2: the till is not handed over during a payment, and the waiting tab says why it waits. Limits: a tab whose request for the payment lock is refused can be called silent (#934); two tabs that ask at the same moment can both give up, and the first one keeps the till (#935). |
| 30 | Not found | +not-found | W/app/+not-found.tsx | MATCH | – | – | |
| 31 | Sync button: long press clears and re-syncs | core/components/data-table/footer.tsx:74 | W/components/table-surface.tsx:60, W/components/orders-screen.tsx:358, W/components/customers-screen.tsx:317 | PARTIAL | behaviour | S | Long press offers Sync and Clear and Refresh on the till, Products and Coupons. Orders and Customers reload the current search on tap only. Neither has a local list to clear. The till also refreshes up to 100 listed orders each minute and when the tab returns. |
| 32 | Store health: database | core/health | W/components/health-screen.tsx, database-counts.tsx:39,89 | PARTIAL | behaviour | L | No On-server or Coverage columns, no Conflicted, Attention or Registers panels. A refused sale of 0.00 without payments can be discarded (see the decisions below) |
| 33 | Store health: performance | core/health | W/app/health/performance.tsx | MATCH | – | – | Content not compared line by line |
| 34 | Logs | core/logs | W/components/logs-screen.tsx | MATCH | – | – | The copied debug info names the app version, the platform, the WordPress, WooCommerce, WCPOS and WCPOS Pro versions, connectivity and the time of the last sync tick (v2 names the last server check and its result, which our cadence does not hear), with today's counts; v2's Share is for the native apps only |
| 35 | Support (embedded Discord) | core/support | W/components/support-screen.tsx | MISSING | behaviour | M | Two GitHub links |
| 36 | Mini-apps, printer wizard | core/mini-apps | none | MISSING | behaviour | L | No host |
| 37 | Pro upgrade strip | core/components/upgrade-notice | none | MISSING | behaviour | S | No Pro or licence surface (may be a deliberate omission) |

### Settings

| # | Row | v2 file | TallyUI file | State | Kind | Size | What differs |
|---|---|---|---|---|---|---|---|
| 38 | General: store name, language | core/settings/general.tsx:242 | W/components/settings/general-settings.tsx | PARTIAL | behaviour | S | Locked "Set in WooCommerce"; v2 edits them |
| 39 | General: currency position, separators, decimals, grouping | general.tsx | general-settings.tsx, W/lib/money/store-money.ts | PARTIAL | money | M | Locked to the store; no lakh or wan grouping |
| 40 | General: default customer, customer is cashier, restore server settings | general.tsx | general-settings.tsx:151 | MATCH | – | – | |
| 41 | Tax: based on, totals display, shop and cart display, suffix | core/settings/tax.tsx:142-218 | W/components/settings/tax-settings.tsx:60-100 | NOT PLANNED | money | M | Every row stays locked to the store: the tax address basis and the tax display are the store's to set (ruled 26 Dec 2026) |
| 42 | Barcode scanning settings | core/settings/barcode-scanning | W/components/settings/barcode-scanning-settings.tsx:287 | PARTIAL | behaviour | M | Thresholds, prefix, suffix, sound, test panel match; no BLE, keyboard register flow, device chooser or reset notice |
| 43 | Customer display (settings page, pairing, second screen) | core/settings/customer-display, core/pos/customer-display | none mounted (L has screen and pairing) | MISSING | behaviour | L | Library has it; the app mounts none of it |
| 44 | Products display options | core/pos/products/ui-settings-form.tsx | W/components/catalogue-display-options.tsx | PARTIAL | look | S | No meta-data keys field |
| 45 | Cart display options | core/pos/cart ui-settings-form | W/components/cart-settings.tsx | PARTIAL | behaviour | S | Auto-show and auto-print receipt are there. Missing: "Open the cash drawer for Paid in and Paid out" with its drawer line, which needs a printer that can kick a drawer |
| 46 | Column switches with "Restore default settings" | core/components/ui-settings | W/components/area-display-options.tsx | MATCH | – | – | |
| 47 | Column drag reorder and resize | columns-form.tsx, data-table/resize.tsx | W/lib/area-columns.ts, W/components/resizable-heads.tsx | PARTIAL | look | S | Order moves by buttons, not by drag; widths change by drag or arrow keys |

### Catalogue, search, barcode, variations

| # | Row | v2 file | TallyUI file | State | Kind | Size | What differs |
|---|---|---|---|---|---|---|---|
| 48 | Grid and table views, tile size 2 to 8 | core/pos/products | W/components/catalogue-display-options.tsx | MATCH | – | – | |
| 49 | Tile fields | products/tiles | L catalogue tile fields | PARTIAL | look | S | No cost-of-goods field; tile visuals not checkable from code |
| 50 | Product sort | ui-settings-form (11 fields) | catalogue-display-options.tsx:28 | MATCH | – | – | All eleven of v2's fields |
| 51 | Large catalogues | products/index.tsx (paged DB query) | W catalogue-context.tsx | PARTIAL | behaviour | M | Whole collection loaded into memory and sorted; fine small, a risk at tens of thousands |
| 52 | Search: fields, debounce | QuerySearchInput | L/pos/src/product/search-products.ts | PARTIAL | behaviour | S | Typing is debounced as in v2, and v2 has no merchant meta keys for products. Open: a search without accents does not find a name with them (TallyUI#2945) |
| 53 | Online lookup when a search or scan misses locally | core/hooks/barcodes/use-barcode.ts ("Searching store…") | none | MISSING | behaviour | M | Local only. Confirmed for scan; for typed search v2's server leg was not settled. During the first download an unknown code is called "not in this store" although it may still be on its way |
| 54 | Browse by categories, tags | browse | W catalogue-view-state.ts:18 | PARTIAL | look | S | A search or a quick filter leaves the open category, as in v2. No category levels, pictures or menu order: the connector does not read them |
| 55 | Browse by brands, shortcuts | browse | catalogue-display-options.tsx | MATCH | – | – | All of v2's sources. A search or a quick filter leaves the open brand, as in v2 |
| 56 | Filter pills | filter-bar-layout.ts | L filter-bar-pills.ts | MATCH | – | – | All of v2's pills. Beyond v2: a limit in force whose pill is off, or that has none, gets a chip with an ×. A category named by a quick filter stays as a lit pill after a search, where v2's search takes it out. When an × makes a quick filter match again, its button lights and the returned pill goes in the same press: the limit is still named. |
| 57 | Quick filters editor | filter-bar | W/components/quick-filter-editor.tsx | MATCH | – | – | Brand condition included |
| 58 | Variations: in place, popover, expanded rows; attribute picker | variations-popover, drill-in | W/components/variation-picker.tsx | MATCH | – | – | |
| 59 | Wedge scan detection and settings | use-barcode.ts | L scan-settings, wedge | MATCH | – | – | |
| 60 | Scanner transports | hid, serial, BLE, camera | L app-scan-hub, camera scan | PARTIAL | behaviour | S | No BLE (iOS) |
| 61 | Scan: local lookup, not found, several matches | use-barcode.ts | L scan/lookup.ts, sale-scan.ts | PARTIAL | behaviour | S | The 12-digit and 13-digit forms of one UPC find the same product. The 8-digit UPC-E form is not expanded (the library has no expansion for it) |
| 62 | Scan of a variable parent goes to search | use-barcode.ts | L sale-scan.ts | MATCH | – | – | |
| 63 | Scan of an out-of-stock item | use-barcode.ts | L scanOutcome | MATCH | – | – | Refused only when out-of-stock is hidden and the item cannot be sold; backorder is sellable (#642) |
| 64 | Scan while a dialog is open | core/pos/products/use-barcode.ts:120, core/hooks/barcodes/use-barcode-detection.ts:164 | W/lib/scan/use-wedge-scanner.ts:44, W/components/catalogue-view.tsx:415, W/components/sale-screen.tsx:483 | PARTIAL | behaviour | S | The till keeps scans through its own dialogs until another screen takes over. Keyboard and direct scans close a keypad without saving. Keyboard scans stay in focused fields. In product search, Enter treats a scan or a typed code match as a scan. Other typing searches. v2 leaves web search input as text. |

### Cart: lines, fees, shipping, discounts, customer, tax, park

| # | Row | v2 file | TallyUI file | State | Kind | Size | What differs |
|---|---|---|---|---|---|---|---|
| 65 | Add: increment or new line, split line | pos hooks | L use-sale.ts | MATCH | – | – | |
| 66 | Decimal quantities | quantity keypad | L/pos/src/order/order-builder.ts:600 | MISSING | money | M | Throws "Quantity must be an integer >= 1" |
| 67 | Stock guard (overselling) | hooks/stock-guard | W sale-screen.tsx addEntry, setQuantityChecked; lib/stock/conditions.ts | PARTIAL | behaviour | M | Add (tap, chooser, scan) and a quantity raise in the cart guarded with v2's rules and toasts, a missing stock record refused as not loaded; unmet lines listed in a notice (Reduce/Remove) and Checkout refused while any are unmet; the first payment is refused too when the stock has run out since checkout opened, in both payment panes, with the way back to the cart named. Different from v2 on purpose: once the sale holds a payment, later payments are not stopped, because the money already taken must be finished or given back from checkout. Gaps: no line marks, Checkout does not scroll to the first unmet line, the notice sits under the cart head (no slot above the totals), Reduce sets what fits (the line popover cannot be opened from outside), a sale with nothing to pay is not checked again at checkout, lines of a reopened store order not judged (the till does not reopen store orders yet) |
| 68 | Cart columns | core/contexts/ui-settings/initial-settings.json:163 | W/components/cart-settings.tsx:134, L/components/src/cart/cart-columns-form.tsx:22,73 | PARTIAL | look | S | Move up and Move down reorder eight columns. v2 uses drag. Actions and the tax switches for Subtotal and Total are missing. Price has On sale in both tills. Neither offers a tax switch on Price. |
| 69 | Quantity and price keypads, quick-discount keys | core/pos/cart/quick-discount-keys.tsx:51,72, packages/components/src/price-keypad/quick-keys.ts:6 | W/components/sale-screen.tsx:562, W/components/cart-settings.tsx:182, W/lib/sale/cart-settings.ts:28 | PARTIAL | behaviour | S | Tapping outside keeps the quantity or price just typed. The till accepts three quick discounts in entry order, including duplicates. v2 sorts up to eight and refuses duplicates. Waits on TallyUI: the library’s price keypad shows three keys at most. |
| 70 | Line edit dialog (name, SKU, regular price, tax status and class, meta) | cells/edit-line-item/form.tsx | L/components/src/sale/line-record-editor.tsx, opened by "Edit" on a cart line | PARTIAL | money | M | Name, SKU and regular price. The connector declares tax status, tax class and virtual/downloadable since 6.64.0; whether the editor shows them at a store was not looked at. Meta, categories and the JSON tab are ruled out (30 Nov 2026) |
| 71 | Line attributes, meta, notes | product-name | L CartLine | PARTIAL | look | S | Attributes and SKU show; v2 also shows the line's own meta and notes, the library's line does not |
| 72 | Remove line with Undo | use-remove-line-item | W/lib/toast/removed-from-cart-toast.ts | PARTIAL | behaviour | S | Undo is mounted since wiring pass 3 (`useSale().removal/restore`, 4.2.0) for product, fee and shipping lines. Once the sale is parked, finished or replaced, Undo says "This item can no longer be put back. Add it again."; v2 puts the line back into the order it left (use-remove-line-item.ts:36-40). v2 re-adds the line at the end through `cart.line.add`, so its stock guard runs again (:75-78); TallyUI puts it back at its old index with no stock check, and a second Undo is refused where v2 quietly replaces the line |
| 73 | Miscellaneous product | cart/add-misc-product.tsx | W/components/cart-add-menu.tsx | PARTIAL | money | S | No categories: deferred, because a coupon limited to categories would give another discount at the till than in the store (2 Dec 2026). "+ SKU" is mounted since wiring pass 2; "+ Virtual" and "+ Downloadable" show when the store records them (orderCreate 14 and `customLineFacts`). Opens as v2's panel beside the cart, a full page on a phone |
| 74 | Fee: fixed or percent, includes tax, tax class | cart/add-fee.tsx | cart-add-menu.tsx ChargeForm | PARTIAL | money | S | Amount Includes Tax starts in the store's tax mode (v2: on; Desk Q4, ADR-075) and is hidden on a percent fee, which then follows the store's mode (v2 shows it). The % toggle and the switch are mounted since wiring pass 2. Opens as v2's panel beside the cart, a full page on a phone |
| 75 | Shipping: method, amount, tax | cart/add-shipping.tsx | cart-add-menu.tsx | PARTIAL | money | S | Cashiers can pick the store's shipping methods, and a line added without a method goes as `local_pickup`, as in v2 (one on a sale parked before 30 Dec 2026 still goes as `pos`). Left: Amount Includes Tax starts in the store's tax mode (v2: on; Desk Q4, ADR-075). The switch and "No tax" (orderCreate 6) are mounted since wiring pass 2. Opens as v2's panel beside the cart, a full page on a phone |
| 76 | Order-level discount | cart/add-discount-sheet.tsx (pos-discount coupon line) | cart-add-menu.tsx | PARTIAL | money | M | A library discount, not v2's server coupon line; reconciliation with Woo totals not traced. Opens as v2's panel beside the cart, a full page on a phone. Starts on an amount, as v2 |
| 77 | Coupons: apply, validate, remove | cart/add-coupon.tsx | W/components/coupon-entry.tsx | PARTIAL | money | S | Picking from the synced coupons only is v2's own way. Missing: the "New coupon" button beside the picker (needs row 175), and the plugin coupon types the store declares it calculates, which v2 applies online; here every such type is refused. Needs orderCreate 6 |
| 78 | Per-line coupon discount display | core/pos/cart/cells/subtotal.tsx:33, core/pos/cart/cells/product-total.tsx:45 | L/components/src/sale/cart.tsx:259, L/components/src/cart/cart-line.tsx:69 | MATCH | – | – | Subtotal shows the amount before the coupon. Total shows the reduced amount. With On sale enabled, Total also shows the original amount struck through. Neither till adds a separate coupon label to the line. Tax displays are in row 68. |
| 79 | Customer search and pick, guest | core/components/customer-select.tsx:105 | W/components/customer-picker.tsx:143,198, W/lib/customers/customer-source.ts:22 | PARTIAL | behaviour | M | Guest comes first. Scrolling loads more results and Try again retries a failed page. Looking up an existing customer still needs a connection. |
| 80 | Add customer from the cart | cart/add-customer.tsx | W/components/add-customer-dialog.tsx | PARTIAL | behaviour | S | Name, email, phone, company, billing, shipping and tax IDs; no username, password or custom fields. An address typed on a guest's sale is not put in the form, and creating the customer replaces it, as in v2 |
| 81 | Edit the cart customer's billing and shipping | cart/edit-cart-customer.tsx | W/components/cart-address-dialog.tsx | PARTIAL | money | M | Address of the sale: done, saved as typed, up to 255 characters a part. Tax IDs of the sale: done, added, changed and removed by hand, for a picked customer. Missing: the billing email, tax IDs for a guest. "Also save to customer" writes the profile only while the store still holds the address the till showed; a change made in the same moment on another till can still be overwritten. It writes the tax IDs only when every ID the store holds was seen on this sale. |
| 82 | Tax recalculated by customer address | totals hooks | W sale-screen.tsx:150-152 | PARTIAL | money | S | From order.create 8 the customer's address, or one typed on the sale, taxes it again; below 8 the shop base. |
| 83 | Tax totals: itemised or single, rate names | cart/totals/taxes.tsx:24-52 | L CartTotal, W/lib/sale/tax-labels.ts | PARTIAL | money | S | Rate names ("CA Tax") are shown since wiring pass 4, for the sale's tax address; a percentage shared by two names (a blank name counts), or unnamed, reads "Tax n%"; v2 names each rate by its id, so two rates at one percentage keep their own names there. The store receipt follows `tax_total_display` (single, itemised) and `calc_taxes` (no breakdown) since #646 (W lib/receipts/store-receipt.ts `receiptStoreTax`). The cart follows `tax_total_display` too since 30 Dec 2026: "As a single total" gives one "Total Tax" row, anything else one row per rate (components/sale-screen.tsx `taxDisplay`). Open: the library's built-in receipt stays itemised (`@tallyui/components` Receipt has no such option). The cart shows "Including tax" or "Excluding tax" beside the tax total |
| 84 | Cart prices incl or excl tax per `tax_display_cart` | product-total.tsx:25, subtotal.tsx:27 | L order-builder.ts:71,233 | PARTIAL | money | M | The store receipt takes `tax_display_cart` since #646. The cart and the built-in receipt show prices in the mode they are entered in, so a store entering excl and displaying incl shows different figures there (`@tallyui/pos` has no display mode apart from the entry mode) |
| 85 | Tax exempt | edit-order-meta/tax-exempt-row | W/components/order-tax-exempt-row.tsx | MATCH | money | M | A switch in Order details, for a cashier who may edit taxes; it stays on the sale when it is parked. A store whose prices include tax, or whose plugin does not take it, shows no row, except on a sale that is exempt already, so it can be switched off. A press that cannot be taken is refused with the reason, where v2 disables the switch with the reason beforehand. A coupon and an exemption never go together (no store reports that it takes both). The order screens do not show the mark |
| 86 | Order note | cart/note-row.tsx | W/components/cart-note-row.tsx | MATCH | – | – | |
| 87 | Order details sheet (hand-over, cashier, currency, custom fields) | cart/order-sheet.tsx | W/components/order-details-sheet.tsx | PARTIAL | behaviour | M | Note, custom fields, Void, Print, Close. Custom fields are locked once a payment has started, and go to stores that take order.create 12. Open: hand-over, cashier, currency |
| 88 | Save the open order to the server | order-sheet save-to-server | none | MISSING | behaviour | M | Carts are local until checkout |
| 89 | Park and resume: open-order tabs | cart/tabs.tsx, open-orders-list.tsx | W/components/open-order-tabs.tsx, parked-carts | PARTIAL | behaviour | M | Tabs, ages, new order are there; local to this device, no server pos-open orders. A parked copy of a sale that was already paid is removed at the next start. Limit: a page closed in the middle of resuming a parked sale leaves the sale both open and parked (#1132) |
| 90 | Void with Undo | use-void-order | W use-void-sale.ts | MATCH | – | – | |
| 91 | Totals-changed banner | cart/totals-changed-banner.tsx | W/components/receipt-totals-notice.tsx | PARTIAL | money | S | On the receipt instead of the cart, because this till sends a sale when it is paid: the store took the sale at another total (WCPOS 1.10.x) or refused it over the total (2.x). From three such sales on it points to the store's settings. It names the two totals only (v2 also tax, discount and shipping), links to no docs page and has no warning about unreadable calculation inputs |
| 92 | Cart header, customer pill, add menu | cart-header.tsx | W cart-add-menu.tsx:77 | MATCH | – | – | Look not checkable from code |
| 93 | Pay button and its states | core/pos/cart/buttons/pay.tsx:70,242 | W/components/sale-screen.tsx:300, W/lib/sale/use-tender-start.ts:44, W/components/checkout-column.tsx:86,117 | PARTIAL | behaviour | S | Only a till without an outbox shows “Taking payment arrives in the next update”. Checkout needs items and any required tax exemption reason. It stops while orders open, if they fail to open or if either local database stops. A required register must be chosen and open. Counting replaces the cart. Stock checks can block the first payment. v2 dims Checkout and scrolls to the first problem line. It also disables Checkout for negative totals. |
| 94 | Currency and decimal formatting on the sale | hooks/use-currency-format.tsx, use-number-format.ts, reports/use-report-formats.ts | W/lib/money/store-money.ts, store-number.ts | PARTIAL | look | S | Money, counts, quantities and shares follow the store's separators, decimals and currency position; a share always has one decimal (12.5%, 50.0%), as in v2. Open, because the app follows the library's money formatter: v2 shows a true minus sign, the library a hyphen; Indian and East Asian grouping; an exact half below zero rounds the other way |

### Tender, split tender, rounding, change

How v2 pays (`core/pos/checkout/checkout.tsx:68-89`): if the store serves `wcpos/v2/payment-methods`, v2 draws its own tender from the store's per-gateway descriptors (manual, webview, smart reader, on-device reader, stored value, invoice; each with its order status, rounding and drawer rule); otherwise, and always as a "Legacy" tab, it loads WooCommerce's order-pay page in a webview. The Woo till asks the store nothing: two hard-coded tiles (`W/components/tender-pane.tsx:16-20`), then the connector marks the order completed. Tender can be like-for-like only once the till reads those descriptors.

| # | Row | v2 file | TallyUI file | State | Kind | Size | What differs |
|---|---|---|---|---|---|---|---|
| 95 | Payment methods from the store (gateway tiles, per-method fields) | checkout/tender/tiles.ts | W/lib/sale/till-payment-methods.ts, tender-pane.tsx | PARTIAL | behaviour | L | Tiles follow the store's list; no per-method fields |
| 96 | Order-pay webview (Legacy tab) | PaymentWebview | none | MISSING | behaviour | L | |
| 97 | Checkout title bar and tabs | checkout-body-view.tsx | W/components/checkout-title-bar.tsx | NOT PLANNED | look | S | No Legacy tab, so no tabs: the store's payment methods (row 95) replace it (ruled 26 Dec 2026) |
| 98 | Cash keypad | tender/tender-pane.tsx | tender-pane.tsx | MATCH | – | – | |
| 99 | Quick-cash chips | tender-figures.ts:25 | L `quickTenderedAmounts` | MATCH | – | – | |
| 100 | Change due | tender-pane | tender-pane (`changeMinor`) | MATCH | – | – | |
| 101 | Cash rounding | cash-rounding-hook.ts, payments/rounding-sweep.ts | C/commands/transport.ts:205, store-settings.ts:232 | PARTIAL | money | M | Till at 4.2.0 shows no rounded due; library ADR-094 is in the pinned version; the connector declares cash rounding for the fork plugin only, before 2.0; v2 ties rounding to the payment |
| 102 | Card capture | payments/server/server-leg.ts, drivers | tender-pane "Terminal reference" | PARTIAL | money | M | Free text; nothing is captured or confirmed |
| 103 | Store-run smart readers at checkout | server-leg.ts, terminal-leg-view.tsx | W/lib/card-readers/smart-readers.ts | MISSING | behaviour | L | Settings remembers a reader; the tender never uses it |
| 104 | On-device readers (Stripe Terminal, SumUp, Tap to Pay) | apps/main/lib/payment-drivers.ts | none | MISSING | behaviour | L | |
| 105 | Card readers settings | core/settings/card-readers | W/components/settings/card-readers-settings.tsx | PARTIAL | behaviour | M | Smart-reader pick only |
| 106 | Tips | ledger pane | none | MISSING | money | M | |
| 107 | Several payments, payment ledger | ledger pane | W ledger-pane.tsx; C transport.ts:347 | PARTIAL | behaviour | M | Only on stores reporting `order_payments_list`. Each payment has the store's name for its method and its time; a voided one is struck through. The order column beside it has charges, discount and tax, under v2's identity line. An open sale with money in it says what is still due in the strip and the list (past v2) |
| 108 | Split by ways and by percent | split plan | L/components/src/sale/tender-pane.tsx (percentSplit); W/components/split-plan.tsx | MATCH | – | – | Percent of the rest from the library pane; the Type chip is not marked pressed until something is typed (v2 marks it on opening); Percent is missing from Split after an underpaid last share until Split is closed and reopened (#677) |
| 109 | Split by items | unit-stepper.tsx | W/components/checkout-order-lines.tsx (wide), checkout-pick-list.tsx (phone); W/lib/sale/use-split-tender.ts | PARTIAL | behaviour | M | Left: "+ amount" and Share while picking, the units on the store's order, part units; fees and shipping stay due after picking everything |
| 110 | Send invoice / pay later | submit-gateway-payment.ts | none | MISSING | behaviour | M | |
| 111 | Cancel a taken payment | cancel-payment-view.tsx | W/components/cancel-payment-view.tsx | PARTIAL | money | M | Written to a local journal; nothing voided or refunded at a processor |
| 112 | Offline payment | per descriptor | tender-pane offline dialog | PARTIAL | money | S | Card references are recorded offline too |
| 113 | Slow-save notice | store not answering | tender-pane | MATCH | – | – | |
| 114 | Order status after payment | descriptor `order_status` | C/commands/transport.ts:243 | PARTIAL | money | M | Hard-coded completed (pending on the ledger path) whatever the gateway |
| 115 | Totals and tax arithmetic | packages/order-math | L/core/src/tax/woocommerce, coupons/woocommerce/order-totals.ts | PARTIAL | money | S | A direct port; possible drift in coupon remainder split, percent-fee rounding and the non-Woo path. Not tested here |

### Receipts and printing

| # | Row | v2 file | TallyUI file | State | Kind | Size | What differs |
|---|---|---|---|---|---|---|---|
| 116 | Paid moment | core/receipt/receipt-stage.tsx | W/components/receipt-paid-moment.tsx | PARTIAL | look | S | "Awaiting store" is there. Missing: "printed to" (needs a printer) and "invoice sent" (needs row 95) |
| 117 | Receipt template switcher | receipt | W/components/receipt-template-row.tsx | PARTIAL | behaviour | S | Store templates on web; thermal shown as an HTML preview |
| 118 | Printer switcher on the receipt | receipt | receipt-template-row.tsx | MISSING | behaviour | M | Always "Browser print dialog" |
| 119 | Receipt zoom | receipt | W/components/receipt-zoom.tsx | MATCH | – | – | |
| 120 | Download PDF | receipt | none | MISSING | behaviour | S | |
| 121 | Email receipt and the offline queue | core/receipt/email.tsx:145, packages/query/src/receipt-email-queue/queue.ts:157 | W/components/receipt-email.tsx:52, W/lib/receipts/receipt-emails.ts:94,110, W/components/queued-emails-panel.tsx:101 | PARTIAL | behaviour | M | Online, the dialog waits for a reply. Offline emails wait for a connection and a store order ID. Temporary failures retry after 30 seconds with increasing delays, up to six attempts. Failed emails offer Send again. Several addresses can wait for one order; each is sent and retried on its own. Open: v2 can send to the address on file when contact details are hidden; the till asks for an address. |
| 122 | Sync order from the receipt | receipt | W/components/receipt-sync-order.tsx | MATCH | – | – | |
| 123 | Copy marking on reprint | receipt | W/components/receipt-identity.tsx | PARTIAL | look | S | The wording is v2's, "COPY n · printed time". Prints are counted on this device only (v2 online: by the store); the time is in the store's zone, as are the printed stamp inside a store's own receipt template and the register's and the closures' times and days. The products' modified date is in the device's zone, as v2's own date cell is. Still in the device's zone: the library's register panel and closure sheet |
| 124 | Auto print | receipt/headless-auto-print.tsx | W/components/auto-print-setting.tsx | PARTIAL | behaviour | S | Opens the browser dialog; v2 prints silently to a printer |
| 125 | Built-in receipt layout | packages/receipt-renderer | L/components/src/sale/receipt.tsx | PARTIAL | look | S | No logo or QR outside store templates |
| 126 | Real printer output (network, USB, Bluetooth, ePOS, Star, cloud) | packages/printer | W/lib/receipts/print-receipt.ts:64; L/pos/src/print/escpos unused | MISSING | behaviour | L | Everything is `window.print`; the library's ESC/POS code is not used |
| 127 | Printer profiles and printer per template | core/settings/printer, printing | W/components/settings/printing-settings.tsx, printer-dialog.tsx | PARTIAL | behaviour | M | Network profiles are saved and routed in settings, then never used; no code page, columns, cut |
| 128 | Printer discovery, test print, setup report | packages/printer | none | MISSING | behaviour | M | |
| 129 | Cash drawer kick | `autoOpenDrawer`, descriptor `open_drawer` | L/pos/src/print/escpos/drawer.ts unused | MISSING | behaviour | M | |
| 130 | Reprint and email from Orders | orders view → receipt | W/components/order-detail.tsx; W/components/orders-screen.tsx | MATCH | – | – | |

### Refunds

| # | Row | v2 file | TallyUI file | State | Kind | Size | What differs |
|---|---|---|---|---|---|---|---|
| 131 | Refund entry, form (lines, amount, reason) and arithmetic | core/orders/refund/form.tsx, calculate-refund.ts | L/components/src/order/refund-form.tsx, L/pos/src/refund unmounted | MISSING | money | L | No refund import anywhere in the app |
| 132 | Refund to the original method or cash, sent to the store | refund form | C/orders.ts:170 reads refunds only | MISSING | money | M | The pinned connector has the refund write (`C/commands/refund-transport.ts`); the till does not mount it |
| 133 | Refunded order display | order view | W/components/order-detail.tsx RefundCard | MATCH | – | – | |

### Cash sessions

v2 has all of these on `origin/main`; they are not TallyUI-only.

| # | Row | v2 file | TallyUI file | State | Kind | Size | What differs |
|---|---|---|---|---|---|---|---|
| 134 | Register picker | core/pos/cart/register-picker.tsx:22, core/pos/cart/register-gate-card.tsx:39 | W/lib/register/register-binding.ts:14, W/lib/register/register-context.tsx:148, W/components/register-controls.tsx:181 | PARTIAL | behaviour | M | An unfinished session keeps a removed register. Otherwise the till takes a sole replacement in the right currency or shows the picker over the cart. A held sale waits. An empty list keeps the previous register or uses this till’s own. A failed lookup offers Try again and the register guide. No live status: every register reads “Not opened”, also one that is open elsewhere. No empty-list card or Open Stores link for managers. An open drawer still blocks switching. |
| 135 | Open register with float | open-register-card.tsx | L RegisterColumn | MATCH | – | – | |
| 136 | Paid in, paid out, no sale | movement-sheet.tsx | L/components/src/register/movement-sheet.tsx | MATCH | – | – | "Open the drawer" has nothing behind it (row 129) |
| 137 | Register panel, X-report | cart/register-panel.tsx | W/components/register-controls.tsx | PARTIAL | look | S | Since wiring pass 5 the panel is v2's right-hand sheet (`presentation="side"`, 4.2.0) with the store and opener in its header and Print X-report in its footer. Print X-report opens the report in v2's right-hand sheet, printed from there; the print error line is missing, since the browser's print call reports no failure. The sheet also has an "opened by" line that v2's panel lacks (v2 names the opener in its description only), and an unknown opener reads "Cashier #id" where v2 reads "Cashier". The last closure ends in a badge: Exact, short or over by how much, or Corrected. A cashier who counts blind or may not open closures sees no badge, where v2 shows it (kept on purpose) |
| 138 | Count at close with denominations, over and short | core/components/register-count | L RegisterCount | MATCH | – | – | |
| 139 | Manager approval over the variance threshold | register-count approval fields | register-controls (no `approve`) | MISSING | money | M | The close is refused with nowhere to approve |
| 140 | Sessions synced to the store | register sync | C/commands/register-transport.ts | MISSING | money | M | The connector has the transport, but the till never mounts it: `W/lib/register/register-context.tsx:265` calls `useRegisterSession` with no `commands` or `capabilities`, so sessions, movements and closures stay on the device |
| 141 | Closures list, panel, print, CSV, recount | core/reports/closures | W closure-list.tsx, closure-panel.tsx, closure-print.tsx | PARTIAL | behaviour | S | No recount, and only this device's closures; the pinned connector and library have both. Print X-report, Print closure and Print summary on Reports open the document in a right-hand sheet (print-sheet.tsx) whose button calls the browser print; the sales tables' Print report still prints at once |

### Orders list and order view

| # | Row | v2 file | TallyUI file | State | Kind | Size | What differs |
|---|---|---|---|---|---|---|---|
| 142 | Orders are on the device | core/orders/index.tsx (local collection) | W/components/orders-screen.tsx | PARTIAL | behaviour | L | Fetched online a page at a time; offline shows only this device's unsent sales |
| 143 | Order columns | 17 cells, initial-settings.json | W/components/orders-table.tsx | PARTIAL | look | M | Fifteen of v2's seventeen columns, with its defaults; no register column (ADR-090) and no menu at the end of a row: an order opens with the arrow at the end of its row, or with Enter. Phone and touch rows show the note mark and the time |
| 144 | Sort by column | 9 sortable fields | W/components/orders-table.tsx; W/lib/orders/order-days.ts | MATCH | behaviour | M | The six columns v2 sorts by; the store itself can repeat or skip orders by total and customer, the list then says so |
| 145 | Day headings, row keyboard | orders/index.tsx | orders-table.tsx | MATCH | – | – | |
| 146 | Paging and "Showing N of M" | data-table/footer.tsx | W table-surface.tsx | MATCH | – | – | |
| 147 | Search and scan | orders/index.tsx | orders-screen.tsx | MATCH | – | – | |
| 148 | Filter pills | orders/filter-bar.tsx (7) | L order-filter-bar.tsx; C/orders.ts:180 | PARTIAL | behaviour | S | No register pill; the cashier pill offers the signed-in cashier, those signed in on this device and any whose chip was pressed in the table; every cashier of the store waits for TallyUI#3568. Search and filters are kept on leaving Orders, as v2 |
| 149 | Tap status or customer to filter | cells | orders-table.tsx | MATCH | – | – | |
| 150 | Open an order | cells/actions.tsx | orders-table.tsx | MATCH | – | – | |
| 151 | Order dialog: View, Edit, JSON tabs | core/orders/edit/modal.tsx:26,50 | W/components/order-detail.tsx:153,321, W/app/orders.tsx:55 | PARTIAL | behaviour | M | The dialog opens on View. Edit requires order editing support and permission to reopen sales. v2 also checks Pro and can open a tab from the route. JSON shows the order fields the till imports. v2 shows the full store record. |
| 152 | Identity line and status badge | orders/edit/view.tsx | order-detail.tsx; order-identity.ts | MATCH | look | S | When, store, cashier and created via. Created via is written as its word, where v2 draws an icon with the word in a tooltip |
| 153 | View: items, totals, payments, refunds, customer | view.tsx | order-detail.tsx; order-customer.ts | PARTIAL | money | M | The customer part has the order's own phone, note and addresses, as v2. A part-paid order shows what is left to pay. Missing: a payment's time and transaction ID, a line's picture and variation, the order's tax IDs (the connector does not read them) and v2's Change tender on a payment (`view/sections/change-tender.tsx`; the released plugin 2.0.11 and the pinned connector have it, the till does not mount it) |
| 154 | Re-open an order into the cart | orders/use-reopen-order.ts | none | MISSING | behaviour | M | |
| 155 | Delete an order | view.tsx | none | MISSING | behaviour | S | |
| 156 | Invoice actions (cancel, send again) | view.tsx | none | MISSING | behaviour | S | |
| 157 | Edit an order (status, customer, addresses, note, meta) | core/orders/edit/form.tsx:599,650,678 | W/components/order-edit-tab.tsx:119, L/pos/src/store-orders/use-order-edit.ts:117, C/order-edit.ts:134 | PARTIAL | behaviour | L | Cashiers can edit status, customer, billing, shipping and note. The sale queue can lock status and, on unpaid orders, customer and addresses. Tax IDs follow the customer only if the store returned the order’s tax IDs. No manual tax ID edits, meta, currency, cashier, store or sale day changes. Choosing the country again clears an unlisted state. Empty or matching shipping follows billing. A cleared guest name or a name from an unreadable account can still print. Adding an email or company to a guest whose addresses were never sent can lose the name and tax IDs. Without a billing name, Orders can show the shipping recipient. |
| 158 | Per-order sync | view.tsx | order-detail.tsx | MATCH | – | – | |

### Products, customers, coupons screens

| # | Row | v2 file | TallyUI file | State | Kind | Size | What differs |
|---|---|---|---|---|---|---|---|
| 159 | Products columns | core/products/products.tsx | W/components/products-screen.tsx | PARTIAL | look | S | No cost; the till's name cell has no Brands line |
| 160 | Inline price and sale price edit | products/cells EditablePrice | products-screen.tsx:1-11 "read-only" | MISSING | money | L | |
| 161 | Inline stock and Manage switch | cells/stock-quantity.tsx | products-screen.tsx | MATCH | behaviour | M | Someone who may not edit sees the count as text, where v2 draws the field and switch disabled. A plugin before 2.0.8 cannot take a count |
| 162 | Product and variation edit dialog, delete, per-row sync | products/edit | none | MISSING | behaviour | L | |
| 163 | Products sort | products.tsx | products-screen.tsx | MATCH | – | – | The same columns sort as in v2, and Products, Coupons and Customers remember the choice |
| 164 | Products variations | display-options.tsx | products-screen.tsx | PARTIAL | behaviour | S | The strip sits above the table's labels; v2's is under them. An expanded product says nothing when none of its variations fits the filters |
| 165 | Products filter chips | filter bar | products-screen.tsx | MATCH | – | – | The same pills as the till. Kept on leaving the area, with the search, as v2 |
| 166 | Products search, scan, count | products.tsx | products-screen.tsx | MATCH | – | – | |
| 167 | Customers columns | initial-settings.json | W/components/customers-screen.tsx | MATCH | – | – | All eleven columns, with v2's defaults; phone and touch rows show the customer's place |
| 168 | Customers paging | data-table | customers-screen.tsx; C/customers.ts:120-136 | MATCH | – | – | Loads 20 more near the end of the list; the store's count shows from the first page |
| 169 | Customers search | local query | customers-screen.tsx | PARTIAL | behaviour | S | Server search; the store sorts by First Name, Last Name, Email and Date Created; ID sorts the loaded rows only (the connector has no sort by ID). The search is kept on leaving the area, as v2 |
| 170 | Open and edit a customer | core/customers/edit/form.tsx | W/components/edit-customer-dialog.tsx | PARTIAL | behaviour | L | Since wiring pass 6 the caret (table) or the row (phone) opens "Edit {name}" in a right sheet with name, email, phone, company, billing and shipping (CustomerEditor, 4.2.0), gated on edit_users. v2 autosaves and has Delete and Sync in the footer; here an explicit Save. The tax IDs of the store's customer are shown, changed, added and removed; a save reads the customer again first and stops when the store's list has changed. No username, role, password or custom-field rows |
| 171 | Add customer (full form) | core/customers/add.tsx | W/components/add-customer-dialog.tsx | PARTIAL | behaviour | M | Name, email, phone, company, billing, shipping and tax IDs; no username, password or custom fields (v2's add form has no Role) |
| 172 | Coupons list, columns, sort | core/coupons | W/components/coupons-screen.tsx | MATCH | – | – | |
| 173 | Coupons filters | coupons/filter-bar.tsx | coupons-screen.tsx | MATCH | – | – | Kept on leaving the area, with the search, as v2 |
| 174 | Coupons inline edit | coupons/cells | coupons-screen.tsx ("no inline editing") | MISSING | money | M | |
| 175 | Coupon add, edit, delete | coupons/add.tsx, edit | none | MISSING | money | L | |

### Reports and tax rates

| # | Row | v2 file | TallyUI file | State | Kind | Size | What differs |
|---|---|---|---|---|---|---|---|
| 176 | Report scope: store, register, cashier | core/reports/scope.tsx | W/components/reports-screen.tsx | PARTIAL | behaviour | L | The orders the tills of this store took, read from WooCommerce, or this till's own sales; a cashier chip and a status chip. "Today" follows the store's day while the screen stays open (#962). Open: another register's sales, another store or all stores, and a cashier who is not signed in on this device |
| 177 | Report totals | reports/report/summary.ts (net = gross − refunded; status mode) | W/lib/reports/sales-room.ts:66-100, sales-summary.ts:7 | MATCH | – | – | Rejected sales are left out, and the store's orders count when completed or processing; the Store scope's status chip adds pending and on hold, as v2, and the summary, the tables it changes and their CSV names say so (past v2). Refunds have their own card (row 179) and count on the day they were given when the store gives the dates. A wholly refunded sale then still counts on its own day, as WooCommerce counts it; v2 drops it (ruled 1 Jan 2027, #1081) |
| 178 | Periods, presets, compare, hourly chart | reports/date-button.tsx | reports-screen.tsx | MATCH | – | – | |
| 179 | Report cards | reports/cards (9) | W/components/report-cards.tsx | PARTIAL | look | S | The Brands card is drawn when a sale of the period has a brand, as in v2. Top products, Categories and Brands count this till's sales also under Store. The Refunds card compares the refunds with the counted sales plus the orders that count no more because of a refund; v2 divides them by the counted sales alone. When refunds were given, the report says that they do not reduce tax, items, payments or cashiers |
| 180 | Report detail tables, CSV, print | reports/panels (11) | W/lib/reports/sales-tables.ts | PARTIAL | behaviour | M | No registers or stores panels; six order columns. The refunds table has a Time column, with the day when the period has several |
| 181 | Tax rates viewer | core/tax-rates/rate-table.tsx | W/components/settings/tax-rates-dialog.tsx | MATCH | – | – | the Sync button re-reads the rates; during a sale the new rates wait for the next one |

## Recorded rulings

These differences from v2, and choices about scope, were made on purpose. A row above that touches one of them keeps
it until the ruling changes.

- **The sale screen splits into two panes from 900 × 480, not v2's 768 × 480** (row 15; front desk, 19 Nov 2026
  for the 900 px width, 9 Dec 2026 for v2's 480 px height rule). At 768x1024 with the 60% default the cart is 277 px
  and drops its Price column (`docs/v2-parity/till-split-768-cart.png`). The front desk rules on 768 from
  side-by-side screenshots of this app and v2 at 768x1024, 820x1180 and 899x700 (9 Dec 2026).
- **Till chords** (row 22): Alt+N, Alt+←/→, Alt+D and Alt+P stay live in text fields, as in v2, except while a letter
  is being typed there (front desk, 19 Nov 2026).
- **Register sessions are on for a till with no saved choice** (front desk, 11 Nov 2026, superseding the opt-in
  ruling of 6 Oct). A till that saved a choice keeps it; the switch is also in Settings › General.
- **No swap inside one sale** (front desk, 2 Jan 2027; #1127): a returned item and a new one are not put into one sale.
  It is taken up once the payment correction of finished sales has run on a real store.
- **The till opens without a local list that cannot be upgraded** (front desk, 2 Jan 2027; #1076). The parked sales stay
  stored, and the sale screen says at every start that they are missing until the list opens again.
- **A refused sale can be discarded only when its total is 0 and it holds no payment, taken or in motion** (front desk, 2 Jan
  2027). v2 offers it for every refused change. The question does not say whether the store holds the order: after
  "Send again", or when a sale was sent twice because the first answer never came, the till may not know of one, and then an
  order of 0.00 stays at the store (TallyUI#3697). A sale that replaced an earlier refused one (Reopen) is not offered it
  while that earlier one is on the device, because the earlier one would be listed again. A sale discarded before the register
  closes is not in the closing report's number of sales, its discounts or its order list.
- **Translations wait for `@tallyui/i18n`** (row 21; front desk, 19 Nov 2026). No catalogue load from jsDelivr now.
- **Layout slots are out of scope** (front desk, 19 Nov 2026): nothing a cashier can see.
- **Handing an open order to another cashier, register or store is out of scope** (front desk, 19 Nov 2026): Tally's
  open sales are local drafts, so there is nothing to hand over.
- **Themes, icon sets and fonts come after selling, payments, refunds and reports** (front desk, 12 Nov 2026;
  TallyUI ADR-087). They are not counted as open gaps until then.
- **Stores whose price decimals differ from the currency's minor digits are refused at connect** (front desk, 23 Nov
  2026; #631). This is a stopgap; it comes out when TallyUI rounds tax and total to the store's decimals the way
  WooCommerce does (`docs/money-suspects.md`, S1).
- **Storage is single-instance:** one tab, one database (house rule, WCPOS 1.11.0). v2's tab take-over (row 29) is a TallyUI
  storage gap, not something this app builds alone.

## What the read could not settle

- Look. Structure, columns, breakpoints and controls were read; spacing, colour and motion were not. The only pixel evidence is DEMO-PARITY round 15, eleven days and two major library versions old. A fresh capture round is the only way to put a number on "looks like".
- Rows 16, 91, 94 were not reached.
- Whether v2's typed product search has a server leg (row 53), and whether v2's till-level tax and currency overrides are per device or synced (rows 39, 41).
- Whether the library discount reconciles with WooCommerce's server totals (row 76), and whether counting rejected and pending sales in reports is intended (row 177).
- The arithmetic in row 115 was read, not run: no suite was run for this document.
- Rows 7 and 33 rest on the older documents and a shallow look.

## Counts

- Counted from the table on 2 Jan 2027. 181 rows: 68 MATCH, 80 PARTIAL, 30 MISSING, 0 UNVISITED, 3 NOT PLANNED. MATCH is 68 of 178 judged, 38%.
- The 110 open rows by kind: 62 behaviour, 28 money, 20 look (look is under-counted: code shows structure, not pixels).
- By size: 50 S, 43 M, 17 L.
- The 17 L rows: translations (21), health database (32), mini-apps (36), customer display (43), store gateway tiles (95), order-pay webview (96), smart readers (103), on-device readers (104), real printer output (126), refunds (131), orders on the device (142), order edit (157), product price edit (160), product edit dialog (162), customer open and edit (170), coupon add and edit (175), report scope (176).
