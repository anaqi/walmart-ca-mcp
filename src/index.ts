#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { ChallengeError, shutdown } from './browser.js'
import {
  addToCart,
  getCart,
  getMyItems,
  getOrderDetails,
  getOrders,
  getDeliverySlots,
  getFlyer,
  getMyDeals,
  getProductDetails,
  getSavedForLater,
  moveToCart,
  saveForLater,
  removeFromCart,
  reserveSlot,
  setCartQuantity,
  setFulfillmentMode,
  trackOrder,
  searchProducts,
  sessionStatus,
} from './walmart.js'

const server = new McpServer({ name: 'walmart-ca', version: '0.1.0' })

const ok = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] })
const fail = (e: any) => ({
  isError: true,
  content: [{ type: 'text' as const, text: e instanceof ChallengeError ? e.message : `Error: ${e?.message || e}` }],
})
const run = async (fn: () => Promise<unknown>) => {
  try {
    return ok(await fn())
  } catch (e) {
    console.error('[walmart]', e)
    return fail(e)
  }
}

server.registerTool(
  'search_products',
  {
    title: 'Search Walmart.ca',
    description:
      'Search products on Walmart.ca. Returns name, price (CAD), stock, rating, seller (soldBy: Walmart or marketplace, ' +
      'and the seller name), delivery text and date (marketplace items ship slower), ' +
      'delivery estimate, product id, and when signed in how often this account bought it (purchased / timesBought, ' +
      'e.g. "Bought 5+ times" - use it to pick the person\'s usual product from a generic search). Prices are for the store shown in "store". Sponsored results are left out unless asked for.',
    inputSchema: {
      query: z.string().min(1).describe('What to search for'),
      page: z.number().int().min(1).max(25).optional().describe('Results page, starting at 1'),
      limit: z.number().int().min(1).max(48).optional().describe('Maximum items to return (default 20)'),
      includeSponsored: z.boolean().optional().describe('Include sponsored listings (default false)'),
      boughtBeforeFirst: z
        .boolean()
        .optional()
        .describe('Put items this account bought before first, most bought first (default false: Walmart order)'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ query, page, limit, includeSponsored, boughtBeforeFirst }) =>
    run(() => searchProducts(query, { page, limit, includeSponsored, boughtBeforeFirst }))
)

server.registerTool(
  'get_product_details',
  {
    title: 'Walmart.ca product details',
    description:
      'Full details for one Walmart.ca product: price, stock, seller, specifications, description, variants and images. ' +
      'Accepts a product id from search_products or a walmart.ca product URL.',
    inputSchema: { product: z.string().min(1).describe('Product id (e.g. 6000196063044) or walmart.ca/en/ip/... URL') },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ product }) => run(() => getProductDetails(product))
)

