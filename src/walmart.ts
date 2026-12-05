import type { Page } from 'rebrowser-puppeteer-core'
import { BASE_URL, LANG } from './config.js'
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
  sponsored: boolean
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
    sponsored: !!(it.isSponsoredFlag || it.sponsoredProduct),
    badges: (it.badges?.flags || []).map((b: any) => clean(b?.text)).filter(Boolean),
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

export async function searchProducts(query: string, opts: { page?: number; limit?: number; includeSponsored?: boolean } = {}) {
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
  return body.data.cart
}

async function signedInOrThrow(page: Page) {
  const account = await page.evaluate(() => {
    const el = [...document.querySelectorAll('button, a')].find(e => /account/i.test((e as HTMLElement).innerText || ''))
    return ((el as HTMLElement | undefined)?.innerText || '').replace(/\s+/g, ' ').trim()
  })
  if (/sign in/i.test(account)) throw new Error('The browser profile is not signed in to Walmart.ca. Sign in first (login mode).')
}

/** Click a button and wait for the cart mutation it triggers. Throws if the site reports errors. */
async function clickAndWaitForUpdate(page: Page, click: () => Promise<boolean>, what: string) {
  const res = page.waitForResponse(isUpdateItems, { timeout: 20000 })
  if (!(await click())) {
    res.catch(() => {})
    throw new Error(`Could not find the ${what} button`)
  }
  const body: any = await (await res).json().catch(() => null)
  if (body?.errors?.length) throw new Error(`Walmart.ca rejected the change: ${norm(body.errors[0]?.message) || 'unknown error'}`)
  await new Promise(r => setTimeout(r, 800 + Math.random() * 700))
}

export async function getCart() {
  return withPage(async page => {
    const cart = await loadCart(page)
    await signedInOrThrow(page)
    return toCart(cart)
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
    const added = await page.evaluate(() => !!document.querySelector('button[data-automation-id="atc"]'))
    if (added) {
      await clickAndWaitForUpdate(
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
      clicks--
    }
    // Further units (or the item was already in the cart): the product's own "Increase quantity" button.
    for (let i = 0; i < clicks; i++) {
      await clickAndWaitForUpdate(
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
    }

    const cart = toCart(await loadCart(page))
    const line = cart.items.find(l => l.id === (product.usItemId || id))
    if (!line) throw new Error('The item did not appear in the cart')
    return { added: name, quantityInCart: line.quantity, line, cart: { itemCount: cart.itemCount, subtotal: cart.subtotal } }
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
