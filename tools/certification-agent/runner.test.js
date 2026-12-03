import { CERTIFICATION_PURCHASE, CERTIFICATION_PURCHASES } from "../../server/certification-purchase.js";
import assert from 'node:assert/strict'
import test from 'node:test'
import { CHECKOUT_URL, createCertificationRunner, validatePaymentInput } from './runner.js'

const donor = { firstName: 'Test', lastName: 'User', email: 'test@example.invalid', country: 'DE', postalCode: '10115' }
const credential = {
  status: 'COMPLETED',
  network_token: '0000000000000000',
  exp_month: '12',
  exp_year: '2099',
  cryptogram: { type: 'DAVV', value: '123' },
}

test('only completed DAVV credentials with network token data pass validation', () => {
  assert.doesNotThrow(() => validatePaymentInput(credential, donor, 'reference'))
  assert.doesNotThrow(() => validatePaymentInput({ ...credential,
    cryptogram: { ...credential.cryptogram, expires_at: null } }, donor, 'reference'))
  for (const mutation of [
    { status: 'PENDING' },
    { network_token: undefined },
    { exp_month: '13' },
    { exp_year: '2000' },
    { cryptogram: { type: 'TAVV', value: '123' } },
    { cryptogram: { type: 'DAVV', value: '1234' } },
    { cryptogram: { type: 'DAVV', value: '123', expires_at: '2000-01-01T00:00:00Z' } },
    { cryptogram: { type: 'DAVV', value: '123', expires_at: 'invalid' } },
  ]) {
    assert.throws(() => validatePaymentInput({ ...credential, ...mutation }, donor, 'reference'))
  }
})

test('show never launches an unopened checkout', async () => {
  const runner = createCertificationRunner({ launch: () => assert.fail('show must not launch') })
  const before = runner.status()
  await assert.rejects(runner.show(), { code: 'CHECKOUT_NOT_OPEN' })
  assert.deepEqual(runner.status(), before)
})

test('checkout readiness opens one separate blank Chrome window without merchant navigation', async () => {
  const { runner, calls } = ownedWindow()
  const results = await Promise.all([runner.checkBrowser(), runner.checkBrowser()])
  assert.equal(results.every((result) => result.ready), true)
  assert.equal(calls.filter((call) => call === 'launch owned Chrome').length, 1)
  assert.equal(calls.some((call) => Array.isArray(call) && call[0] === 'navigate'), false)
  assert.equal(runner.status().paymentAttempted, false)
})

test('prepare reuses the owned window and repeated preparation does not create another browser', async () => {
  const { runner, calls } = ownedWindow()
  await runner.checkBrowser()
  assert.equal((await runner.prepare()).phase, 'ready')
  assert.equal((await runner.prepare()).phase, 'ready')
  assert.equal(calls.filter((call) => call === 'launch owned Chrome').length, 1)
  assert.deepEqual(calls.filter((call) => Array.isArray(call) && call[0] === 'navigate'), [['navigate', CHECKOUT_URL]])
  const before = runner.status()
  assert.deepEqual(await runner.show(), before)
  await runner.close()
  assert.equal(calls.includes('close owned browser'), true)
  await assert.rejects(runner.show(), { code: 'CHECKOUT_NOT_OPEN' })
})

test('launch failure returns safe browser setup guidance without debugging requirements', async () => {
  const runner = createCertificationRunner({ launch: async () => { throw new Error('private launch details') } })
  const result = await runner.checkBrowser()
  assert.equal(result.ready, false)
  assert.equal(result.blocker, 'browser_unavailable')
  assert.match(result.detail, /Google Chrome is installed/)
  assert.doesNotMatch(result.detail, /private|remote-debugging|9222/)
})

test('merchant invalid fields and visible card validation errors block before the Buy now click', async () => {
  for (const options of [{ invalidField: true }, { preClickError: true }]) {
    const { runner, calls } = ownedWindow(options)
    await runner.prepare()
    const result = await runner.pay({ credential, donor, transactionReferenceId: 'reference' })
    assert.equal(result.phase, 'blocked')
    assert.equal(result.blocker, 'merchant_validation_rejected')
    assert.equal(result.paymentAttempted, false)
    assert.equal(result.paymentSubmitted, false)
    assert.equal(calls.includes('buy'), false)
  }
})

