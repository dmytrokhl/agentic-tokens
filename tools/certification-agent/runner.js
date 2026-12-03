import { chromium } from 'playwright'

import { CERTIFICATION_PURCHASE, certificationPurchase } from '../../server/certification-purchase.js'

export const CHECKOUT_URL = CERTIFICATION_PURCHASE.checkoutUrl

const TIMEOUT_MS = 20_000

export function createCertificationRunner({ launch = chromium.launch.bind(chromium), purchase = CERTIFICATION_PURCHASE } = {}) {
  purchase = certificationPurchase(purchase.amount)
  const checkoutUrl = purchase.checkoutUrl
  let browser
  let page
  let openingWindow
  let preparing = false
  let paying = false
  let attempted = false
  let state = { phase: 'idle', merchantUrl: checkoutUrl, paymentSubmitted: false, paymentAttempted: false }

  function status() {
    return structuredClone(state)
  }

  async function ensureWindow() {
    if (page && !page.isClosed() && browser?.isConnected()) return
    if (attempted) throw new Error('Start a new demo journey for another checkout.')
    openingWindow ??= (async () => {
      if (browser) await browser.close().catch(() => {})
      browser = await launch({ channel: 'chrome', headless: false, timeout: TIMEOUT_MS })
      const context = await browser.newContext({ viewport: null })
      page = await context.newPage()
      page.setDefaultTimeout(TIMEOUT_MS)
    })()
    try { await openingWindow }
    finally { openingWindow = undefined }
  }

  async function checkBrowser() {
    try {
      await ensureWindow()
      await page.bringToFront()
      return { ready: true }
    } catch {
      return { ready: false, blocker: 'browser_unavailable',
        detail: 'The separate checkout window could not be opened. Check that Google Chrome is installed and try checkout again. Your Visa verification stays in this browser.' }
    }
  }

  async function show() {
    const checkout = page
    const notOpen = () => {
      const error = new Error('The merchant checkout tab is not open. No new checkout was started.')
      error.code = 'CHECKOUT_NOT_OPEN'
      return error
    }
    if (!checkout || checkout.isClosed()) throw notOpen()
    try {
      await checkout.bringToFront()
    } catch (error) {
      if (checkout.isClosed()) throw notOpen()
      throw error
    }
    return status()
  }

  async function prepare() {
    if (attempted) throw new Error('Start a new demo journey for another checkout.')
    if (!preparing && !paying && browser && page && state.phase === 'ready') {
      preparing = true
      try {
        await page.bringToFront()
        state.evidence = await verifyCheckout(page, purchase)
      }
      catch { state = { ...state, phase: 'blocked', detail: `The open merchant form no longer matches the EUR ${purchase.amount} purchase.` } }
      finally { preparing = false }
      return status()
    }
    if (preparing || paying) throw new Error('Wait for the current checkout operation to finish.')
    preparing = true
    state = { phase: 'opening', merchantUrl: checkoutUrl, paymentSubmitted: false, paymentAttempted: false }
    try {
      await ensureWindow()
      await page.bringToFront()
      await page.goto(checkoutUrl, { waitUntil: 'domcontentloaded' })
      assertMerchantUrl(page.url())
      state.phase = 'preparing'
      await prepareCheckout(page, purchase)
      const evidence = await verifyCheckout(page, purchase)
      state = {
        ...state,
        phase: 'ready',
        amount: purchase.amount,
        currency: purchase.currency,
        productName: purchase.productName,
        billingModel: purchase.billingModel,
        paymentMethod: 'Credit card',
        evidence,
        blocker: 'credential_compatibility_required',
      }
      return status()
    } catch (error) {
      if (!page && browser) {
        await browser.close().catch(() => {})
        browser = undefined
      }
      state = {
        ...state,
        phase: 'blocked',
        blocker: 'merchant_preparation_failed',
        detail: `The merchant form could not be verified: ${String(error.message).split('\n')[0]}`,
      }
      return status()
    } finally {
      preparing = false
    }
  }

  async function close() {
    if (preparing || paying) throw new Error('Wait for the current operation to finish before closing the checkout.')
    if (page && !page.isClosed()) await page.close()
    page = undefined
    if (browser) await browser.close()
    browser = undefined
    state = { phase: 'closed', merchantUrl: checkoutUrl, paymentSubmitted: false, paymentAttempted: false }
    return status()
  }

  async function pay({ credential, donor, transactionReferenceId } = {}) {
    if (preparing || paying || state.phase !== 'ready' || attempted || !page) {
      throw new Error('Prepare checkout before the single payment attempt.')
    }
    try {
      validatePaymentInput(credential, donor, transactionReferenceId)
    } catch (error) {
      state = { ...state, phase: 'blocked', blocker: 'unsupported_payment_credential', detail: error.message }
      return status()
    }
    paying = true
    try {
      await page.bringToFront()
      await fillPayment(page, credential, donor)
      await verifyCheckout(page, purchase)
      validatePaymentInput(credential, donor, transactionReferenceId)
      await verifyPaymentFields(page, credential)
      await advanceToReview(page, credential)
      state.evidence = await verifyCheckout(page, purchase)
      await finalPaymentButton(page).waitFor({ state: 'visible' })
      if ((await finalPaymentButton(page).innerText()).replace(/\u200b/g, '').trim() !== 'Buy now') throw new Error('The final payment action is unavailable.')
      await page.bringToFront()
      validatePaymentInput(credential, donor, transactionReferenceId)
      attempted = true
      state = { ...state, phase: 'submitting', blocker: undefined, paymentAttempted: true, outcomeVerified: false }
      await finalPaymentButton(page).click({ timeout: TIMEOUT_MS })
      const rejected = new URL(page.url()).searchParams.get('step') === 'reviewOrder' ? false : await paymentDetailsRejected(page, 2000)
      state = rejected
        ? { ...state, phase: 'rejected', blocker: 'merchant_validation_rejected', paymentSubmitted: false,
          paymentButtonClicked: true, detail: 'The merchant rejected the payment details. No successful payment was verified. Review this attempt before another payment.' }
        : { ...state, phase: 'submitted', paymentSubmitted: true, paymentButtonClicked: true,
          detail: 'The payment button was clicked. Payment success remains unverified; check the merchant receipt.' }
      await page.bringToFront().catch(() => {})
    } catch (error) {
      state = {
        ...state,
        phase: attempted ? 'unknown' : 'blocked',
        blocker: attempted ? 'payment_outcome_unknown' : error?.code === 'MERCHANT_VALIDATION_REJECTED' ? 'merchant_validation_rejected' : 'payment_form_not_verified',
        outcomeVerified: false,
        detail: attempted
          ? 'The payment outcome is unknown. Check the merchant checkout for its result.'
          : error?.code === 'MERCHANT_VALIDATION_REJECTED'
            ? 'The merchant rejected the card details before payment. No payment button click was attempted.'
            : 'The payment form could not be verified. No payment button click was attempted.',
      }
    } finally {
      paying = false
    }
    return status()
  }

  return { prepare, pay, show, status, close, checkBrowser, isBusy: () => preparing || paying || Boolean(openingWindow) }
}

