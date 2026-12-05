import fs from 'fs'
import path from 'path'
import type { Page } from 'rebrowser-puppeteer-core'
import { BASE_URL, DEBUG_DIR, LANG } from './config.js'
import { ChallengeError, isChallenge, loadNextData, withPage } from './browser.js'

export interface SearchItem {
  id: string
  name: string
  brand: string | null
  price: string | null
  wasPrice: string | null
  unitPrice: string | null
  savings: string | null
  availability: string | null
  rating: number | null
  reviews: number | null
  soldBy: 'Walmart' | 'Marketplace seller'
  seller: string | null
  deliveryDate: string | null
  sponsored: boolean
  purchased: string | null
  timesBought: number | null
  badges: string[]
  delivery: string | null
  url: string
  image: string | null
}

const clean = (s: unknown): string | null => {
  if (typeof s !== 'string') return null
  const t = s.replace(/\s+/g, ' ').trim()
  return t || null
}

const stripHtml = (html: unknown): string | null => {
  const text =
    typeof html === 'string'
      ? html
          .replace(/<li[^>]*>/gi, '\n- ')
          .replace(/<(br|\/p|\/li)[^>]*>/gi, '\n')
          .replace(/<[^>]+>/g, '')
          .replace(/&amp;/g, '&')
          .replace(/&nbsp;/g, ' ')
          .replace(/&#39;|&apos;/g, "'")
          .replace(/&quot;/g, '"')
      : ''
  const lines = text.split('\n').map(l => l.replace(/[ \t]+/g, ' ').trim()).filter(Boolean)
  return lines.length ? lines.join('\n') : null
}

/** "Now $9.97" -> "$9.97" */
const priceText = (s: unknown): string | null => clean(s)?.replace(/^(now|from)\s+/i, '') || null

const absolute = (u: unknown): string | null => (typeof u === 'string' && u ? (u.startsWith('http') ? u : BASE_URL + u) : null)

/** Product id from a Walmart.ca product URL or a bare id. */
export function productIdFrom(input: string): string {
  const s = input.trim()
  const m = s.match(/\/ip\/(?:[^/?#]+\/)?([A-Za-z0-9]+)(?:[/?#]|$)/)
  if (m) return m[1]
  if (/^[A-Za-z0-9]{6,20}$/.test(s)) return s
  throw new Error(`Not a Walmart.ca product id or URL: ${input}`)
}

const allBadges = (it: any): string[] =>
  [...(it.badges?.flags || []), ...(it.badges?.labels || [])].map((b: any) => clean(b?.text)).filter(Boolean) as string[]

function toSearchItem(it: any): SearchItem {
  const p = it.priceInfo || {}
  const id = it.usItemId || it.id
  return {
    id,
    name: clean(it.name) || '',
    brand: clean(it.brand),
    price: priceText(p.linePriceDisplay || p.linePrice || p.itemPrice || p.priceRangeString),
    wasPrice: clean(p.wasPrice),
    unitPrice: clean(p.unitPrice),
    savings: clean(p.savings),
    availability: clean(it.availabilityStatusV2?.display) || clean(it.availabilityStatus),
    rating: typeof it.averageRating === 'number' ? it.averageRating : null,
    reviews: typeof it.numberOfReviews === 'number' ? it.numberOfReviews : null,
    soldBy: it.sellerType === 'INTERNAL' ? 'Walmart' : 'Marketplace seller',
    seller: it.sellerType === 'INTERNAL' ? 'Walmart' : clean(it.sellerName) || clean(it.sellerDisplayName),
    deliveryDate: clean((it.fulfillmentSummary || []).find((f: any) => f?.fulfillment === 'DELIVERY')?.deliveryDate),
    sponsored: !!(it.isSponsoredFlag || it.sponsoredProduct),
    // "Bought 5+ times" is the signed-in account's own purchase count (works beyond My Items' 300-item cap)
    purchased: allBadges(it).find(t => /^bought \d/i.test(t)) || null,
    timesBought: (() => {
      const m = (allBadges(it).find(t => /^bought \d/i.test(t)) || '').match(/(\d+)/)
      return m ? Number(m[1]) : null
    })(),
    badges: allBadges(it).filter(t => !/^bought \d/i.test(t)),
    delivery:
      clean(
        (it.fulfillmentBadgeGroups || [])
          .map((g: any) => `${g?.text || ''}${g?.slaText || ''}`)
          .join(' | ')
      ) || null,
    url: absolute(it.canonicalUrl) || `${BASE_URL}/${LANG}/ip/${id}`,
    image: clean(it.imageInfo?.thumbnailUrl),
  }
}

export async function searchProducts(
  query: string,
  opts: { page?: number; limit?: number; includeSponsored?: boolean; boughtBeforeFirst?: boolean } = {}
) {
  const pageNo = Math.max(1, Math.floor(opts.page ?? 1))
  const limit = Math.min(48, Math.max(1, Math.floor(opts.limit ?? 20)))
  const url = `${BASE_URL}/${LANG}/search?q=${encodeURIComponent(query)}${pageNo > 1 ? `&page=${pageNo}` : ''}`
  return withPage(async page => {
    const data = await loadNextData(page, url)
    const sr = data?.props?.pageProps?.initialData?.searchResult
    if (!sr) throw new Error('Search results not found on the page (the page layout may have changed)')
    let items: SearchItem[] = (sr.itemStacks || [])
      .flatMap((s: any) => s?.items || [])
      .filter((it: any) => it?.__typename === 'Product' && (it.usItemId || it.id))
      .map(toSearchItem)
    if (!opts.includeSponsored) items = items.filter(i => !i.sponsored)
    // stable sort: previously bought items first, most bought first; the rest keep Walmart's order
    if (opts.boughtBeforeFirst) items = items.map((x, i) => ({ x, i })).sort((a, b) => (b.x.timesBought ?? 0) - (a.x.timesBought ?? 0) || a.i - b.i).map(o => o.x)
    return {
      query,
      page: pageNo,
      totalPages: sr.paginationV2?.maxPage ?? null,
      totalResults: sr.aggregatedCount ?? null,
      store: await storeLabel(page),
      items: items.slice(0, limit),
    }
  })
}

export async function getProductDetails(idOrUrl: string) {
  const id = productIdFrom(idOrUrl)
  return withPage(async page => {
    const data = await loadNextData(page, `${BASE_URL}/${LANG}/ip/${id}`)
    const d = data?.props?.pageProps?.initialData?.data
    const p = d?.product
    if (!p) throw new Error(`Product ${id} not found (it may be unavailable, or the page layout changed)`)
    const price = p.priceInfo || {}
    const idml = d.idml || {}
    return {
      id: p.usItemId || id,
      name: clean(p.name),
      brand: clean(p.brand),
      model: clean(p.model),
      upc: clean(p.upc),
      price: clean(price.currentPrice?.priceString),
      priceValue: typeof price.currentPrice?.price === 'number' ? price.currentPrice.price : null,
      currency: clean(price.currentPrice?.currencyUnit) || 'CAD',
      wasPrice: clean(price.wasPrice?.priceString),
      unitPrice: clean(price.unitPrice?.priceString),
      availability: clean(p.availabilityStatusV2?.display) || clean(p.availabilityStatus),
      rating: typeof p.averageRating === 'number' ? p.averageRating : null,
      reviews: typeof p.numberOfReviews === 'number' ? p.numberOfReviews : null,
      soldBy: clean(p.sellerDisplayName) || clean(p.sellerName),
      category: (p.category?.path || []).map((c: any) => clean(c?.name)).filter((n: any) => n && n !== 'Root'),
      highlights: stripHtml(p.shortDescription),
      description: stripHtml(idml.longDescription)?.slice(0, 4000) || null,
      specifications: (idml.specifications || [])
        .map((s: any) => ({ name: clean(s?.name), value: clean(s?.value) }))
        .filter((s: any) => s.name && s.value),
      variants: (p.variantCriteria || []).map((v: any) => ({
        name: clean(v?.name),
        options: (v?.variantList || []).map((o: any) => ({
          name: clean(o?.name),
          available: o?.availabilityStatus === 'AVAILABLE',
          selected: !!o?.selected,
          productIds: o?.products || [],
        })),
      })),
      images: (p.imageInfo?.allImages || []).map((i: any) => i?.url).filter(Boolean).slice(0, 8),
      url: absolute(p.canonicalUrl) || `${BASE_URL}/${LANG}/ip/${id}`,
      store: await storeLabel(page),
    }
  })
}

/** The store / postal code the prices are for, as shown in the page header. */
async function storeLabel(page: Page): Promise<string | null> {
  return page
    .evaluate(() => {
      const el = [...document.querySelectorAll('button')].find(b => /how do you want your items|pickup|delivery to/i.test(b.innerText))
      const lines = (el?.innerText || '').split('\n').map(s => s.trim()).filter(Boolean)
      return lines.length > 1 ? lines.slice(1).join(' ') : null
    })
    .catch(() => null)
}

/** Whether the browser profile is signed in to a Walmart.ca account. Never returns account details. */
export async function sessionStatus() {
  return withPage(async page => {
    await page.goto(`${BASE_URL}/${LANG}`, { waitUntil: 'domcontentloaded' })
    await new Promise(r => setTimeout(r, 3000))
    if (await isChallenge(page)) return { reachable: true, challenged: true, signedIn: null as boolean | null, store: null }
    const account = await page.evaluate(() => {
      const el = [...document.querySelectorAll('button, a')].find(e => /account/i.test((e as HTMLElement).innerText || ''))
      return ((el as HTMLElement | undefined)?.innerText || '').replace(/\s+/g, ' ').trim()
    })
    return {
      reachable: true,
      challenged: false,
      signedIn: account ? !/sign in/i.test(account) : null,
      store: await storeLabel(page),
    }
  })
}

// ---------------------------------------------------------------------------------------------------------------
// Cart. The cart page loads its data with a getCart GraphQL call; add/remove go through the site's own buttons,
// which send an updateItems mutation. Driving the real buttons keeps requests identical to a person's.

const norm = (s: unknown) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '')
const isUpdateItems = (r: { url(): string; request(): { method(): string } }) =>
  /\/graphql\/updateItems\//.test(r.url()) && r.request().method() === 'POST'

export interface CartLine {
  id: string
  name: string
  quantity: number
  price: string | null
  lineTotal: string | null
  soldBy: string | null
  maxQuantity: number | null
  url: string
}

function toCart(cart: any) {
  const lines: CartLine[] = (cart?.lineItems || []).map((li: any) => ({
    id: li.product?.usItemId || li.product?.id,
    name: norm(li.product?.name),
    quantity: li.quantity,
    price: clean(li.priceInfo?.itemPrice?.displayValue),
    lineTotal: clean(li.priceInfo?.linePrice?.displayValue),
    soldBy: clean(li.product?.sellerDisplayName),
    maxQuantity: typeof li.availableQty === 'number' ? li.availableQty : null,
    url: `${BASE_URL}/${LANG}/ip/${li.product?.usItemId || li.product?.id}`,
  }))
  const pd = cart?.priceDetails || {}
  return {
    itemCount: lines.reduce((n, l) => n + (l.quantity || 0), 0),
    subtotal: clean(pd.subTotal?.displayValue),
    fees: (pd.fees || []).map((f: any) => ({ label: clean(f?.label), amount: clean(f?.displayValue) })),
    taxes: clean(pd.taxTotal?.displayValue),
    items: lines,
  }
}

async function loadCart(page: Page) {
  const res = page.waitForResponse(r => /\/graphql\/getCart\//.test(r.url()), { timeout: 30000 })
  await page.goto(`${BASE_URL}/${LANG}/cart`, { waitUntil: 'domcontentloaded' })
  let body: any
  try {
    body = await (await res).json()
  } catch {
    if (await isChallenge(page)) throw new ChallengeError(page.url())
    throw new Error('Could not read the cart (no cart data loaded)')
  }
  if (!body?.data?.cart) throw new Error(`Could not read the cart: ${JSON.stringify(body?.errors || body).slice(0, 300)}`)
  await new Promise(r => setTimeout(r, 1500)) // let the page render its buttons
  // When the cart is adding to an order already placed, its items sit in a collapsed "see details" section that
  // hides their Remove / Save for later / quantity buttons. Open it.
  const opened = await page
    .evaluate(() => {
      const t = [...document.querySelectorAll('button[aria-expanded="false"]')].find(
        x => (x as HTMLElement).offsetParent && (x.getAttribute('aria-label') || '').trim().toLowerCase() === 'see details'
      ) as HTMLButtonElement | undefined
      t?.click()
      return !!t
    })
    .catch(() => false)
  if (opened) await new Promise(r => setTimeout(r, 1500))
  return body.data.cart
}

/**
 * Open order being added to ("1 hour 45 mins left to add to your order", "Arrives today, 6pm-8pm"). While that
 * window is open, new cart items join that order (button "Add items to today's order") and there is no time picker.
 */
async function openOrderInfo(page: Page): Promise<{ editableFor: string; arrives: string | null } | null> {
  return page
    .evaluate(() => {
      const t = (document.querySelector('main') as HTMLElement | null)?.innerText || document.body.innerText
      const left = t.match(/([^\n]*?) left to add to your order/i)
      if (!left) return null
      const arrives = t.match(/Arrives ([^\n]+)/i)
      return { editableFor: left[1].trim(), arrives: arrives ? arrives[1].trim() : null }
    })
    .catch(() => null)
}

async function signedInOrThrow(page: Page) {
  const account = await page.evaluate(() => {
    const el = [...document.querySelectorAll('button, a')].find(e => /account/i.test((e as HTMLElement).innerText || ''))
    return ((el as HTMLElement | undefined)?.innerText || '').replace(/\s+/g, ' ').trim()
  })
  if (/sign in/i.test(account)) throw new Error('The browser profile is not signed in to Walmart.ca. Sign in first (login mode).')
}

/** Click a button and wait for the cart mutation it triggers. Throws if the site reports errors. */
/**
 * Look for a confirmation pop-up Walmart shows before some items go in the cart (e.g. medication: "Need to talk to a
 * pharmacist? ... Cancel / Add to cart"). The cookie banner is ignored. Returns the dialog text and whether it has its
 * own "Add to cart" button.
 */
async function cartDialog(page: Page): Promise<{ text: string; canConfirm: boolean } | null> {
  return page
    .evaluate(() => {
      const dialogs = [...document.querySelectorAll('[role=dialog], [aria-modal=true]')].filter(
        d => (d as HTMLElement).offsetParent && !/your data, your choice/i.test((d as HTMLElement).innerText)
      ) as HTMLElement[]
      const d = dialogs.find(x => x.querySelector('button'))
      if (!d) return null
      const confirm = [...d.querySelectorAll('button')].some(b => (b as HTMLElement).offsetParent && /^\s*add to cart\s*$/i.test(b.innerText))
      return { text: d.innerText.replace(/\s+/g, ' ').trim().slice(0, 400), canConfirm: confirm }
    })
    .catch(() => null)
}

async function confirmCartDialog(page: Page) {
  return page.evaluate(() => {
    const dialogs = [...document.querySelectorAll('[role=dialog], [aria-modal=true]')].filter(
      d => (d as HTMLElement).offsetParent && !/your data, your choice/i.test((d as HTMLElement).innerText)
    )
    for (const d of dialogs) {
      const b = [...d.querySelectorAll('button')].find(x => (x as HTMLElement).offsetParent && /^\s*add to cart\s*$/i.test(x.innerText)) as
        | HTMLButtonElement
        | undefined
      if (b && !b.disabled) {
        b.click()
        return true
      }
    }
    return false
  })
}

/**
 * Click a button and wait for the cart mutation it triggers. Throws if the site reports errors. If Walmart shows a
 * confirmation pop-up with its own "Add to cart" (medication notice), confirm it and return its text as a notice; any
 * other pop-up is reported as an error with its text instead of timing out.
 */
async function clickAndWaitForUpdate(
  page: Page,
  click: () => Promise<boolean>,
  what: string,
  isTarget: (r: any) => boolean = isUpdateItems
): Promise<string | null> {
  const res = page.waitForResponse(isTarget, { timeout: 30000 })
  if (!(await click())) {
    res.catch(() => {})
    throw new Error(`Could not find the ${what} button`)
  }
  let notice: string | null = null
  let settled = false
  res.then(() => (settled = true), () => (settled = true))
  const started = Date.now()
  while (!settled && Date.now() - started < 30000) {
    await new Promise(r => setTimeout(r, 700))
    if (settled) break
    const dlg = await cartDialog(page)
    if (!dlg) continue
    if (dlg.canConfirm && !notice) {
      notice = dlg.text.replace(/\s*Cancel\s+Add to cart\s*$/i, '')
      await confirmCartDialog(page)
    } else if (!dlg.canConfirm && Date.now() - started > 4000) {
      res.catch(() => {})
      throw new Error(`Walmart.ca asked for something before adding the item: "${dlg.text}"`)
    }
  }
  const body: any = await (await res).json().catch(() => null)
  if (body?.errors?.length) throw new Error(`Walmart.ca rejected the change: ${norm(body.errors[0]?.message) || 'unknown error'}`)
  await new Promise(r => setTimeout(r, 800 + Math.random() * 700))
  return notice
}

export async function getCart() {
  return withPage(async page => {
    const cart = await loadCart(page)
    await signedInOrThrow(page)
    const openOrder = await openOrderInfo(page)
    return {
      ...toCart(cart),
      fulfillment: toFulfillment(cart),
      ...(openOrder
        ? {
            openOrder: {
              ...openOrder,
              note: "Cart items are being added to an order already placed. They only join it if the person confirms 'Add items to today's order' at checkout; there is no separate time slot.",
            },
          }
        : {}),
    }
  })
}

export async function addToCart(idOrUrl: string, quantity = 1) {
  const id = productIdFrom(idOrUrl)
  const qty = Math.min(12, Math.max(1, Math.floor(quantity)))
  return withPage(async page => {
    const data = await loadNextData(page, `${BASE_URL}/${LANG}/ip/${id}`)
    await signedInOrThrow(page)
    const product = data?.props?.pageProps?.initialData?.data?.product
    if (!product) throw new Error(`Product ${id} not found`)
    const name = norm(product.name)
    await new Promise(r => setTimeout(r, 1000))

    let clicks = qty
    const notices: string[] = []
    const added = await page.evaluate(() => !!document.querySelector('button[data-automation-id="atc"]'))
    if (added) {
      const n = await clickAndWaitForUpdate(
        page,
        () =>
          page.evaluate(() => {
            const b = document.querySelector('button[data-automation-id="atc"]') as HTMLButtonElement | null
            if (!b || b.disabled) return false
            b.click()
            return true
          }),
        'Add to cart'
      )
      if (n) notices.push(n)
      clicks--
    }
    // Further units (or the item was already in the cart): the product's own "Increase quantity" button.
    for (let i = 0; i < clicks; i++) {
      const n = await clickAndWaitForUpdate(
        page,
        () =>
          page.evaluate((name: string) => {
            const b = [...document.querySelectorAll('button')].find(x => {
              const label = (x.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim()
              return label.startsWith(`Increase quantity ${name}`)
            }) as HTMLButtonElement | undefined
            if (!b || b.disabled) return false
            b.click()
            return true
          }, name),
        added || i > 0 ? 'Increase quantity' : 'Add to cart (the item may be out of stock or not sold online)'
      )
      if (n && !notices.includes(n)) notices.push(n)
    }

    const cart = toCart(await loadCart(page))
    const line = cart.items.find(l => l.id === (product.usItemId || id))
    if (!line) throw new Error('The item did not appear in the cart')
    return {
      added: name,
      quantityInCart: line.quantity,
      line,
      cart: { itemCount: cart.itemCount, subtotal: cart.subtotal },
      ...(notices.length ? { notice: notices.join(' | ') } : {}),
    }
  })
}

export async function removeFromCart(idOrUrl: string) {
  const id = productIdFrom(idOrUrl)
  return withPage(async page => {
    const before = toCart(await loadCart(page))
    await signedInOrThrow(page)
    const line = before.items.find(l => l.id === id)
    if (!line) throw new Error(`Product ${id} is not in the cart`)
    // Cart lines are labelled "Remove <name>"; saved-for-later ones "Remove: <name>", which must not match.
    await clickAndWaitForUpdate(
      page,
      () =>
        page.evaluate((name: string) => {
          const b = [...document.querySelectorAll('button')].find(
            x => (x.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim() === `Remove ${name}`
          ) as HTMLButtonElement | undefined
          b?.click()
          return !!b
        }, line.name),
      'Remove'
    )
    const after = toCart(await loadCart(page))
    if (after.items.some(l => l.id === id)) throw new Error('The item is still in the cart after removing it')
    return { removed: line.name, cart: { itemCount: after.itemCount, subtotal: after.subtotal } }
  })
}

// ---------------------------------------------------------------------------------------------------------------
// My Items (/en/my-items): products the account has bought before, server-rendered into __NEXT_DATA__ (all of them,
// up to the site's batch of 300). Category tabs are the ?filter=<name> query parameter.

export interface MyItem {
  id: string
  name: string
  price: string | null
  wasPrice: string | null
  unitPrice: string | null
  priceNote: string | null
  availability: string | null
  inStock: boolean
  purchased: string | null
  soldBy: string | null
  url: string
  image: string | null
}

function toMyItem(p: any): MyItem {
  const pi = p.priceInfo || {}
  const id = p.usItemId || p.id
  const path = typeof p.canonicalUrl === 'string' ? p.canonicalUrl.split('?')[0] : ''
  return {
    id,
    name: norm(p.name),
    price: priceText(pi.currentPrice?.priceString),
    wasPrice: clean(pi.wasPrice?.priceString),
    unitPrice: clean(pi.unitPrice?.priceString),
    priceNote: pi.priceDisplayCodes?.finalCostByWeight ? 'average price; final cost by weight' : null,
    availability: clean(p.availabilityMessage) || (p.availabilityStatus === 'IN_STOCK' ? 'In stock' : clean(p.availabilityStatus)),
    inStock: p.availabilityStatus === 'IN_STOCK',
    purchased: (p.badges?.labels || []).map((l: any) => clean(l?.text)).find((t: any) => t && /bought/i.test(t)) || null,
    soldBy: clean(p.sellerName),
    url: path ? absolute(path)! : `${BASE_URL}/${LANG}/ip/${id}`,
    image: clean(p.imageInfo?.thumbnailUrl),
  }
}

export async function getMyItems(
  opts: { category?: string; search?: string; inStockOnly?: boolean; limit?: number; offset?: number } = {}
) {
  const limit = Math.min(300, Math.max(1, Math.floor(opts.limit ?? 50)))
  const offset = Math.max(0, Math.floor(opts.offset ?? 0))
  let category = opts.category && !/^all$/i.test(opts.category.trim()) ? opts.category.trim() : ''
  const url = `${BASE_URL}/${LANG}/my-items${category ? `?filter=${encodeURIComponent(category)}` : ''}`
  const gridOf = (data: any) =>
    ((data?.props?.pageProps?.initialData?.data?.contentLayout?.modules || []) as any[]).find(m => m?.configs?.productGridResponse)
      ?.configs
  return withPage(async page => {
    let grid = gridOf(await loadNextData(page, url))
    await signedInOrThrow(page)
    if (!grid) grid = gridOf(await loadNextData(page, url)) // occasionally the first render has no grid
    if (!grid && category) {
      // An unknown or wrongly-cased ?filter= value renders no grid. Look up the exact name on the unfiltered page.
      const all = gridOf(await loadNextData(page, `${BASE_URL}/${LANG}/my-items`))
      const names: string[] = (all?.filter?.filterList || []).map((f: any) => clean(f?.name)).filter(Boolean)
      const exact = names.find(n => n.toLowerCase() === category.toLowerCase())
      if (names.length && !exact) throw new Error(`Unknown category "${category}". Available: ${names.join(', ')}`)
      if (exact) {
        category = exact
        grid = gridOf(await loadNextData(page, `${BASE_URL}/${LANG}/my-items?filter=${encodeURIComponent(exact)}`))
      }
    }
    if (!grid) throw new Error('My Items not found on the page (the page layout may have changed)')
    const categories = (grid.filter?.filterList || []).map((f: any) => ({ name: clean(f?.name), count: Number(f?.count) || 0 }))
    let items: MyItem[] = (grid.productGridResponse || []).flatMap((g: any) => g?.products || []).map(toMyItem)
    if (opts.inStockOnly) items = items.filter(i => i.inStock)
    if (opts.search) {
      const words = opts.search.toLowerCase().split(/\s+/).filter(Boolean)
      items = items.filter(i => words.every(w => i.name.toLowerCase().includes(w)))
    }
    return {
      category: category || 'All',
      categories,
      matching: items.length,
      offset,
      returned: Math.min(limit, Math.max(0, items.length - offset)),
      items: items.slice(offset, offset + limit),
    }
  })
}

// ---------------------------------------------------------------------------------------------------------------
// Purchase history. /en/orders loads a PurchaseHistoryV3 GraphQL query (5 orders per page, cursor paging, filter ids
// such as "last-3-months", "year-1", "returned"). We let the page make its first call, then repeat that same request
// from inside the page with a different cursor / filter, exactly as the "Next page" button does.
// Order details come from the getOrder query on /en/orders/<id>. Payment and address fields are never returned.

const isPurchaseHistory = (u: string) => /\/graphql\/PurchaseHistoryV3\//.test(u)

function toOrderSummary(o: any) {
  const groups: any[] = o?.groups || []
  return {
    orderId: o?.id,
    date: clean(o?.orderDate),
    title: clean(o?.title),
    inStore: !!o?.isInStore,
    total: clean(o?.priceDetails?.orderTotal?.displayValue),
    itemCount: o?.itemCount ?? null,
    fulfillment: groups.map(g => ({
      type: clean(g?.deliveryMessage),
      status: clean(g?.status?.statusType),
      statusText: clean((g?.status?.message?.parts || []).map((p: any) => p?.text || '').join('')),
      items: (g?.items || []).map((i: any) => ({ name: norm(i?.name), quantity: i?.quantity ?? null, unavailable: !!i?.isUnavailable })),
    })),
  }
}

export async function getOrders(opts: { limit?: number; filter?: string; search?: string } = {}) {
  const limit = Math.min(100, Math.max(1, Math.floor(opts.limit ?? 10)))
  return withPage(async page => {
    const first = page.waitForRequest(r => isPurchaseHistory(r.url()), { timeout: 30000 })
    const firstRes = page.waitForResponse(r => isPurchaseHistory(r.url()), { timeout: 30000 })
    await page.goto(`${BASE_URL}/${LANG}/orders`, { waitUntil: 'domcontentloaded' })
    let req, body: any
    try {
      req = await first
      body = await (await firstRes).json()
    } catch {
      if (await isChallenge(page)) throw new ChallengeError(page.url())
      await signedInOrThrow(page)
      throw new Error('Purchase history did not load')
    }
    const base = new URL(req.url())
    const vars = JSON.parse(base.searchParams.get('variables') || '{}')
    const headers = Object.fromEntries(
      Object.entries(req.headers()).filter(([k]) => !/^(cookie|host|content-length|accept-encoding|connection|referer|origin)$/i.test(k) && !k.startsWith(':'))
    )
    const ph0 = body?.data?.purchaseHistory
    if (!ph0) throw new Error(`Purchase history not returned: ${JSON.stringify(body?.errors || body).slice(0, 300)}`)
    const filters = (ph0.filterGroups || []).flatMap((g: any) => [
      ...(g?.singleChoiceFilters || []).map((f: any) => ({ id: f.id, label: clean(f.label), group: clean(g.label) })),
      ...(g?.toggleFilter ? [{ id: g.toggleFilter.id, label: clean(g.toggleFilter.label), group: clean(g.label) }] : []),
    ])
    if (opts.filter && !filters.some((f: any) => f.id === opts.filter))
      throw new Error(`Unknown filter "${opts.filter}". Available: ${filters.map((f: any) => `${f.id} (${f.label})`).join(', ')}`)

    const fetchPage = async (cursor: string) => {
      const v = JSON.parse(JSON.stringify(vars))
      v.input = { ...v.input, cursor, filterIds: opts.filter ? [opts.filter] : [], search: opts.search || '' }
      base.searchParams.set('variables', JSON.stringify(v))
      const res = await page.evaluate(
        async (url: string, headers: Record<string, string>) => {
          const r = await fetch(url, { headers, credentials: 'include' })
          return { status: r.status, text: await r.text() }
        },
        base.toString(),
        headers
      )
      if (res.status !== 200) throw new Error(`Purchase history request failed (HTTP ${res.status})`)
      const json = JSON.parse(res.text)
      if (!json?.data?.purchaseHistory) throw new Error(`Purchase history not returned: ${JSON.stringify(json?.errors || json).slice(0, 300)}`)
      return json.data.purchaseHistory
    }

    const orders: any[] = []
    let ph = opts.filter || opts.search ? await fetchPage('') : ph0
    for (;;) {
      orders.push(...(ph.orders || []))
      const next = ph.pageInfo?.nextPageCursor
      if (orders.length >= limit || !next) break
      await new Promise(r => setTimeout(r, 600 + Math.random() * 600))
      ph = await fetchPage(next)
    }
    return {
      filter: opts.filter || null,
      search: opts.search || null,
      returned: Math.min(limit, orders.length),
      more: orders.length > limit || !!ph.pageInfo?.nextPageCursor,
      filters,
      orders: orders.slice(0, limit).map(toOrderSummary),
    }
  })
}

// Items of one order group. Completed orders split items into sub-groups ("7 items received", "1 unavailable item")
// with categories (Shopped, Weight-adjusted, Unavailable, Substituted, ...). The flat group.items list mixes them,
// so an unavailable item would look bought: use the sub-groups when present.
const ITEM_STATUS: Record<string, string> = {
  REGULAR: 'Received',
  WEIGHT_ADJUSTED: 'Received (price adjusted to actual weight)',
  SUBSTITUTED: 'Substitute received',
  RETURNED: 'Refunded (no need to return)',
  UNAVAILABLE: 'Unavailable (not charged)',
}
const NOT_CHARGED = /UNAVAILABLE|CANCEL|NIL_PICK|OUT_OF_STOCK/i
function orderItems(g: any) {
  const toItem = (i: any, cat?: any) => {
    const type = clean(cat?.type)
    const subStatus = clean(i?.substitutionInfo?.substitutionStatus)
    return {
      id: i?.productInfo?.usItemId || null,
      name: norm(i?.productInfo?.name),
      quantity: i?.quantity ?? null,
      status: type ? ITEM_STATUS[type] || clean(cat?.name) || type : 'Ordered',
      statusType: type || null,
      charged: type ? !NOT_CHARGED.test(type) : true,
      ...(type === 'RETURNED' ? { refunded: true } : {}),
      ...(subStatus ? { substitution: subStatus.toLowerCase() } : {}),
      weight: i?.requestedWeight ? norm(`${i.requestedWeight.value ?? ''} ${i.requestedWeight.unitOfMeasure ?? ''}`) || null : null,
      lineTotal: clean(i?.priceInfo?.linePrice?.displayValue),
      url: i?.productInfo?.usItemId ? `${BASE_URL}/${LANG}/ip/${i.productInfo.usItemId}` : null,
    }
  }
  const fromSub = (g?.subGroups || []).flatMap((sg: any) =>
    (sg?.categories || []).flatMap((c: any) => (c?.items || []).map((i: any) => toItem(i, c)))
  )
  return fromSub.length ? fromSub : (g?.items || []).map((i: any) => toItem(i))
}

export async function getOrderDetails(orderId: string) {
  const id = (orderId.match(/\d{10,}/) || [])[0]
  if (!id) throw new Error(`Not a Walmart.ca order id: ${orderId}`)
  return withPage(async page => {
    const res = page.waitForResponse(r => /\/graphql\/getOrder\//.test(r.url()), { timeout: 30000 })
    await page.goto(`${BASE_URL}/${LANG}/orders/${id}`, { waitUntil: 'domcontentloaded' })
    let body: any
    try {
      body = await (await res).json()
    } catch {
      if (await isChallenge(page)) throw new ChallengeError(page.url())
      await signedInOrThrow(page)
      throw new Error(`Order ${id} did not load`)
    }
    const o = body?.data?.order
    if (!o) throw new Error(`Order ${id} not found: ${JSON.stringify(body?.errors || '').slice(0, 300)}`)
    const pd = o.priceDetails || {}
    const row = (x: any) => (x ? { label: clean(x.label), amount: clean(x.displayValue) } : null)
    const groups: any[] = o.groups_2101 || o.groups || []
    return {
      orderId: o.id,
      date: clean(o.orderDate),
      title: clean(o.title),
      itemCount: o.itemCount ?? null,
      shipments: groups.map(g => ({
        type: clean(g?.deliveryMessage),
        status: clean(g?.status?.statusType),
        deliveryDate: clean(g?.deliveryDate),
        summary: (g?.subGroups || []).map((sg: any) => clean(sg?.title)).filter(Boolean),
        items: orderItems(g),
      })),
      subtotal: clean(pd.subTotal?.displayValue),
      savings: clean(pd.savings?.displayValue),
      fees: (pd.fees || []).map(row),
      tax: clean(pd.taxTotal?.displayValue),
      tip: clean(pd.driverTip?.displayValue),
      total: clean(pd.grandTotal?.displayValue),
    }
  })
}

// ---------------------------------------------------------------------------------------------------------------
// Pickup / delivery and time slots (cart page). The "Reserve a time" panel loads a getSlots query (7 days); each
// slot's radio is labelled for="slotradio-<slot id>", day circles are labelled "Saturday 12/5", and "Reserve" sends
// reserveSlotMutation. The cart-level Pickup / Delivery cards send updateFulfillmentOption.
// Store names are returned; the customer's address is not.

export type Mode = 'pickup' | 'delivery'
const modeOf = (s: unknown): Mode | null => (/pickup/i.test(String(s)) ? 'pickup' : /deliver/i.test(String(s)) ? 'delivery' : null)
const isGetSlots = (u: string) => /\/graphql\/getSlots\//.test(u)
const isShortcut = (u: string) => /CART_SHORTCUT/.test(decodeURIComponent(u))
/** "2026-12-05T11:00:00-05:00" -> "11am" (Walmart sends store-local times). */
const timeFmt = (iso: string | null) => {
  const m = typeof iso === 'string' ? iso.match(/T(\d{2}):(\d{2})/) : null
  if (!m) return null
  const h = Number(m[1])
  return `${h % 12 || 12}${m[2] === '00' ? '' : ':' + m[2]}${h < 12 ? 'am' : 'pm'}`
}

function toReservation(f: any) {
  const r = f?.reservation
  if (!r?.reservedSlot) return null
  const s = r.reservedSlot
  // Express (ASAP) reservations carry placeholder start/end times that are not a real window
  const express =
    /express/i.test(`${s.__typename} ${s.fulfillmentType}`) || (s.startTime && s.endTime && Date.parse(s.endTime) < Date.parse(s.startTime))
  return {
    slotId: s.id,
    mode: modeOf(s.fulfillmentOption || s.fulfillmentType),
    kind: express ? 'express' : 'scheduled',
    start: express ? null : s.startTime,
    end: express ? null : s.endTime,
    window: express ? 'ASAP (express)' : `${timeFmt(s.startTime)}-${timeFmt(s.endTime)}`,
    price: clean(s.price?.total?.displayValue),
    heldUntil: clean(r.expiryTime),
    expired: !!r.expired,
  }
}

export function toFulfillment(cart: any) {
  const f = cart?.fulfillment || {}
  return {
    mode: modeOf(f.intent),
    store: clean(f.accessPoint?.displayName),
    reservation: toReservation(f),
  }
}

function toSlots(slots: any) {
  const ap = (slots?.accessPoints || [])[0] || {}
  return {
    mode: modeOf(ap.fulfillmentType || ap.cartFulfillmentOption),
    store: clean(ap.displayName),
    reservedSlotId: slots?.selectedSlotId || null,
    days: (slots?.slotDays || []).map((d: any) => ({
      date: d.day,
      available: !!d.hasAvailableSlots,
      slots: (d.eachDaySlots || []).map((s: any) => {
        // Same-day express options ("DynamicExpressSlot") have no start/end, only an ETA in minutes
        const express = /express/i.test(`${s.__typename} ${s.serviceType} ${s.fulfillmentType}`)
        const minM = typeof s.minimumSla === 'number' ? s.minimumSla : null
        const maxM = typeof s.slaInMins === 'number' ? s.slaInMins : null
        const eta =
          clean(s.sla?.displayValue) ||
          (maxM != null ? (minM != null && minM < maxM ? `${minM}-${maxM} min` : `within ${maxM} min`) : null)
        return {
          slotId: s.id,
          window: s.startTime && s.endTime ? `${timeFmt(s.startTime)}-${timeFmt(s.endTime)}` : express && eta ? `ASAP (${eta})` : null,
          start: s.startTime || null,
          end: s.endTime || null,
          available: !!s.available,
          kind: clean(s.slotIndicator) || (express ? 'express' : 'scheduled'),
          price: clean(s.price?.total?.displayValue),
          regularPrice: clean(s.price?.originaltotal?.displayValue || s.price?.baseFee?.displayValue),
          expressFee: clean(s.price?.expressFee?.displayValue),
          ...(express
            ? {
                eta,
                etaMinMinutes: minM,
                etaMaxMinutes: maxM,
                provider: clean(s.serviceProvider?.name) || 'Walmart',
                maxItems: typeof s.maxItemAllowed === 'number' ? s.maxItemAllowed : null,
                offerExpires: clean(s.slotExpiryTime),
              }
            : {}),
        }
      }),
    })),
  }
}

const cartEmpty = (cart: any) => !(cart?.lineItems || []).length

/** Open the cart and its "Reserve a time" panel; returns the panel's full getSlots data. */
async function openSlotPanel(page: Page) {
  const cart = await loadCart(page)
  await signedInOrThrow(page)
  const slotsRes = page.waitForResponse(r => isGetSlots(r.url()) && !isShortcut(r.url()), { timeout: 20000 })
  const opened = await page.evaluate(() => {
    // The opener's label depends on the cart state: "View all slots" (slot shortcuts shown), "Change delivery method
    // or slot" (a slot is reserved) or "Reserve a time" (no reservation / reservation expired).
    const labels = ['View all slots', 'Change delivery method or slot', 'Reserve a time']
    const b = [...document.querySelectorAll('button')].find(
      x => (x as HTMLElement).offsetParent && labels.includes((x.getAttribute('aria-label') || x.innerText || '').trim())
    ) as HTMLButtonElement | undefined
    b?.click()
    return !!b
  })
  if (!opened) {
    slotsRes.catch(() => {})
    if (cartEmpty(cart)) throw new Error('The cart is empty: Walmart only shows pickup/delivery times for a cart with items')
    const oo = await openOrderInfo(page)
    if (oo)
      throw new Error(
        `There is an order already placed that can still take items (${oo.editableFor} left` +
          `${oo.arrives ? `, arrives ${oo.arrives}` : ''}). Cart items join that order and its delivery window, so ` +
          'Walmart shows no time slots until it closes or a new order is started.'
      )
    throw new Error('Could not open the time-slot panel (the cart page layout may have changed)')
  }
  const body: any = await (await slotsRes).json()
  if (!body?.data?.slots) throw new Error(`Time slots not returned: ${JSON.stringify(body?.errors || body).slice(0, 300)}`)
  await new Promise(r => setTimeout(r, 1200))
  return { cart, slots: body.data.slots }
}

/** Switch the panel's Pickup / Delivery tab (only changes which slots are shown) and return that mode's slots. */
async function panelMode(page: Page, current: any, mode: Mode) {
  if (modeOf(((current?.accessPoints || [])[0] || {}).fulfillmentType) === mode) return current
  const res = page.waitForResponse(r => isGetSlots(r.url()) && !isShortcut(r.url()), { timeout: 20000 })
  const clicked = await page.evaluate((mode: string) => {
    const b = [...document.querySelectorAll('button')].find(x => {
      // Panel tabs are labelled "Pickup" / "Delivery from store" (+ ", selected"); the cart cards and the section
      // heading ("pickup, All items available", "Pickup and delivery options heading") must not match.
      const a = (x.getAttribute('aria-label') || '').toLowerCase().trim()
      const rx = mode === 'pickup' ? /^pickup(, selected)?$/ : /^delivery( from store)?(, selected)?$/
      return !!x.offsetParent && rx.test(a)
    }) as HTMLButtonElement | undefined
    b?.click()
    return !!b
  }, mode)
  if (!clicked) {
    res.catch(() => {})
    throw new Error(`Could not switch the slot panel to ${mode}`)
  }
  const body: any = await (await res).json()
  if (!body?.data?.slots) throw new Error(`${mode} slots not returned`)
  await new Promise(r => setTimeout(r, 1200))
  return body.data.slots
}

/** Save the raw slot data when WALMART_DEBUG_DIR is set (to see new slot types such as same-day express). */
function dumpSlots(label: string, slots: any) {
  if (!DEBUG_DIR) return
  try {
    fs.mkdirSync(DEBUG_DIR, { recursive: true, mode: 0o700 })
    const { customerLocationInfo, cartCustomerContext, ...rest } = slots || {} // leave out customer details
    fs.writeFileSync(
      path.join(DEBUG_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}-slots-${label}.json`),
      JSON.stringify(rest, null, 1),
      { mode: 0o600 }
    )
    // keep the 20 newest dumps
    const dumps = fs.readdirSync(DEBUG_DIR).filter(f => f.includes('-slots-')).sort()
    for (const f of dumps.slice(0, Math.max(0, dumps.length - 20))) fs.unlinkSync(path.join(DEBUG_DIR, f))
  } catch {}
}

/** "2026-12-05", "today" or "tomorrow" (store time) -> "YYYY-MM-DD". */
function dayOf(input: string): string {
  const s = input.trim().toLowerCase()
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  const ymd = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Toronto' })
  if (s === 'today') return ymd(new Date())
  if (s === 'tomorrow') return ymd(new Date(Date.now() + 24 * 3600 * 1000))
  throw new Error(`Date must be YYYY-MM-DD, "today" or "tomorrow", not "${input}"`)
}

/** "10am", "10:30", "14" -> minutes after midnight. */
function minutesOf(input: string): number {
  const m = input.trim().toLowerCase().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/)
  if (!m) throw new Error(`Time must look like "10am", "2:30pm" or "14:00", not "${input}"`)
  let h = Number(m[1]) % 24
  if (m[3] === 'pm' && h < 12) h += 12
  if (m[3] === 'am' && h === 12) h = 0
  return h * 60 + Number(m[2] || 0)
}
const minutesIn = (iso: string) => {
  const m = iso.match(/T(\d{2}):(\d{2})/)
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0
}

export async function getDeliverySlots(
  opts: { mode?: Mode; availableOnly?: boolean; date?: string; days?: number; earliest?: string; latest?: string } = {}
) {
  const date = opts.date ? dayOf(opts.date) : null
  const days = Math.min(7, Math.max(1, Math.floor(opts.days ?? 3)))
  const from = opts.earliest ? minutesOf(opts.earliest) : null
  const to = opts.latest ? minutesOf(opts.latest) : null
  return withPage(async page => {
    const { cart, slots } = await openSlotPanel(page)
    const raw = opts.mode ? await panelMode(page, slots, opts.mode) : slots
    dumpSlots(opts.mode || 'current', raw)
    const data = toSlots(raw)
    let list = data.days.map((d: any) => ({
      ...d,
      slots: d.slots.filter(
        (s: any) =>
          (opts.availableOnly === false || s.available) &&
          // express (ASAP) options have no window: always keep them
          (!s.start || from == null || minutesIn(s.start) >= from) &&
          (!s.end || to == null || minutesIn(s.end) <= to)
      ),
    }))
    if (date) {
      list = list.filter((d: any) => d.date === date)
      if (!list.length) throw new Error(`No slots listed for ${date}. Walmart shows ${data.days.map((d: any) => d.date).join(', ')}.`)
    } else {
      // skip leading days with nothing bookable (e.g. today in the evening), then take `days` days
      const first = list.findIndex((d: any) => d.slots.length)
      list = list.slice(Math.max(0, first), Math.max(0, first) + days)
    }
    // Walmart leaves the currently reserved option out of the list (e.g. a held express slot), so mark it and add it
    // back to its day; otherwise an assistant would think it is no longer offered.
    const current = toFulfillment(cart)
    const r = current.reservation
    if (r && !r.expired && (!opts.mode || r.mode === data.mode)) {
      for (const d of list) for (const s of d.slots) if (s.slotId === r.slotId) s.reserved = true
      if (!list.some((d: any) => d.slots.some((s: any) => s.slotId === r.slotId))) {
        const day = r.start ? r.start.slice(0, 10) : new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' })
        const target = list.find((d: any) => d.date === day)
        target?.slots.unshift({
          slotId: r.slotId,
          window: r.window,
          start: r.start,
          end: r.end,
          available: true,
          kind: r.kind,
          price: r.price,
          reserved: true,
          heldUntil: r.heldUntil,
        })
      }
    }
    return {
      current,
      mode: data.mode,
      store: data.store,
      showing: list.map((d: any) => d.date),
      allDates: data.days.map((d: any) => d.date),
      days: list,
    }
  })
}

export async function reserveSlot(slotId: string, mode?: Mode) {
  return withPage(async page => {
    const opened = await openSlotPanel(page)
    let slots = opened.slots
    if (mode) slots = await panelMode(page, slots, mode)
    const view = toSlots(slots)
    const day = view.days.find((d: any) => d.slots.some((s: any) => s.slotId === slotId))
    const slot = day?.slots.find((s: any) => s.slotId === slotId)
    if (!day || !slot)
      throw new Error(`Slot not found in the ${view.mode} slots. Get fresh slot ids with get_delivery_slots${mode ? '' : ' (pass mode if it is the other method)'}.`)
    if (!slot.available) throw new Error(`That slot (${day.date} ${slot.window}) is no longer available`)
    const [, m, d] = day.date.split('-').map(Number)
    await page.evaluate((md: string) => {
      const rx = new RegExp(`(^|\\s)${md}(\\s|$)`)
      const b = [...document.querySelectorAll('button')].find(x => rx.test(x.getAttribute('aria-label') || '')) as HTMLButtonElement | undefined
      b?.click()
    }, `${m}/${d}`)
    await new Promise(r => setTimeout(r, 1200))
    const picked = await page.evaluate((id: string) => {
      const label = document.querySelector(`label[for="slotradio-${CSS.escape(id)}"]`) as HTMLElement | null
      label?.click()
      return !!label
    }, slotId)
    if (!picked) throw new Error(`Could not find the ${day.date} ${slot.window} slot in the panel`)
    await new Promise(r => setTimeout(r, 800))
    const res = page.waitForResponse(r => /\/graphql\/reserveSlotMutation\//.test(r.url()), { timeout: 20000 })
    const reserved = await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find(x => (x as HTMLElement).offsetParent && /^\s*reserve\s*$/i.test((x as HTMLElement).innerText)) as HTMLButtonElement | undefined
      if (!b || b.disabled) return false
      b.click()
      return true
    })
    if (!reserved) {
      res.catch(() => {})
      throw new Error('The Reserve button was not available')
    }
    const body: any = await (await res).json()
    if (body?.errors?.length) throw new Error(`Walmart.ca rejected the reservation: ${norm(body.errors[0]?.message)}`)
    const now = toFulfillment(body?.data?.reserveSlot)
    if (now.reservation?.slotId !== slotId) throw new Error('The reservation did not take (a different slot is reserved)')
    return now
  })
}

export async function setFulfillmentMode(mode: Mode) {
  return withPage(async page => {
    const cart = await loadCart(page)
    await signedInOrThrow(page)
    if (toFulfillment(cart).mode === mode) return { changed: false, ...toFulfillment(cart) }
    const res = page.waitForResponse(r => /\/graphql\/updateFulfillmentOption\//.test(r.url()), { timeout: 20000 })
    const clicked = await page.evaluate((mode: string) => {
      const el = [...document.querySelectorAll('button, [role=radio], label, div')].find(e =>
        (e.getAttribute('aria-label') || '').toLowerCase().startsWith(`${mode},`)
      ) as HTMLElement | undefined
      el?.click()
      return !!el
    }, mode)
    if (!clicked) {
      res.catch(() => {})
      throw new Error(`Could not find the ${mode} option on the cart page (is the cart empty?)`)
    }
    const body: any = await (await res).json()
    if (body?.errors?.length) throw new Error(`Walmart.ca rejected the change: ${norm(body.errors[0]?.message)}`)
    const after = toFulfillment(body?.data?.updateFulfillmentOption)
    if (after.mode !== mode) throw new Error(`The cart is still set to ${after.mode}`)
    return { changed: true, ...after }
  })
}

// ---------------------------------------------------------------------------------------------------------------
// Weekly flyer. walmart.ca/en/flyer embeds Flipp: it lists the current flyers for the profile's store
// (dam.flippenterprise.net/hosted/publications/walmartcanada?...store_code=...) and loads each flyer's items from
// /hosted/publication/<id>/products. We let the page make the first calls (so the store is the profile's), reuse the
// public access token it uses, and cache flyer data for an hour. Item "sku" is the Walmart product id.

const FLIPP = 'https://dam.flippenterprise.net/hosted'
const FLYER_TTL_MS = 60 * 60 * 1000
let flyerIndex: { at: number; token: string; store: string | null; flyers: any[] } | null = null
const flyerItems = new Map<number, { at: number; items: any[] }>()

async function loadFlyerIndex() {
  if (flyerIndex && Date.now() - flyerIndex.at < FLYER_TTL_MS) return flyerIndex
  return withPage(async page => {
    const pubs = page.waitForResponse(r => /\/hosted\/publications\/walmartcanada/.test(r.url()), { timeout: 45000 })
    const storeRes = page
      .waitForResponse(r => /\/hosted\/store\/walmartcanada/.test(r.url()), { timeout: 45000 })
      .then(r => r.json())
      .catch(() => null)
    await page.goto(`${BASE_URL}/${LANG}/flyer`, { waitUntil: 'domcontentloaded' })
    let res
    try {
      res = await pubs
    } catch {
      if (await isChallenge(page)) throw new ChallengeError(page.url())
      throw new Error('The flyer did not load (the flyer page may have changed)')
    }
    const token = new URL(res.url()).searchParams.get('access_token') || ''
    const flyers = ((await res.json()) as any[]) || []
    const store: any = await storeRes
    flyerIndex = {
      at: Date.now(),
      token,
      store: store ? [clean(store.name), clean(store.city)].filter(Boolean).join(', ') || null : null,
      flyers,
    }
    return flyerIndex
  })
}

async function loadFlyerItems(id: number, token: string) {
  const cached = flyerItems.get(id)
  if (cached && Date.now() - cached.at < FLYER_TTL_MS) return cached.items
  const url = `${FLIPP}/publication/${id}/products?display_type=all&locale=${LANG}&access_token=${encodeURIComponent(token)}`
  const r = await fetch(url)
  if (!r.ok) throw new Error(`Flyer ${id} items failed to load (HTTP ${r.status})`)
  const seen = new Set<string>()
  const items = ((await r.json()) as any[])
    .filter(x => x?.item_type !== 5) // 5 = banners, not products
    .filter(x => {
      // the same item is often printed on more than one page
      const key = `${x.sku || ''}|${norm(x.name)}|${x.price_text || ''}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  flyerItems.set(id, { at: Date.now(), items })
  return items
}

function flyerPrice(x: any): string | null {
  const pre = norm(x.pre_price_text)
  const price = norm(x.price_text)
  const post = norm(x.post_price_text)
  if (!price && !pre && !post) return null
  const amount = price ? (/^[\d.,]+$/.test(price) ? `$${price}` : price) : ''
  if (/^\/?(lb|kg|ea|each)$/i.test(post)) return `${pre ? pre + ' ' : ''}${amount}/${post.replace(/^\//, '')}`
  return [pre, amount, post].filter(Boolean).join(' ')
}

const money = (v: unknown) => (v == null || v === '' ? null : /^[\d.,]+$/.test(String(v)) ? `$${v}` : String(v))

export async function getFlyer(opts: { flyer?: string; search?: string; category?: string; limit?: number; offset?: number } = {}) {
  const idx = await loadFlyerIndex()
  const flyers = idx.flyers.map(f => ({
    id: f.id,
    name: clean(f.external_display_name) || clean(f.name),
    type: clean(f.flyer_type),
    validFrom: clean(f.valid_from),
    validTo: clean(f.valid_to),
  }))
  if (!flyers.length) throw new Error('No current flyers found for this store')
  let chosen = flyers.find(f => f.type === 'groceryflyer' && /^flyer$/i.test(f.name || '')) || flyers[0]
  if (opts.flyer) {
    const q = opts.flyer.trim().toLowerCase()
    const hit = flyers.find(f => String(f.id) === q) || flyers.find(f => (f.name || '').toLowerCase().includes(q))
    if (!hit) throw new Error(`No flyer matching "${opts.flyer}". Available: ${flyers.map(f => `${f.name} (${f.id})`).join(', ')}`)
    chosen = hit
  }
  const raw = await loadFlyerItems(chosen.id, idx.token)
  const counts = new Map<string, number>()
  for (const x of raw) for (const c of x.categories || []) counts.set(c, (counts.get(c) || 0) + 1)
  let items = raw
  if (opts.category) {
    const c = opts.category.toLowerCase()
    items = items.filter(x => (x.categories || []).some((k: string) => k.toLowerCase().includes(c)))
  }
  if (opts.search) {
    const words = opts.search.toLowerCase().split(/\s+/).filter(Boolean)
    items = items.filter(x => {
      const hay = `${x.name} ${x.brand || ''} ${x.description || ''}`.toLowerCase()
      return words.every(w => hay.includes(w))
    })
  }
  const limit = Math.min(300, Math.max(1, Math.floor(opts.limit ?? 50)))
  const offset = Math.max(0, Math.floor(opts.offset ?? 0))
  return {
    store: idx.store,
    flyer: chosen,
    flyers,
    categories: [...counts].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })),
    matching: items.length,
    offset,
    items: items.slice(offset, offset + limit).map(x => ({
      id: clean(x.sku) || null,
      name: norm(x.name),
      brand: clean(x.brand),
      price: flyerPrice(x),
      regularPrice: money(x.original_price),
      deal: clean(x.sale_story),
      details: clean(String(x.description || '').split('\n')[0]),
      category: (x.categories || [])[0] || null,
      validTo: clean(x.valid_to),
      inStoreOnly: !!x.in_store_only,
      page: x.page ?? null,
      url: x.sku ? `${BASE_URL}/${LANG}/ip/${x.sku}` : clean(x.item_web_url),
      image: clean(x.image_url),
    })),
  }
}

// ---------------------------------------------------------------------------------------------------------------
// "Which of my usual items are on sale": cross-reference My Items (previously bought) with every current flyer.
// Exact matches use the Walmart product id (flyer sku == My Items id). Flyer items often cover several products
// ("Sealtest 5% or 10% cream"), so a second pass finds likely matches by brand + shared words; those are marked
// "possible" so they can be checked.

const STOP = new Set(['and', 'or', 'with', 'the', 'for', 'of', 'in', 'a', 'pack', 'each', 'sold', 'singles', 'g', 'kg', 'ml', 'l', 'x'])
/** Ordered, de-duplicated, lightly stemmed words ("Bags" -> "bag", "Pouches" -> "pouch"). */
const tokens = (s: string) => [
  ...new Set(
    s
      .toLowerCase()
      .replace(/[®™©]/g, '')
      .split(/[^a-z0-9%]+/)
      .filter(w => w.length > 1 && !STOP.has(w) && !/^\d+%?$/.test(w))
      .map(w => (w.length > 4 && /(ches|shes|sses|xes)$/.test(w) ? w.slice(0, -2) : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
  ),
]

export async function getMyDeals(opts: { includePossible?: boolean } = {}) {
  const mine = await getMyItems({ limit: 300 })
  const idx = await loadFlyerIndex()
  const byId = new Map(mine.items.map(i => [i.id, i]))
  const exact: any[] = []
  const possible: any[] = []
  const matchedMine = new Set<string>()
  for (const f of idx.flyers) {
    const flyerName = clean(f.external_display_name) || clean(f.name)
    for (const x of await loadFlyerItems(f.id, idx.token)) {
      const deal = {
        flyer: flyerName,
        flyerItem: norm(x.name),
        flyerPrice: flyerPrice(x),
        regularPrice: money(x.original_price),
        deal: clean(x.sale_story),
        validTo: clean(x.valid_to),
        flyerItemId: clean(x.sku) || null,
      }
      const hit = x.sku ? byId.get(String(x.sku)) : undefined
      if (hit) {
        matchedMine.add(hit.id)
        exact.push({ ...deal, myItem: { id: hit.id, name: hit.name, currentPrice: hit.price, purchased: hit.purchased, inStock: hit.inStock } })
        continue
      }
      if (opts.includePossible === false || !deal.flyerPrice) continue
      // Likely match: same brand (when the flyer names one) and the same product word. The product word is the last
      // word of the flyer name once brand words are removed ("Great Value vanilla ice cream tub" -> "tub", so it does
      // not match "Great Value Cream Cheese"); without a brand, two or more shared words making up a third of my item's name.
      const brand = norm(x.brand || '').toLowerCase()
      const brandWords = new Set(tokens(brand))
      const fw = tokens(x.name).filter(w => !brandWords.has(w))
      const head = fw[fw.length - 1]
      if (!head) continue
      for (const m of mine.items) {
        if (matchedMine.has(m.id)) continue
        const mw = new Set(tokens(m.name))
        if (!mw.has(head)) continue
        const shared = fw.filter(w => mw.has(w))
        // unbranded flyer items: the shared words must be a real part of my item's name, not 2 of 9 words
        const ok = brand ? m.name.toLowerCase().includes(brand) : shared.length >= 2 && shared.length / mw.size >= 0.34
        if (ok) possible.push({ ...deal, myItem: { id: m.id, name: m.name, currentPrice: m.price, purchased: m.purchased, inStock: m.inStock }, sharedWords: shared })
      }
    }
  }
  // keep one possible match per My Items product (the one sharing the most words), skip ones matched exactly
  const best = new Map<string, any>()
  for (const p of possible) {
    if (matchedMine.has(p.myItem.id)) continue
    const cur = best.get(p.myItem.id)
    if (!cur || p.sharedWords.length > cur.sharedWords.length) best.set(p.myItem.id, p)
  }
  const often = (p: string | null) => Number((p || '').match(/(\d+)/)?.[1] || 0) + (/\+/.test(p || '') ? 0.5 : 0)
  const uniq = new Map<string, any>()
  for (const e of exact) uniq.set(`${e.flyer}|${e.myItem.id}|${e.flyerPrice}`, e)
  return {
    store: idx.store,
    myItemsChecked: mine.items.length,
    flyersChecked: idx.flyers.map(f => clean(f.external_display_name) || clean(f.name)),
    onSale: [...uniq.values()].sort((a, b) => often(b.myItem.purchased) - often(a.myItem.purchased)),
    possibleMatches: [...best.values()]
      .sort((a, b) => often(b.myItem.purchased) - often(a.myItem.purchased))
      .map(({ sharedWords, ...rest }) => rest),
  }
}

/**
 * Set a cart line to an exact quantity with the cart page's own - / + buttons ("Increase quantity <name>, Current
 * Quantity N"). 0 removes the item. Each click waits for the cart update before the next one.
 */
export async function setCartQuantity(idOrUrl: string, quantity: number) {
  const id = productIdFrom(idOrUrl)
  const target = Math.floor(quantity)
  if (target < 0 || target > 12) throw new Error('Quantity must be between 0 and 12')
  if (target === 0) return { ...(await removeFromCart(id)), quantity: 0 }
  return withPage(async page => {
    const before = toCart(await loadCart(page))
    await signedInOrThrow(page)
    const line = before.items.find(l => l.id === id)
    if (!line) throw new Error(`Product ${id} is not in the cart (use add_to_cart first)`)
    if (line.maxQuantity != null && target > line.maxQuantity) throw new Error(`Walmart allows at most ${line.maxQuantity} of this item`)
    let current = line.quantity
    let guard = 0
    while (current !== target && guard++ < 15) {
      const dir = target > current ? 'Increase' : 'Decrease'
      await clickAndWaitForUpdate(
        page,
        () =>
          page.evaluate(
            (dir: string, name: string) => {
              const b = [...document.querySelectorAll('button')].find(x => {
                const label = (x.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim()
                return label.startsWith(`${dir} quantity ${name},`) || label === `${dir} quantity ${name}`
              }) as HTMLButtonElement | undefined
              if (!b || b.disabled) return false
              b.click()
              return true
            },
            dir,
            line.name
          ),
        `${dir} quantity${dir === 'Increase' ? ' (the item may be at its limit)' : ''}`
      )
      current += dir === 'Increase' ? 1 : -1
    }
    const after = toCart(await loadCart(page))
    const now = after.items.find(l => l.id === id)
    if (!now || now.quantity !== target) throw new Error(`The cart shows ${now?.quantity ?? 0} instead of ${target}`)
    return { product: now.name, quantity: now.quantity, lineTotal: now.lineTotal, cart: { itemCount: after.itemCount, subtotal: after.subtotal } }
  })
}

// ---------------------------------------------------------------------------------------------------------------
// Order tracking. A delivery/pickup group in getOrder carries the status tracker (Placed > Preparing > On the way >
// Delivered), a status message ("Arriving by 3:40pm", "Delivered today at 7:21pm"), the reserved window, a delay flag,
// carrier tracking for shipped items, and while active a "control center" header (e.g. driver on the way).

const FINAL = /^(DELIVERED|PICKED_UP|COMPLETE|COMPLETED|CANCELED|CANCELLED|RETURNED|REFUNDED)$/i
const parts = (m: any) => clean((m?.parts || []).map((p: any) => p?.text || '').join(' '))

function toTracking(o: any) {
  const groups: any[] = o?.groups_2101 || o?.groups || []
  return {
    orderId: o?.id,
    title: clean(o?.title),
    shipments: groups.map(g => {
      const st = g?.status || {}
      const r = g?.deliveryReservation
      const sh = g?.shipment || {}
      const cc = g?.controlCenter?.header
      return {
        type: clean(g?.deliveryMessage),
        status: clean(st.statusType),
        active: !!g?.isActive || (!!st.statusType && !FINAL.test(st.statusType)),
        message: parts(st.message),
        detail: [parts(st.subMessage), clean(st.subtext), parts(st.notice)].filter(Boolean).join(' ') || null,
        steps: (st.statusTracker || []).map((s: any) => ({ step: clean(s?.label), current: !!s?.isCurrent })),
        delayed: !!st.delayState,
        wasDelayed: !!st.wasDelayed,
        window: r?.startTime && r?.endTime ? `${r.startTime}-${r.endTime}` : null,
        deliveredAt: clean(g?.deliveryDate),
        live: cc && (cc.heading || cc.subheading) ? [clean(cc.heading), clean(cc.subheading)].filter(Boolean).join(' - ') : null,
        tracking: sh.trackingNumber ? { number: sh.trackingNumber, url: clean(sh.trackingUrl) } : null,
        canChangeSlot: !!g?.actions?.changeSlot,
        canCancel: !!g?.actions?.cancel,
        itemCount: g?.itemCount ?? null,
      }
    }),
  }
}

async function fetchOrder(page: Page, id: string) {
  const res = page.waitForResponse(r => /\/graphql\/getOrder\//.test(r.url()), { timeout: 30000 })
  await page.goto(`${BASE_URL}/${LANG}/orders/${id}`, { waitUntil: 'domcontentloaded' })
  let body: any
  try {
    body = await (await res).json()
  } catch {
    if (await isChallenge(page)) throw new ChallengeError(page.url())
    await signedInOrThrow(page)
    throw new Error(`Order ${id} did not load`)
  }
  if (!body?.data?.order) throw new Error(`Order ${id} not found`)
  return body.data.order
}

/**
 * Track one order, or (without an id) every order in the 10 most recent that is not yet delivered/cancelled.
 */
export async function trackOrder(orderId?: string) {
  if (orderId) {
    const id = (orderId.match(/\d{10,}/) || [])[0]
    if (!id) throw new Error(`Not a Walmart.ca order id: ${orderId}`)
    return { orders: [toTracking(await withPage(page => fetchOrder(page, id)))] }
  }
  const recent = await getOrders({ limit: 10 })
  const active = recent.orders.filter((o: any) => o.fulfillment.some((g: any) => g.status && !FINAL.test(g.status)))
  if (!active.length) {
    const last = recent.orders[0]
    return {
      orders: [],
      message: 'No orders in progress.',
      lastOrder: last ? { orderId: last.orderId, title: last.title, status: last.fulfillment.map((g: any) => g.statusText || g.status).join('; ') } : null,
    }
  }
  const out = []
  for (const o of active.slice(0, 3)) out.push(toTracking(await withPage(page => fetchOrder(page, o.orderId))))
  return { orders: out }
}

// ---------------------------------------------------------------------------------------------------------------
// Saved for later. The cart page also loads getSFL (same line-item shape as the cart). Cart lines have a button
// labelled "Save for later: <name>" (sends moveToSFL); saved lines have "Move to cart: <name>" (sends moveSFLToCart)
// and "Remove: <name>".

const isGraphql = (op: string) => (r: { url(): string; request(): { method(): string } }) =>
  new RegExp(`/graphql/${op}/`).test(r.url()) && r.request().method() === 'POST'

/** Cart page load that also returns the saved-for-later list. */
async function loadCartAndSaved(page: Page) {
  const sflRes = page
    .waitForResponse(r => /\/graphql\/getSFL\//.test(r.url()), { timeout: 30000 })
    .then(r => r.json())
    .catch(() => null)
  const cart = await loadCart(page)
  const sfl: any = await sflRes
  const saved = (sfl?.data?.sfl?.lineItems || []).map((li: any) => ({
    id: li.product?.usItemId || li.product?.id,
    name: norm(li.product?.name),
    quantity: li.quantity ?? null,
    price: clean(li.priceInfo?.itemPrice?.displayValue) || clean(li.product?.priceInfo?.currentPrice?.priceString),
    availability:
      clean(li.product?.availabilityStatusV2?.display) ||
      ({ IN_STOCK: 'In stock', OUT_OF_STOCK: 'Out of stock' } as Record<string, string>)[li.product?.availabilityStatus] ||
      clean(li.product?.availabilityStatus) ||
      null,
    url: `${BASE_URL}/${LANG}/ip/${li.product?.usItemId || li.product?.id}`,
  }))
  return { cart, saved }
}

async function clickLabelled(page: Page, label: string) {
  return page.evaluate((label: string) => {
    const b = [...document.querySelectorAll('button')].find(
      x => (x as HTMLElement).offsetParent && (x.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim() === label
    ) as HTMLButtonElement | undefined
    if (!b || b.disabled) return false
    b.click()
    return true
  }, label)
}

export async function getSavedForLater() {
  return withPage(async page => {
    const { saved } = await loadCartAndSaved(page)
    await signedInOrThrow(page)
    return { count: saved.length, items: saved }
  })
}

export async function saveForLater(idOrUrl: string) {
  const id = productIdFrom(idOrUrl)
  return withPage(async page => {
    const { cart } = await loadCartAndSaved(page)
    await signedInOrThrow(page)
    const line = toCart(cart).items.find(l => l.id === id)
    if (!line) throw new Error(`Product ${id} is not in the cart`)
    await clickAndWaitForUpdate(page, () => clickLabelled(page, `Save for later: ${line.name}`), 'Save for later', isGraphql('moveToSFL'))
    const after = await loadCartAndSaved(page)
    if (toCart(after.cart).items.some(l => l.id === id)) throw new Error('The item is still in the cart')
    return { saved: line.name, cart: { itemCount: toCart(after.cart).itemCount, subtotal: toCart(after.cart).subtotal }, savedForLater: after.saved.length }
  })
}

export async function moveToCart(idOrUrl: string) {
  const id = productIdFrom(idOrUrl)
  return withPage(async page => {
    const { saved } = await loadCartAndSaved(page)
    await signedInOrThrow(page)
    const item = saved.find((s: any) => s.id === id)
    if (!item) throw new Error(`Product ${id} is not in Saved for later`)
    const notice = await clickAndWaitForUpdate(page, () => clickLabelled(page, `Move to cart: ${item.name}`), 'Move to cart', isGraphql('moveSFLToCart'))
    const after = await loadCartAndSaved(page)
    const line = toCart(after.cart).items.find(l => l.id === id)
    if (!line) throw new Error('The item did not appear in the cart')
    return {
      moved: item.name,
      line,
      cart: { itemCount: toCart(after.cart).itemCount, subtotal: toCart(after.cart).subtotal },
      savedForLater: after.saved.length,
      ...(notice ? { notice } : {}),
    }
  })
}
