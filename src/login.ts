// Opens the profile in a visible Chrome on the Walmart.ca sign-in page so a person can sign in (and complete any
// "Press & Hold" check). Exits once the account menu shows a signed-in state, or after LOGIN_TIMEOUT_MS.
// The MCP server must not be running at the same time: Chrome locks the profile.
import { launchBrowser, isChallenge } from './browser.js'
import { BASE_URL, HEADLESS, LANG } from './config.js'

if (HEADLESS) {
  console.error('Login needs a visible browser; unset HEADLESS.')
  process.exit(2)
}
const timeout = Number(process.env.LOGIN_TIMEOUT_MS ?? 30 * 60 * 1000)
const browser = await launchBrowser()
const page = (await browser.pages())[0] || (await browser.newPage())
await page.goto(`${BASE_URL}/${LANG}`, { waitUntil: 'domcontentloaded' })
await new Promise(r => setTimeout(r, 3000))

// Open the account menu and its "Sign in" entry, which leads to Walmart's identity page.
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('button, a')].find(e => /sign in/i.test((e as HTMLElement).innerText) && /account/i.test((e as HTMLElement).innerText))
  ;(btn as HTMLElement | undefined)?.click()
})
await new Promise(r => setTimeout(r, 2000))
await page.evaluate(() => {
  const link = [...document.querySelectorAll('a, button')].find(e => /^\s*sign in( or create account)?\s*$/i.test((e as HTMLElement).innerText) && (e as HTMLElement).offsetParent)
  ;(link as HTMLElement | undefined)?.click()
})
console.error('Sign in to Walmart.ca in the browser window. This exits by itself once you are signed in.')

const started = Date.now()
let signedIn = false
while (Date.now() - started < timeout) {
  await new Promise(r => setTimeout(r, 3000))
  const pages = await browser.pages()
  const current = pages[pages.length - 1]
  try {
    const url = current.url()
    if (!url.startsWith(BASE_URL) || (await isChallenge(current))) continue
    const account = await current.evaluate(() => {
      const el = [...document.querySelectorAll('button, a')].find(e => /account/i.test((e as HTMLElement).innerText || ''))
      return ((el as HTMLElement | undefined)?.innerText || '').replace(/\s+/g, ' ').trim()
    })
    if (account && !/sign in/i.test(account)) {
      signedIn = true
      break
    }
  } catch {
    // page navigating; try again
  }
}
await new Promise(r => setTimeout(r, 3000)) // let cookies settle before closing
await browser.close()
console.error(signedIn ? 'Signed in. The session is saved in the profile.' : 'Timed out before sign-in finished.')
process.exit(signedIn ? 0 : 4)