export function validatePaymentInput(credential, donor, reference) {
  if (!credential || credential.status !== 'COMPLETED' || !/^\d{12,19}$/.test(String(credential.network_token ?? ''))
    || credential.cryptogram?.type !== 'DAVV' || !/^\d{3}$/.test(String(credential.cryptogram?.value ?? ''))) {
    throw new Error('A network token and a three-digit DAVV credential are required.')
  }
  if (credential.cryptogram.expires_at != null) {
    const expiresAt = Date.parse(credential.cryptogram.expires_at)
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      throw new Error('The DAVV credential has expired or has an invalid expiration time.')
    }
  }
  const month = Number(credential.exp_month)
  const year = Number(credential.exp_year)
  const now = new Date()
  if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(year)
    || year < now.getFullYear() || year > 9999 || (year === now.getFullYear() && month < now.getMonth() + 1)) {
    throw new Error('A valid token expiration month and four-digit year are required.')
  }
  if (!donor || !['firstName', 'lastName', 'email'].every((key) => typeof donor[key] === 'string' && donor[key].trim())) {
    throw new Error('Checkout first name, last name, and email are required.')
  }
  if (typeof donor.country !== 'string' || !/^[A-Z]{2}$/.test(donor.country)
    || typeof donor.postalCode !== 'string' || !donor.postalCode.trim() || donor.postalCode.trim().length > 20) {
    throw new Error('A two-letter billing country and postal code are required.')
  }
  if (typeof reference !== 'string' || !reference.trim() || reference.length > 512) {
    throw new Error('A transaction reference is required.')
  }
}

