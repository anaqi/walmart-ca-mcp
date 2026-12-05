#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { ChallengeError, shutdown } from './browser.js'
import { getProductDetails, searchProducts, sessionStatus } from './walmart.js'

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
      'Search products on Walmart.ca. Returns name, price (CAD), stock, rating, seller (Walmart or marketplace), ' +
      'delivery estimate and product id. Prices are for the store shown in "store". Sponsored results are left out unless asked for.',
    inputSchema: {
      query: z.string().min(1).describe('What to search for'),
      page: z.number().int().min(1).max(25).optional().describe('Results page, starting at 1'),
      limit: z.number().int().min(1).max(48).optional().describe('Maximum items to return (default 20)'),
      includeSponsored: z.boolean().optional().describe('Include sponsored listings (default false)'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ query, page, limit, includeSponsored }) => run(() => searchProducts(query, { page, limit, includeSponsored }))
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

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    await shutdown()
    process.exit(0)
  })
}

await server.connect(new StdioServerTransport())
console.error('[walmart] MCP server ready on stdio')