server.registerTool(
  'session_status',
  {
    title: 'Walmart.ca session status',
    description:
      'Check that Walmart.ca is reachable, whether the bot check is blocking requests, whether the browser profile ' +
      'is signed in, and which store prices are shown for. Returns no account details.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async () => run(() => sessionStatus())
)

server.registerTool(
  'get_my_items',
  {
    title: 'Walmart.ca My Items',
    description:
      'Products the signed-in account has bought before (Walmart.ca "My Items" / reorder page): current price, ' +
      'unit price, stock and how often bought (e.g. "Bought 5+ times"). Filter by category (as listed in ' +
      '"categories"), by words in the name, or to in-stock items. Use add_to_cart with an item id to reorder.',
    inputSchema: {
      category: z.string().optional().describe('Category tab, e.g. "Grocery" or "Baby" (default All)'),
      search: z.string().optional().describe('Only items whose name contains all of these words'),
      inStockOnly: z.boolean().optional().describe('Leave out out-of-stock items'),
      limit: z.number().int().min(1).max(300).optional().describe('Items to return (default 50)'),
      offset: z.number().int().min(0).optional().describe('Skip this many matching items (for paging)'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async args => run(() => getMyItems(args))
)

server.registerTool(
  'get_orders',
  {
    title: 'Walmart.ca purchase history',
    description:
      'Recent Walmart.ca orders for the signed-in account, newest first: order id, date, total, item count, and per ' +
      'delivery/pickup group the status and item names with quantities. Filter by date ("last-3-months", ' +
      '"last-6-months", "year-0" = this year, "year-1" = last year, ...), "returned", or in-store purchases; the ' +
      'valid ids come back in "filters". Item lists here are as ordered; use get_order_details for what was actually ' +
      'received (unavailable / substituted items), item prices and the order breakdown.',
    inputSchema: {
      limit: z.number().int().min(1).max(100).optional().describe('Orders to return (default 10)'),
      filter: z.string().optional().describe('One filter id from "filters", e.g. "last-3-months" or "year-1"'),
      search: z.string().optional().describe('Search orders by item name'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async args => run(() => getOrders(args))
)

server.registerTool(
  'get_order_details',
  {
    title: 'Walmart.ca order details',
    description:
      'One Walmart.ca order: each item with product id, quantity, price and what happened to it: Received, Received ' +
      '(price adjusted to actual weight), Substitute received, Refunded (no need to return), Unavailable (not charged; ' +
      '"charged": false). Walmart does not say which ordered item a substitute replaced. Also a per-shipment summary ' +
      '("7 items received", "1 unavailable item") and subtotal, savings, fees, tax, tip and total. Payment and address ' +
      'details are not returned.',
    inputSchema: { orderId: z.string().min(1).describe('Order id from get_orders, e.g. 600000123456789') },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ orderId }) => run(() => getOrderDetails(orderId))
)

server.registerTool(
  'track_order',
  {
    title: 'Track a Walmart.ca order',
    description:
      'Live status of an order: status message (e.g. "Arriving by 3:40pm"), step tracker (Placed / Preparing / On the ' +
      'way / Delivered), delivery or pickup window, delay flags, driver/live header when Walmart shows one, carrier ' +
      'tracking for shipped items, and whether the slot can still be changed or the order cancelled. Without orderId, ' +
      'checks the 10 most recent orders and tracks any not yet delivered.',
    inputSchema: { orderId: z.string().optional().describe('Order id from get_orders (default: all orders in progress)') },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ orderId }) => run(() => trackOrder(orderId))
)

server.registerTool(
  'get_cart',
  {
    title: 'Walmart.ca cart',
    description:
      'List the items in the signed-in Walmart.ca cart: product id, name, quantity, price, line total and seller, ' +
      'plus item count, subtotal and fees. Saved-for-later items are not included. Needs a signed-in profile.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async () => run(() => getCart())
)

server.registerTool(
  'add_to_cart',
  {
    title: 'Add to Walmart.ca cart',
    description:
      'Add a product to the signed-in Walmart.ca cart (adds to any quantity already there). Does not check out or ' +
      'place an order. Returns the cart line and the new subtotal. Needs a signed-in profile.',
    inputSchema: {
      product: z.string().min(1).describe('Product id from search_products or a walmart.ca/en/ip/... URL'),
      quantity: z.number().int().min(1).max(12).optional().describe('Units to add (default 1)'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  async ({ product, quantity }) => run(() => addToCart(product, quantity ?? 1))
)

server.registerTool(
  'set_cart_quantity',
  {
    title: 'Set quantity in Walmart.ca cart',
    description:
      'Set an item already in the signed-in cart to an exact quantity (0 removes it). Use add_to_cart for items not ' +
      'yet in the cart. Returns the new line total and cart subtotal.',
    inputSchema: {
      product: z.string().min(1).describe('Product id (as in get_cart) or walmart.ca product URL'),
      quantity: z.number().int().min(0).max(12).describe('New quantity, 0-12'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  },
  async ({ product, quantity }) => run(() => setCartQuantity(product, quantity))
)

server.registerTool(
  'remove_from_cart',
  {
    title: 'Remove from Walmart.ca cart',
    description: 'Remove a product (all units) from the signed-in Walmart.ca cart. Saved-for-later items are not touched.',
    inputSchema: { product: z.string().min(1).describe('Product id (as in get_cart) or walmart.ca product URL') },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  },
  async ({ product }) => run(() => removeFromCart(product))
)

server.registerTool(
  'get_saved_for_later',
  {
    title: 'Walmart.ca Saved for later',
    description: 'Items in the signed-in cart\'s "Saved for later" list: id, name, quantity, price, availability.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async () => run(() => getSavedForLater())
)

server.registerTool(
  'save_for_later',
  {
    title: 'Move a cart item to Saved for later',
    description: 'Move an item from the cart to "Saved for later" (it leaves the cart but stays on the account).',
    inputSchema: { product: z.string().min(1).describe('Product id (as in get_cart) or walmart.ca product URL') },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  async ({ product }) => run(() => saveForLater(product))
)

server.registerTool(
  'move_to_cart',
  {
    title: 'Move a Saved for later item back to the cart',
    description:
      'Move an item from "Saved for later" back into the cart. May return a notice (e.g. the pharmacist message for ' +
      'medication) - pass it on.',
    inputSchema: { product: z.string().min(1).describe('Product id (as in get_saved_for_later) or walmart.ca product URL') },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  async ({ product }) => run(() => moveToCart(product))
)

server.registerTool(
  'get_flyer',
  {
    title: 'Walmart.ca weekly flyer',
    description:
      "Items in the current Walmart.ca flyers for the profile's store: name, brand, flyer price (e.g. \"$2.44\", " +
      '"$3.97/lb", "From $9.97"), regular price, deal (e.g. Rollback), category, details and valid-to date. "id" is ' +
      'the Walmart product id (works with add_to_cart / get_product_details). Defaults to the main weekly flyer; ' +
      'others (Private Brands, Holiday Gifting, ...) are listed in "flyers". Filter by words in the name/description ' +
      'or by category (as listed in "categories"). Cached for an hour.',
    inputSchema: {
      flyer: z.string().optional().describe('Flyer id or name from "flyers" (default: the main weekly flyer)'),
      search: z.string().optional().describe('Only items whose name, brand or description contains all of these words'),
      category: z.string().optional().describe('Only items in this category, e.g. "Produce", "Dairy", "Meat"'),
      limit: z.number().int().min(1).max(300).optional().describe('Items to return (default 50)'),
      offset: z.number().int().min(0).optional().describe('Skip this many matching items'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async args => run(() => getFlyer(args))
)

server.registerTool(
  'get_my_deals',
  {
    title: 'My usual Walmart.ca items on sale',
    description:
      'Cross-check My Items (products the account has bought before) against every current flyer for the store. ' +
      '"onSale": exact matches by product id, with flyer price, regular price, deal and how often bought. ' +
      '"possibleMatches": flyer items that look like a usual item by brand and name (flyer items often cover several ' +
      'products, e.g. "Sealtest 5% or 10% cream") - worth checking. Use add_to_cart with myItem.id to buy.',
    inputSchema: {
      includePossible: z.boolean().optional().describe('Also return likely name matches (default true)'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ includePossible }) => run(() => getMyDeals({ includePossible }))
)

const modeSchema = z.enum(['pickup', 'delivery'])

server.registerTool(
  'get_delivery_slots',
  {
    title: 'Walmart.ca pickup / delivery time slots',
    description:
      'Time slots for the signed-in cart (Walmart lists 7 days; default returns 3 from the first bookable day): per day, each slot window, price (Walmart+ prices shown as $0 ' +
      'with the regular price), kind (scheduled, or express/"now" options when Walmart offers them, usually same day) ' +
      'and slotId. Also the cart\'s current mode, store and reserved slot. mode picks pickup or delivery slots ' +
      '(default: the cart\'s current mode; viewing does not change the cart). The cart must have items.',
    inputSchema: {
      mode: modeSchema.optional().describe('pickup or delivery (default: current)'),
      date: z.string().optional().describe('One day: YYYY-MM-DD, "today" or "tomorrow"'),
      days: z.number().int().min(1).max(7).optional().describe('Without date: how many days from the first bookable day (default 3)'),
      earliest: z.string().optional().describe('Only slots starting at or after this time, e.g. "10am"'),
      latest: z.string().optional().describe('Only slots ending by this time, e.g. "2pm"'),
      availableOnly: z.boolean().optional().describe('Only available slots (default true)'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async args => run(() => getDeliverySlots(args))
)

server.registerTool(
  'reserve_slot',
  {
    title: 'Reserve a Walmart.ca time slot',
    description:
      'Reserve a pickup or delivery time slot for the cart (slotId from get_delivery_slots; pass the same mode). ' +
      'Reserving a slot of the other method also switches the cart to it. Walmart holds a reservation for a limited ' +
      'time (heldUntil); it does not place an order.',
    inputSchema: {
      slotId: z.string().min(1).describe('slotId from get_delivery_slots'),
      mode: modeSchema.optional().describe('The mode the slot was listed under, if not the current one'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  async ({ slotId, mode }) => run(() => reserveSlot(slotId, mode))
)

server.registerTool(
  'set_fulfillment_mode',
  {
    title: 'Switch Walmart.ca cart to pickup or delivery',
    description: 'Switch the signed-in cart between pickup and delivery (without choosing a time). The cart must have items.',
    inputSchema: { mode: modeSchema.describe('pickup or delivery') },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  async ({ mode }) => run(() => setFulfillmentMode(mode))
)

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    await shutdown()
    process.exit(0)
  })
}

await server.connect(new StdioServerTransport())
console.error('[walmart] MCP server ready on stdio')