async function fillPayment(page, credential, donor) {
  assertMerchantUrl(page.url())
  await page.getByRole('combobox', { name: 'Country', exact: true }).selectOption(donor.country)
  await page.waitForLoadState('networkidle', { timeout: TIMEOUT_MS })
  const stripe = paymentFrame(page)
  await stripe.getByRole('textbox', { name: 'Card number', exact: true }).fill(String(credential.network_token))
  const expiration = `${String(credential.exp_month).padStart(2, '0')}${String(credential.exp_year).slice(-2)}`
  await stripe.getByRole('textbox', { name: 'Expiration date', exact: true }).fill(expiration)
  await stripe.getByRole('textbox', { name: 'Security code (CVC)', exact: true }).fill(String(credential.cryptogram.value))
  await page.getByRole('textbox', { name: 'First name', exact: true }).fill(donor.firstName.trim())
  await page.getByRole('textbox', { name: 'Last name', exact: true }).fill(donor.lastName.trim())
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(donor.email.trim())
  const postalCode = page.getByRole('textbox', { name: 'Zip/Postal code', exact: true })
  if (await postalCode.isVisible()) await postalCode.fill(donor.postalCode.trim())
}

function paymentFrame(page) {
  return page.frameLocator('iframe[title="Credit Card Inputs"][src^="https://payments.a.cleverbridge.com/paymentprofiles/"]')
}

async function paymentDetailsRejected(page, timeout = 0) {
  const invalid = paymentFrame(page).locator('[aria-invalid="true"], input:invalid')
  if (timeout) return invalid.first().waitFor({ state: 'visible', timeout }).then(() => true, () => false)
  return await invalid.count() > 0
}

async function verifyPaymentFields(page, credential) {
  const stripe = paymentFrame(page)
  const fields = [
    ['Card number', String(credential.network_token)],
    ['Expiration date', `${String(credential.exp_month).padStart(2, '0')}${String(credential.exp_year).slice(-2)}`],
    ['Security code (CVC)', String(credential.cryptogram.value)],
  ]
  for (const [name, expected] of fields) {
    const field = stripe.getByRole('textbox', { name, exact: true })
    if (await field.getAttribute('aria-invalid') === 'true'
      || await field.evaluate((element) => element.validity?.valid === false)) {
      throw Object.assign(new Error('The merchant rejected the payment details.'), { code: 'MERCHANT_VALIDATION_REJECTED' })
    }
    const matches = await field.evaluate((element, value) => element.value.replace(/\D/g, '') === value, expected)
    if (!matches) throw new Error('The payment field did not retain the expected value.')
  }
  if (await paymentDetailsRejected(page)) {
    throw Object.assign(new Error('The merchant rejected the payment details.'), { code: 'MERCHANT_VALIDATION_REJECTED' })
  }
}

