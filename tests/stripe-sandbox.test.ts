import Stripe from "stripe"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { createStoreFn } from "../src/index.js"

const STRIPE_SECRET_KEY = import.meta.env.STRIPE_SECRET_KEY
const hasStripeTestKey = Boolean(STRIPE_SECRET_KEY?.startsWith("sk_test_"))

describe.skipIf(!hasStripeTestKey)("store-fn stripe sandbox", () => {
  let client: Stripe
  const runId = Date.now()
  const created = { products: [] as string[], features: [] as string[], meters: [] as string[] }

  beforeAll(() => {
    client = new Stripe(STRIPE_SECRET_KEY ?? "")
  })

  afterAll(async () => {
    for (const productId of created.products) {
      await client.products.update(productId, { active: false }).catch(() => {})
    }
    for (const featureId of created.features) {
      await client.entitlements.features.update(featureId, { active: false }).catch(() => {})
    }
    for (const meterId of created.meters) {
      await client.billing.meters.deactivate(meterId).catch(() => {})
    }
  })

  function defineStore() {
    const store = createStoreFn({ provider: "stripe", client })
    store.defineMeter({
      key: "invocations",
      display_name: `store-fn invocations ${runId}`,
      event_name: `store_fn_invocation_${runId}`,
      default_aggregation: { formula: "count" },
    })
    store.defineBenefit({
      key: `store-fn-support-${runId}`,
      name: "store-fn priority support",
    })
    store.defineProduct({
      key: `store-fn-pro-${runId}`,
      name: "store-fn Pro Plan",
      benefits: [`store-fn-support-${runId}`],
      prices: [
        { currency: "usd", unit_amount: 29.99, recurring: { interval: "month" } },
        {
          currency: "usd",
          billing_scheme: "tiered",
          tiers_mode: "graduated",
          tiers: [
            { up_to: 1000, unit_amount: 0 },
            { up_to: "inf", unit_amount: 0.1 },
          ],
          recurring: { interval: "month", usage_type: "metered", meter: "invocations" },
        },
      ],
    })
    return store
  }

  it("syncs meters, features, products, and prices, then reuses them", async () => {
    const first = await defineStore().push()
    const product = first.updatedProducts[0]
    expect(product).toBeDefined()
    if (!product) return

    created.products.push(product.id)
    created.features.push(...product.features.map((feature) => feature.id))
    const meterId = product.prices[1]?.recurring?.meter
    if (meterId) created.meters.push(meterId)

    expect(product.default_price).toBe(product.prices[0]?.id)
    expect(product.prices[0]?.unit_amount).toBe(2999)
    expect(meterId).toMatch(/^mtr_/)
    expect(product.prices[1]?.tiers?.map((tier) => tier.unit_amount)).toEqual([0, 10])

    const attached = []
    for await (const item of client.products.listFeatures(product.id)) attached.push(item)
    expect(attached.map((item) => item.entitlement_feature.lookup_key)).toEqual([
      `store-fn-support-${runId}`,
    ])

    const second = await defineStore().push()
    expect(second.updatedProducts[0]?.id).toBe(product.id)
    expect(second.updatedProducts[0]?.prices.map((price) => price.id)).toEqual(
      product.prices.map((price) => price.id),
    )
  }, 60000)
})
