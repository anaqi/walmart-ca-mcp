import path from 'path'

/** Chrome profile directory. It holds the Walmart session, so keep it private and persistent. */
export const PROFILE_DIR = path.resolve(process.env.WALMART_PROFILE_DIR || './profile')

/** Chrome or Chromium binary. Use the same build every time the profile is opened. */
export const CHROME_PATH = process.env.CHROME_PATH || ''

/**
 * Run Chrome headless. Off by default: Walmart.ca's bot check is much more likely to challenge a headless browser.
 * On a server, run headed on a virtual display (Xvfb) instead; the Docker image does this.
 */
export const HEADLESS = process.env.HEADLESS === 'true'

/** Close Chrome after this many ms without tool calls (0 = keep it open). It relaunches on the next call. */
export const IDLE_CLOSE_MS = Number(process.env.BROWSER_IDLE_CLOSE_MS ?? 10 * 60 * 1000)

/** Site language: "en" or "fr". */
export const LANG = process.env.WALMART_LANG === 'fr' ? 'fr' : 'en'

export const BASE_URL = 'https://www.walmart.ca'

/** Page load timeout in ms. */
export const NAV_TIMEOUT_MS = Number(process.env.WALMART_NAV_TIMEOUT_MS ?? 45000)

/** When set, failed pages are saved here (screenshot + HTML) for debugging. They can contain account details. */
export const DEBUG_DIR = process.env.WALMART_DEBUG_DIR || ''
