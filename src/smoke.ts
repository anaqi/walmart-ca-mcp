// Quick live check without an MCP client: npm run smoke -- "search terms"
import { shutdown } from './browser.js'
import { getProductDetails, searchProducts, sessionStatus } from './walmart.js'

const query = process.argv[2] || 'aa batteries'
try {
  console.log('session:', JSON.stringify(await sessionStatus()))
  const res = await searchProducts(query, { limit: 5 })
  console.log(`search "${query}": ${res.items.length} items, ${res.totalResults} results, store ${res.store}`)
  for (const i of res.items) console.log(`  ${i.id}  ${i.price}  ${i.availability}  ${i.name.slice(0, 70)}`)
  if (res.items[0]) {
    const p = await getProductDetails(res.items[0].id)
    console.log('details:', JSON.stringify({ ...p, description: p.description?.slice(0, 120), images: p.images.length }, null, 2))
  }
} finally {
  await shutdown()
}