function assertMerchantUrl(value) {
  const actual = new URL(value)
  const allowedOrigins = ['https://tapkit-demo.cleverbridge.com', 'https://www.cleverbridge.com']
  if (!allowedOrigins.includes(actual.origin) || actual.pathname !== new URL(CHECKOUT_URL).pathname
    || actual.username || actual.password) {
    throw new Error('Unexpected merchant URL.')
  }
}

async function prepareCheckout(page, purchase) {
  const currency = page.locator('#currency-dropdown')
  await currency.waitFor({ state: 'visible', timeout: 60_000 })
  await currency.locator('option[value="EUR"]').waitFor({ state: 'attached', timeout: 60_000 })
  if (await currency.inputValue() !== purchase.currency) {
    await currency.selectOption(purchase.currency)
  }
  await expandSummary(page)
  await page.waitForFunction(({ currency, amount }) => {
    if (document.querySelector('#currency-dropdown')?.value !== currency) return false
    const totals = [...document.querySelectorAll('h2')].filter((heading) => heading.textContent.trim() === 'Total:')
    return totals.length > 0 && totals.every((heading) =>
      heading.parentElement.parentElement.innerText.replace(/\s/g, '').startsWith(`Total:€${amount}`))
  }, { currency: purchase.currency, amount: purchase.amount }, { timeout: TIMEOUT_MS })
  await page.locator('input[name="payment_type"][value="CCA"]').check()
}

async function verifyCheckout(page, purchase) {
  assertMerchantUrl(page.url())
  if (await page.locator('#currency-dropdown').inputValue() !== 'EUR') {
    throw new Error('The checkout currency must be EUR.')
  }
  await page.getByText(`${purchase.productName} - Visa demo`, { exact: true }).waitFor({ state: 'visible' })
  const review = new URL(page.url()).searchParams.get('step') === 'reviewOrder'
  const quantityIsOne = review ? await page.getByText('Quantity: 1', { exact: true }).isVisible()
    : await page.getByRole('textbox', { name: 'Quantity', exact: true }).inputValue() === '1'
  if (!quantityIsOne) {
    throw new Error(`The checkout must contain one ${purchase.productName} subscription.`)
  }
  if (!review && !await page.locator('input[name="payment_type"][value="CCA"]').isChecked()) {
    throw new Error('The payment method must be Credit card.')
  }
  const totals = await page.getByRole('heading', { name: 'Total:', exact: true }).evaluateAll((headings) =>
    headings.map((heading) => heading.parentElement.parentElement.innerText))
  if (!totals.length || totals.some((text) => !new RegExp(`^Total:\\s*€${purchase.amount.replace('.', '[.,]')}(?:\\s|$)`).test(text.trim()))) {
    throw new Error(`The checkout total must equal EUR ${purchase.amount}.`)
  }
  await page.locator('[data-testid="next-button"], [data-testid="buy-button"]').waitFor({ state: 'visible' })
  return { totalText: `EUR ${purchase.amount}`, productName: purchase.productName, checkedAt: new Date().toISOString() }
}

function finalPaymentButton(page) {
  return page.getByTestId('buy-button')
}

async function expandSummary(page) {
  const summary = page.locator('button[aria-expanded]').filter({ hasText: 'Order summary' })
  if (await summary.isVisible() && await summary.getAttribute('aria-expanded') !== 'true') await summary.click()
}

async function advanceToReview(page, credential) {
  const next = page.getByRole('button', { name: 'Next', exact: true })
  if (!await next.isVisible()) return
  await next.click()
  await page.waitForURL((url) => url.searchParams.get('step') === 'reviewOrder', { timeout: TIMEOUT_MS })
  assertMerchantUrl(page.url())
  await expandSummary(page)
  await page.getByText(new RegExp(`^x+${String(credential.network_token).slice(-4)}$`)).waitFor({ state: 'visible' })
  const expiry = `${String(credential.exp_month).padStart(2, '0')} / ${String(credential.exp_year).slice(-2)}`
  await page.getByText(expiry, { exact: true }).waitFor({ state: 'visible' })
}
