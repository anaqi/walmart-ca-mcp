# walmart-ca-mcp tool guide

A reference for AI assistants using this server: what each tool does, its inputs, what comes back, and how the tools
combine. All prices are in CAD, for the store shown in the results.

## Ground rules

- **There is no checkout.** No tool places an order or pays. The assistant can fill a cart and reserve a time slot;
  the person checks out on walmart.ca or in the app.
- **Read tools are safe to call freely**, but every call drives a real browser (a few seconds each; the first call
  after 10 idle minutes takes longer while Chrome starts). Avoid bursts of dozens of calls.
- **Write tools change the real account**: `add_to_cart`, `set_cart_quantity`, `remove_from_cart`, `reserve_slot`,
  `set_fulfillment_mode`. Do them when the person asked for them, and say what changed.
- **Product ids are shared across tools.** An `id` from search, My Items, the flyer, deals, an order or the cart can be
  passed to `get_product_details`, `add_to_cart`, `set_cart_quantity` and `remove_from_cart`.
- **Walmart vs marketplace:** items sold by Walmart can arrive the same day (often within hours); marketplace sellers
  ship separately and slower (often 4-6 days, see `deliveryDate`). When something is needed soon, prefer `seller:
  "Walmart"` and say when an item is only available from a marketplace seller.
- **Errors are plain sentences** ("Product X is not in the cart", "Unknown category ... Available: ..."). Read them and
  adjust; most list the valid values.
- If a tool says Walmart showed its **"Press & Hold" bot check**, or that the profile is **not signed in**, stop and tell
  the person: a human has to sign in or complete the check in the login browser.

## Tools at a glance

| Area | Tool | Changes the account? |
|---|---|---|
| Products | `search_products`, `get_product_details` | no |
| Account | `session_status`, `get_my_items` | no |
| Orders | `get_orders`, `get_order_details`, `track_order` | no |
| Flyer & deals | `get_flyer`, `get_my_deals` | no |
| Cart | `get_cart` | no |
| Cart | `add_to_cart`, `set_cart_quantity`, `remove_from_cart` | **yes** |
| Saved for later | `get_saved_for_later` | no |
| Saved for later | `save_for_later`, `move_to_cart` | **yes** |
| Pickup / delivery | `get_delivery_slots` | no |
| Pickup / delivery | `reserve_slot`, `set_fulfillment_mode` | **yes** |

---

## Products

### `search_products`
Search Walmart.ca like the search bar.

| Input | Type | Notes |
|---|---|---|
| `query` | string, required | e.g. `"oat milk"` |
| `page` | 1-25 | results page |
| `limit` | 1-48 | default 20 |
| `includeSponsored` | boolean | default false (ads left out) |
| `boughtBeforeFirst` | boolean | default false; true puts items this account bought before first, most bought first |