test('empty or truncated retained payment input blocks before the Buy now click', async () => {
  const { runner, calls } = ownedWindow({ mismatchedField: true })
  await runner.prepare()
  const result = await runner.pay({ credential, donor, transactionReferenceId: 'reference' })
  assert.equal(result.phase, 'blocked')
  assert.equal(result.blocker, 'payment_form_not_verified')
  assert.equal(result.paymentAttempted, false)
  assert.equal(calls.includes('buy'), false)
})

test('a completed Buy now click retains unverified outcome and cannot be repeated', async () => {
  const { runner, calls } = ownedWindow()
  await runner.prepare()
  const input = { credential, donor, transactionReferenceId: 'reference' }
  const result = await runner.pay(input)
  assert.equal(result.phase, 'submitted')
  assert.equal(result.outcomeVerified, false)
  assert.equal(result.paymentAttempted, true)
  assert.equal(result.paymentButtonClicked, true)
  assert.equal(calls.filter((call) => call === 'buy').length, 1)
  await assert.rejects(runner.pay(input))
  assert.equal(calls.filter((call) => call === 'buy').length, 1)
})

test('visible post-click card rejection is reported without success or automatic retry', async () => {
  const { runner, calls } = ownedWindow({ postClickError: true })
  await runner.prepare()
  const input = { credential, donor, transactionReferenceId: 'reference' }
  const result = await runner.pay(input)
  assert.equal(result.phase, 'rejected')
  assert.equal(result.blocker, 'merchant_validation_rejected')
  assert.equal(result.paymentAttempted, true)
  assert.equal(result.paymentSubmitted, false)
  assert.equal(result.paymentButtonClicked, true)
  assert.equal(result.outcomeVerified, false)
  await assert.rejects(runner.pay(input))
  assert.equal(calls.filter((call) => call === 'buy').length, 1)
})


test('checkout rejects a different product, quantity, currency, total, or destination before payment', async () => {
  for (const options of [{ currency: 'USD' }, { quantity: '2' }, { total: '€25.00' }, { total: '$25.00' },
    { merchantUrl: 'https://example.invalid/checkout' }, { merchantUrl: 'https://www.cleverbridge.com/other' },
    { productMissing: true }]) {
    const { runner, calls } = ownedWindow(options)
    assert.equal((await runner.prepare()).phase, 'blocked')
    assert.equal(calls.includes('buy'), false)
  }
})

test('the known Cleverbridge redirect accepts the loaded EUR currency without selecting it again', async () => {
  const { runner, calls } = ownedWindow({ merchantUrl: 'https://www.cleverbridge.com/nbcx/1736/checkout/steps/visa_demo?id=fixture' })
  const result = await runner.prepare()
  assert.equal(result.phase, 'ready')
  assert.equal(result.amount, '300.00')
  assert.equal(result.productName, 'Fortress Defense Ultimate')
  assert.match(result.billingModel, /renews automatically/)
  assert.equal(calls.some((call) => Array.isArray(call) && call[0] === 'currency'), false)
  assert.deepEqual(calls.filter((call) => Array.isArray(call) && ['currency ready', 'EUR option ready'].includes(call[0])),
    [['currency ready', 'visible'], ['EUR option ready', 'attached']])
})

test('checkout waits for the asynchronous EUR update before checking the form', async () => {
  const { runner, calls } = ownedWindow({ delayedCurrency: true })
  assert.equal((await runner.prepare()).phase, 'ready')
  const selected = calls.findIndex((call) => Array.isArray(call) && call[0] === 'currency')
  assert.ok(selected >= 0)
  assert.ok(calls.indexOf('wait for EUR total') > selected)
  assert.ok(calls.indexOf('select credit card') > calls.indexOf('wait for EUR total'))
  assert.equal(calls.includes('buy'), false)
})

