import type { Page } from 'rebrowser-puppeteer-core'
import { BASE_URL, LANG } from './config.js'
import { isChallenge, loadNextData, withPage } from './browser.js'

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