Returns `totalResults`, `totalPages`, `store`, and `items[]`: `id`, `name`, `brand`, `price`, `wasPrice`, `unitPrice`
(e.g. "21.0 ¢/100ml"), `savings`, `availability`, `rating`, `reviews`, `soldBy` ("Walmart" or "Marketplace seller"),
`seller` (seller name; "Walmart" or the marketplace seller, e.g. "ITN Food Corporation"), `deliveryDate` (marketplace
items ship slower, e.g. 4-6 days, while Walmart items can arrive within the hour), `sponsored`, `purchased` / `timesBought` (signed in: how often this account bought it, e.g. "Bought 5+ times" / 5;
works for anything ever bought, beyond My Items' 300 cap), `badges` (e.g. "Rollback", "Best seller"), `delivery` (e.g. "Delivery, tomorrow"), `url`, `image`.

Example: *"Get 10% cream"* → `search_products {"query": "10% cream"}` → pick the result with the highest
`timesBought` (the person's usual brand) rather than the first result.

Example: *"Find unsalted butter under $6"* → `search_products {"query": "unsalted butter", "limit": 10}`, then compare
`price` / `unitPrice` and prefer `soldBy: "Walmart"` for grocery delivery.

### `get_product_details`
Everything about one product.

| Input | Notes |
|---|---|
| `product` | id or walmart.ca product URL |

Returns `id`, `name`, `brand`, `model`, `upc`, `price`, `priceValue` (number), `currency` ("CAD"), `wasPrice`, `unitPrice`,
`availability`,
`rating`, `reviews`, `soldBy`, `category` path, `highlights`, `description`, `specifications[]` (name/value),
`variants[]` (e.g. size or count: `name` and `options[]` with `name`, `available`, `selected`, `productIds` - pass a
`productIds` entry to get that variant), `images[]` (up to 8), `url`, `store`.

Example: *"Is the Bounty 8-pack the 2-ply kind?"* → `get_product_details {"product": "6000208927738"}` and read
`specifications`.

---

## Account

### `session_status`
Health check: `reachable`, `challenged` (bot check showing), `signedIn`, `store` (store / postal code the prices are
for). Returns no personal details. Use it first when other tools fail.

### `get_my_items`
The account's **My Items** page: products bought before (up to 300), with current price and how often bought.

| Input | Notes |
|---|---|
| `category` | a tab such as `"Grocery"`, `"Baby"`, `"Household supplies"` (case-insensitive; the list comes back in `categories`) |
| `search` | words that must all appear in the name, e.g. `"milk"` |
| `inStockOnly` | leave out out-of-stock items |
| `limit` / `offset` | default 50, max 300 |

Returns `category` (the one shown), `categories[]` (`name`, `count` for every tab), `matching` (items after filters),
`offset`, `returned`, and `items[]`: `id`, `name`, `price`, `wasPrice`, `unitPrice`, `priceNote` (sold by weight),
`availability`, `inStock`, `purchased` (e.g. "Bought 5+ times"), `soldBy`, `url`, `image`. Walmart caps My Items at
300 products; anything older still shows its purchase count in `search_products` (`timesBought`).

Examples:
- *"What baby food do we usually get?"* → `get_my_items {"category": "Baby"}`
- *"Add my usual milk"* → `get_my_items {"search": "milk", "inStockOnly": true}` → pick the one with the highest
  `purchased` → `add_to_cart`.

---

## Orders

### `get_orders`
Purchase history, newest first.

| Input | Notes |
|---|---|
| `limit` | 1-100, default 10 (the site shows 5 per page; the tool pages for you) |
| `filter` | one id from `filters`: `last-3-months`, `last-6-months`, `year-0` (this year), `year-1` (last year), ... `returned`, `in-store` |
| `search` | item name, e.g. `"samosa"` |

Returns `filter`, `search`, `returned`, `more` (true when older orders exist beyond `limit`), `filters[]` (`id`,
`label`, `group`) and `orders[]`. Each order: `orderId`, `date`, `title`, `total`, `itemCount`, `inStore`, and
`fulfillment[]` per delivery/pickup group:
`type` (e.g. "Delivery \| Express delivery"), `status` (e.g. DELIVERED, CANCELED), `statusText`, `items[]` (`name`,
`quantity`, `unavailable`). These item lists are **as ordered**; use `get_order_details` for what actually arrived.

### `get_order_details`
One order in full (`orderId` from `get_orders`).

Returns `orderId`, `date`, `title`, `itemCount`, `shipments[]` with `type`, `status`, `deliveryDate`, `summary` (e.g.
"7 items received", "1 unavailable item") and `items[]`: `id`, `name`, `quantity`, `lineTotal`, `status`,
`statusType` (Walmart's raw code: REGULAR, WEIGHT_ADJUSTED, SUBSTITUTED, RETURNED, UNAVAILABLE), `charged`, `url`,
and sometimes `refunded` / `substitution` / `weight`. Item `status` is one of:

| status | meaning |
|---|---|
| Received | delivered as ordered |
| Received (price adjusted to actual weight) | weighed items (meat, produce) |
| Substitute received | a replacement was sent (`substitution`: "approved" etc.); Walmart does not say which item it replaced |
| Refunded (no need to return) | refunded, keep the item |
| Unavailable (not charged) | not delivered, `charged: false` |

Plus `subtotal`, `savings`, `fees[]`, `tax`, `tip`, `total`. Payment card and delivery address are never returned.

Examples:
- *"What did the last order cost and was anything missing?"* → `get_orders {"limit": 1}` → `get_order_details` →
  report `total` and any item with `charged: false`.
- *"Reorder last week's groceries"* → `get_order_details` → `add_to_cart` each item whose status starts with "Received"
  (skip unavailable ones, or search for an alternative).

### `track_order`
Live status of orders in progress.

| Input | Notes |
|---|---|
| `orderId` | optional; without it, tracks every order not yet delivered among the 10 most recent |

Returns `orders[]` (`orderId`, `title`) → `shipments[]`: `type`, `status`, `active` (not yet delivered/cancelled),
`message` (e.g. "Arriving by 3:40pm"), `detail`, `steps[]` (`step`: Placed / Preparing / On the way / Delivered, with
`current`), `window`, `delayed`, `wasDelayed`, `deliveredAt`, `live` (driver header when Walmart shows one),
`tracking` (`number`, `url` for shipped items), `canChangeSlot`, `canCancel`, `itemCount`. With nothing in progress it
returns `orders: []` and a `lastOrder` summary.

Example: *"Where's my Walmart order?"* → `track_order {}`.

---

## Flyer & deals

### `get_flyer`
Current flyers for the store (the main weekly flyer runs Thursday to Wednesday; others such as Private Brands, Holiday
Gifting and Toy Shop are listed in `flyers`). Cached for an hour, so repeat calls are fast.

| Input | Notes |
|---|---|
| `flyer` | id or name from `flyers`, e.g. `"toy"` (default: main weekly flyer) |
| `search` | words in name, brand or description |
| `category` | e.g. `"Produce"`, `"Dairy"`, `"Meat"`, `"Core Grocery"` (counts in `categories`) |
| `limit` / `offset` | default 50, max 300 |

Returns `store`, `flyer` (the one shown), `flyers[]` (`id`, `name`, `type`, `validFrom`, `validTo`), `categories[]`
(`name`, `count`), `matching`, `offset`, and `items[]`. Each item: `id` (Walmart product id), `name`, `brand`, `price`
(e.g. "$2.44", "$3.97/lb", "From $9.97"),
`regularPrice`, `deal` (e.g. "Rollback"), `details` (size, e.g. "Each. 725 g."), `category`, `validTo`,
`inStoreOnly`, `page`, `url`, `image`.

Examples:
- *"What meat is on sale this week?"* → `get_flyer {"category": "meat"}`
- *"Any deals on coffee?"* → `get_flyer {"search": "coffee"}`

### `get_my_deals`
Which of the person's usual items (My Items) are in any current flyer.

| Input | Notes |
|---|---|
| `includePossible` | default true |

Returns `onSale[]` (exact product matches, most-bought first) and `possibleMatches[]` (same brand and product type,
e.g. a flyer "Sealtest 5% or 10% cream" vs a usual "Sealtest 18% Table Cream"; confirm before treating as a deal).
Each entry: `flyer`, `flyerItem`, `flyerPrice`, `regularPrice`, `deal`, `validTo`, `flyerItemId`, and `myItem`
(`id`, `name`, `currentPrice`, `purchased`, `inStock`). Also `store`, `myItemsChecked` and `flyersChecked`. Takes
15-20 s the first time.

Example: *"Which of my usuals are on sale?"* → `get_my_deals {}` → list `onSale` with savings
(`regularPrice` − `flyerPrice`), then offer to add them.

---

## Cart

### `get_cart`
`items[]` (`id`, `name`, `quantity`, `price`, `lineTotal`, `soldBy`, `maxQuantity`, `url`), `itemCount`, `subtotal`,
`fees[]`, `taxes`, and `fulfillment`: `mode` (pickup / delivery), `store`, `reservation` (`slotId`, `mode`, `kind`
"scheduled" or "express", `window` - "ASAP (express)" for express - `start`, `end`, `price`, `heldUntil`, `expired`;
null when nothing is held).

**Adding to an order already placed.** After checkout Walmart keeps the order open for edits for a while (e.g. "1 hour
45 mins left to add to your order"). During that time `get_cart` also returns `openOrder` (`editableFor`, `arrives`
e.g. "today, 6pm-8pm", `note`): new cart items only join that order if the person confirms "Add items to today's
order" at checkout (no tool does that), and they share its delivery window, so `get_delivery_slots` returns an error
explaining this instead of time slots. The cart tools (`remove_from_cart`, `set_cart_quantity`, `save_for_later`) work
normally in this mode. Saved-for-later items are not included.

### `add_to_cart` *(changes the cart)*
| Input | Notes |
|---|---|
| `product` | id or URL |
| `quantity` | 1-12, default 1; **adds** to any quantity already in the cart |

Returns `added`, `quantityInCart`, the cart `line`, and the new `cart` count and subtotal. Fails clearly if the item
is out of stock or not sold online. Some items (e.g. medication) make Walmart show a confirmation pop-up first ("Need
to talk to a pharmacist?"); the tool confirms it and returns its text as `notice` - pass that on to the person. Any
other kind of pop-up comes back as an error quoting it.

### `set_cart_quantity` *(changes the cart)*
| Input | Notes |
|---|---|
| `product` | id of an item already in the cart |
| `quantity` | 0-12, exact; 0 removes it |

Returns `product` (name), `quantity`, `lineTotal` and `cart` (`itemCount`, `subtotal`); with 0, the same as
`remove_from_cart`. Use this instead of `add_to_cart` when the person says "make it 2".

### `remove_from_cart` *(changes the cart)*
`product` → removes all units; returns `removed` (name) and `cart` (`itemCount`, `subtotal`). Saved-for-later items
are never touched.

Example flow, *"Add 2 of my usual cream and drop the butter"*:
1. `get_my_items {"search": "cream"}` → id of the most-bought cream
2. `add_to_cart {"product": "<id>", "quantity": 2}`
3. `get_cart {}` → find the butter's id → `remove_from_cart {"product": "<id>"}`
4. Report the new subtotal.

### Saved for later
- `get_saved_for_later` *(read)*: `count` and `items[]` (`id`, `name`, `quantity`, `price`, `availability`).
- `save_for_later` *(changes the cart)*: `product` (id in the cart) → moves it out of the cart into Saved for later;
  returns `saved` (name), `cart` (`itemCount`, `subtotal`) and `savedForLater` (count).
- `move_to_cart` *(changes the cart)*: `product` (id in Saved for later) → back into the cart; returns `moved` (name),
  the cart `line`, `cart` (`itemCount`, `subtotal`), `savedForLater` (count), and possibly a `notice` (e.g. the
  pharmacist message for medication).

Example: *"Not this week, keep the Voltaren for later"* → `get_cart` → `save_for_later {"product": "<id>"}`.
Next week: *"Add back what I saved"* → `get_saved_for_later` → `move_to_cart` each.

---

## Pickup / delivery and time slots

The cart must contain items for these to work; with an empty cart `get_delivery_slots` says so (Walmart only shows
times for a cart with items).

Reservation etiquette: reserve only when the person is about to check out. Express holds last ~10 minutes and
scheduled ones ~30 minutes, and while an option is held Walmart hides it from the list in the app too, so do not
leave exploratory or test reservations on someone's cart.

### `get_delivery_slots`
| Input | Notes |
|---|---|
| `mode` | `pickup` or `delivery` (default: the cart's current mode; viewing the other mode does not change the cart) |
| `date` | `YYYY-MM-DD`, `today` or `tomorrow` |
| `earliest` / `latest` | times like `"10am"`, `"2:30pm"`, `"14:00"` |
| `days` | without `date`: days from the first bookable day, default 3 (Walmart lists 7) |
| `availableOnly` | default true |

Returns `current` (mode, store, reservation), `mode`, `store`, `showing` (dates), `allDates`, and `days[]` →
`slots[]`: `slotId`, `window` (e.g. "10am-12pm"), `start`, `end`, `available`, `kind`, `price` (Walmart+ members see
"$0"), `regularPrice`, `expressFee`.

Same-day **express** options (`kind: "express"`, listed first under today, during the day only) have no window. Instead:
`window` reads "ASAP (within 60 min)" and they carry `eta`, `etaMinMinutes`, `etaMaxMinutes`, `provider` ("Walmart",
or "Instacart" for the paid priority option), `maxItems` (e.g. 20) and `offerExpires`. Typical: Walmart express
"within 60 min" $0 for Walmart+ (regular $8.97); Instacart priority "~111-170 min" $6.00 (regular $14.97). Time
filters always keep express options. Express reservations are held only ~10 minutes and show `kind: "express"`,
`window: "ASAP (express)"`.

Walmart leaves the **currently reserved** option out of its list; the tool adds it back at the top of its day with
`reserved: true` (and `heldUntil`), so a held express option does not look unavailable. Delivery windows are 2 hours; pickup windows are 1 hour.

### `reserve_slot` *(changes the account)*
| Input | Notes |
|---|---|
| `slotId` | from `get_delivery_slots` (ids change; fetch fresh ones) |
| `mode` | pass the mode the slot was listed under if it is not the current one; reserving switches the cart to it |

Returns the cart's `mode`, `store`, and `reservation` with `heldUntil`. **Walmart holds a reservation for about 30
minutes**; it is released if the person does not check out by then. Switching pickup/delivery also drops it.

### `set_fulfillment_mode` *(changes the account)*
`mode`: `pickup` or `delivery`. Returns `changed` and the new state. Drops any reservation.

Example, *"Book delivery tomorrow around 10"*:
1. `get_delivery_slots {"date": "tomorrow", "earliest": "9am", "latest": "1pm"}`
2. pick the `10am-12pm` slot → `reserve_slot {"slotId": "<slotId>"}`
3. Tell the person the window and that it is held until `heldUntil`, so they should check out before then.

---

## Worked scenarios

**Weekly shop from deals:** `get_my_deals` → show `onSale` with savings → on approval `add_to_cart` each → `get_cart`
for the subtotal → `get_delivery_slots {"date": "tomorrow"}` → `reserve_slot` → "Cart is $X with a 10am-12pm window
held until 11:21pm; check out in the app."

**Something went wrong with an order:** `get_orders {"limit": 5}` → `get_order_details` on the order → list items with
status Unavailable / Substitute received / Refunded and the `total`.

**Price check:** `search_products {"query": "..."}` or `get_flyer {"search": "..."}` → compare `price`, `unitPrice`
and `regularPrice`; mention if it is a flyer price valid until `validTo`.

**Is it arriving today?** `track_order {}` → `message` and `window`; if `delayed`, say so.