test('checkout maps token, expiry, DAVV, country, and postal code to Cleverbridge fields', async () => {
  const { runner, calls } = ownedWindow()
  await runner.prepare()
  await runner.pay({ credential, donor, transactionReferenceId: 'reference' })
  assert.deepEqual(calls.filter((call) => Array.isArray(call) && call[0] === 'card field'), [
    ['card field', 'Card number', credential.network_token],
    ['card field', 'Expiration date', '1299'],
    ['card field', 'Security code (CVC)', credential.cryptogram.value],
  ])
  assert.deepEqual(calls.filter((call) => Array.isArray(call) && call[0] === 'billing field'), [
    ['billing field', 'Country', 'DE'], ['billing field', 'First name', donor.firstName],
    ['billing field', 'Last name', donor.lastName], ['billing field', 'Email', donor.email],
    ['billing field', 'Zip/Postal code', donor.postalCode],
  ])
})

test('missing country or postal code blocks before payment fields or submission', async () => {
  for (const mutation of [{ country: undefined }, { country: 'Germany' }, { postalCode: '' }]) {
    const { runner, calls } = ownedWindow()
    await runner.prepare()
    assert.equal((await runner.pay({ credential, donor: { ...donor, ...mutation }, transactionReferenceId: 'reference' })).phase, 'blocked')
    assert.equal(calls.includes('buy'), false)
  }
})


test('European checkout advances through review before the single final click', async () => {
  const { runner, calls } = ownedWindow({ reviewRequired: true, postalVisible: false })
  assert.equal((await runner.prepare()).phase, 'ready')
  const result = await runner.pay({ credential, donor, transactionReferenceId: 'reference' })
  assert.equal(result.phase, 'submitted')
  assert.deepEqual(calls.filter((call) => ['next', 'buy'].includes(call)), ['next', 'buy'])
  assert.equal(calls.some((call) => Array.isArray(call) && call[1] === 'Zip/Postal code'), false)
})


test('the direct payment button tolerates the merchant icon spacer', async () => {
  const { runner } = ownedWindow({ paymentButtonText: '\u200b Buy now' })
  await runner.prepare()
  assert.equal((await runner.pay({ credential, donor, transactionReferenceId: 'reference' })).phase, 'submitted')
})

for (const summaryMode of ['absent', 'hidden', 'expanded', 'collapsed']) {
  test(`checkout preparation supports the ${summaryMode} order-summary toggle`, async () => {
    const { runner, calls } = ownedWindow({ summaryMode })
    const result = await runner.prepare()
    assert.equal(result.phase, 'ready')
    assert.equal(calls.filter((call) => call === 'expand summary').length, summaryMode === 'collapsed' ? 1 : 0)
    assert.equal(calls.includes('buy'), false)
  })
}

test('desktop checkout without a summary toggle still rejects an incorrect total', async () => {
  const { runner, calls } = ownedWindow({ summaryMode: 'absent', total: '€25.00' })
  assert.equal((await runner.prepare()).phase, 'blocked')
  assert.equal(calls.includes('buy'), false)
})

