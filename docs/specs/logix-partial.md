# LOGIX-PARTIAL — שליחה חלקית של משטחים (הבעלים 30.11.2026)

> "logix חייבים להשתפר משמעותית, שליחה חלקית של משטחים, גם מתוך מלאי סופרמרקט, גם למחסנאים"

## Today's flow (before this change)

- **Office note** (`/ship?view=new`, `createDelivery` → `issueDeliveryCore`): the office types a quantity per job. At issue `linkWaitingPallets` ties the order's waiting pallets to the note: whole pallets, oldest first, up to the quantity. The office cannot say *which* pallets leave.
- **Warehouse scan** (`/ship-scan`, `scanPalletCore`): one draft per order and user; a job number lists its pallets, one tap adds one pallet. `pullForScan` (#238) lets a plant user scan a supermarket pallet with no call-off: the scan records its own call-off (`source = 'scan'`).
- **Supermarket** (`orders.supply_mode = 'stock'`): an office note is capped at what an open call-off collected (`collectedByOrder`); a pallet is "day-to-day" only inside an open/noted call-off (`DAY_TO_DAY_SQL`).

## Gaps

1. The office cannot choose pallets (all or some) for a note.
2. Supermarket: the office note needs a call-off made first on the stock screen; the **truck phone** (`forTruck`) and the **carton tab** (`scanCarton`, `openCalloffRoom`) still need an office call-off.
3. A call-off made by a scan stays `open` after its note is cancelled, holding the pallet day-to-day with no note.
4. **180053:** an office call-off with no pallet collected (the call-off is smaller than a pallet, so it is all "to cut") puts the row in bucket `stock`: hidden, locked, with the call-off tag.
5. The warehouse worker adds one pallet at a time and the draft does not say what stays open on the job.

## Target flow

- **Office:** after ticking a row, "משטחים בתעודה" lists the order's free pallets. Nothing ticked = as before (typed quantity, oldest pallets at issue). Ticked = the line quantity is their sum, and only they leave. They are tied to the draft at once (`delivery_pallets` of the draft), so a scan or another note cannot take them ("נבחר לטיוטת תעודה M…").
- **Supermarket without a call-off, everywhere a plant user ships from:** the office pallet choice, the warehouse scan (#238), the truck phone and the carton tab all pull by themselves, through the same `pullForScan` in the same transaction as the write (office: `source = 'pick'`, in the name of whoever made the note; scan / truck / cartons: `source = 'scan'`). A partner (external supplier) still needs an office call-off.
- **Warehouse worker:** the job's pallet list has check boxes ("לסמן את כל המשטחים", "הוספת N משטחים לתעודה"), each added through the same scan. Each draft shows, per job, "העמסה חלקית · פקע N: נשארו פתוחים X יח׳ בהזמנה · M משטחים (Y יח׳) נשארים בממתין למשלוח".
- **Nothing left pulled with no note:** cancelling a note (or a draft), removing a line from a draft, removing / unloading a scanned pallet takes out of its call-off only what a scan or a pick added (`releaseScanPulls`, by the `scanPull` log), and deletes a `scan` / `pick` call-off left empty. Office call-offs and the pallets they collected are untouched.
- **180053:** an order with an open call-off is in "לא הופקה" even with nothing collected; the row is chosen through its pallets.

## Data rules

- **Which pallets:** a free pallet = released, `sheet_ups = 0`, a ship sign (`pallets.dest_wo_id`), active `ship` step, not in a non-cancelled note (draft included), not in a scan draft, no cartons taken from it in a draft (`FREE_PALLET_SQL` in `api/delivery.ts`, the same conditions as `linkWaitingPallets`).
- **Quantity on the note:** with pallets chosen, the line quantity is the sum of their content (`qty + boxed_here`); the typed number is ignored. The pallets count defaults to how many were chosen. The stock check at issue and the supermarket cap run exactly as before (a pulled pallet is collected, so the cap includes it).
- **Cartons, supermarket:** an order with an open call-off that still waits for collection keeps the old rule (cartons up to its room, one carton of rounding). With none, the carton is accepted; at issue the cut part (or the whole pallet, when all its cartons were taken) joins an open line with room or opens a scan call-off of exactly that quantity. Before, a whole pallet taken by cartons on a stock order was never put in a call-off.
- **What stays open on the job:** ordered − issued (`delivery_stock_moves`) − this draft, and the order's free pallets not in this draft (`draftRest`, `rules/ship-scan.ts`). The office row keeps "כמות נותר" and now `freePallets`.
- **Hashavshevet:** nothing new is sent and nothing changes in what is sent. A note is built and issued by the same `issueDeliveryCore` and `hashLinesFor`; only which pallets are tied to it changes. No automatic write.
- **No migration:** `delivery_pallets` already holds the tie; `stock_calloffs.source` is free text (`'pick'` is new). No agent change.

## Decisions (made alone, per the brief)

1. Pallets chosen in the office are tied at draft time, not at issue, so they are reserved while the draft is open.
2. The truck phone pulls like the warehouse scan; the driver's waiting list still shows only day-to-day pallets (the owner's 22.11 rule), so a supermarket pallet reaches the truck by scanning its sign.
3. A scan / pick call-off disappears when its note is cancelled (before: it went back to `open` and kept the pallet day-to-day).
4. A pallet chosen for an order whose office call-off has no room for it opens its own `pick` call-off; the office call-off is not enlarged. It stays open on the stock screen for the office to fill or cancel.
5. Office-screen texts are he + en (th / hi carry English, the screen is manager-only); worker texts are in all four languages.