function ownedWindow({ invalidField = false, mismatchedField = false, preClickError = false, postClickError = false,
  reviewRequired = false, postalVisible = true, paymentButtonText = 'Buy now', currency = 'EUR', quantity = '1',
  delayedCurrency = false, purchase = CERTIFICATION_PURCHASE, total = `€${purchase.amount}`, merchantUrl = purchase.checkoutUrl, productMissing = false, summaryMode = 'expanded' } = {}) {
  const calls = []
  let closed = false
  let clicked = false
  let connected = true
  let review = false
  let currencySettled = !delayedCurrency
  const locator = {
    waitFor: async () => {}, isVisible: async () => postalVisible, isChecked: async () => true,
    click: async () => {}, check: async () => { calls.push('select credit card') },
    fill: async () => {}, selectOption: async () => {},
    getAttribute: async () => invalidField ? 'true' : 'false',
    evaluate: async (callback, expected) => callback({ validity: { valid: true },
      value: expected === undefined ? '' : mismatchedField ? expected.slice(0, -1) : expected.replace(/(.{4})/g, '$1 '),
    }, expected),
  }
  const summaryLocator = {
    isVisible: async () => ['expanded', 'collapsed'].includes(summaryMode),
    getAttribute: async () => {
      if (['absent', 'hidden'].includes(summaryMode)) throw new Error('locator.getAttribute: Timeout 20000ms exceeded.')
      return summaryMode === 'expanded' ? 'true' : 'false'
    },
    click: async () => { calls.push('expand summary'); summaryMode = 'expanded' },
  }
  const errorVisible = () => preClickError || clicked && postClickError
  const errorLocator = {
    count: async () => errorVisible() ? 1 : 0,
    first: () => ({ waitFor: async () => { if (!errorVisible()) throw new Error('Not visible') } }),
  }
  const frame = {
    getByRole: (_role, { name }) => ({ ...locator, fill: async (value) => calls.push(['card field', name, value]) }),
    locator: () => errorLocator,
  }
  const page = {
    isClosed: () => closed,
    close: async () => { closed = true; calls.push('close checkout') },
    bringToFront: async () => { calls.push('foreground checkout') },
    setDefaultTimeout: () => {}, goto: async (url) => { calls.push(['navigate', url]) },
    url: () => review ? `${merchantUrl}&step=reviewOrder` : merchantUrl,
    waitForFunction: async () => { calls.push('wait for EUR total'); currencySettled = true },
    waitForLoadState: async () => {},
    waitForURL: async () => { review = true },
    getByTestId: () => ({ ...locator, innerText: async () => paymentButtonText, click: async () => { clicked = true; calls.push('buy') } }),
    frameLocator: (selector) => { calls.push(['payment frame', selector]); return frame },
    locator: (selector) => selector === 'button[aria-expanded]'
      ? { filter: () => summaryLocator }
      : selector === '#currency-dropdown'
      ? { ...locator, waitFor: async (options) => calls.push(['currency ready', options.state]),
        locator: (optionSelector) => { assert.equal(optionSelector, 'option[value="EUR"]'); return { waitFor: async (options) => calls.push(['EUR option ready', options.state]) } }, selectOption: async (value) => calls.push(['currency', value]), inputValue: async () => currencySettled ? currency : 'USD' }
      : { ...locator, filter: () => locator },
    getByRole: (_role, { name }) => {
      if (name === 'Next') return { ...locator, isVisible: async () => reviewRequired && !review, click: async () => { calls.push('next') } }
      if (name === 'Buy now') return { ...locator, click: async () => { clicked = true; calls.push('buy') } }
      if (name === 'Quantity') return { ...locator, inputValue: async () => quantity }
      if (name === 'Total:') return { evaluateAll: async () => [`Total:\n${total}`, `Total:\n${total}`] }
      return { ...locator, fill: async (value) => calls.push(['billing field', name, value]),
        selectOption: async (value) => calls.push(['billing field', name, value]) }
    },
    getByText: (text) => ({ ...locator, isVisible: async () => quantity === '1', waitFor: async () => { if (productMissing || typeof text === 'string' && text.includes('Fortress Defense') && text !== `${purchase.productName} - Visa demo`) throw new Error('Wrong product') } }),
  }
  const browser = {
    isConnected: () => connected,
    newContext: async (options) => {
      assert.deepEqual(options, { viewport: null }); calls.push('new context')
      return { newPage: async () => { calls.push('new page'); return page } }
    },
    close: async () => { connected = false; closed = true; calls.push('close owned browser') },
  }
  const runner = createCertificationRunner({
    purchase,
    launch: async (options) => {
      assert.deepEqual(options, { channel: 'chrome', headless: false, timeout: 20000 })
      calls.push('launch owned Chrome'); return browser
    },
  })
  return { runner, calls, page }
}


for (const purchase of CERTIFICATION_PURCHASES) {
  test(`EUR ${purchase.amount} opens its cart and checks its product and total`, async () => {
    const { runner, calls } = ownedWindow({ purchase });
    const result = await runner.prepare();
    assert.equal(result.phase, "ready");
    assert.equal(result.amount, purchase.amount);
    assert.equal(result.productName, purchase.productName);
    assert.equal(result.evidence.totalText, `EUR ${purchase.amount}`);
    assert.deepEqual(calls.filter((call) => Array.isArray(call) && call[0] === "navigate"), [["navigate", purchase.checkoutUrl]]);
    assert.equal(calls.includes("buy"), false);
  });
  test(`EUR ${purchase.amount} rejects a different cart total`, async () => {
    const { runner, calls } = ownedWindow({ purchase, total: purchase.amount === "25.00" ? "€300.00" : "€25.00" });
    assert.equal((await runner.prepare()).phase, "blocked");
    assert.equal(calls.includes("buy"), false);
  });
}
