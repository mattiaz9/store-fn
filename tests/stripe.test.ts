import { mkdtemp, readFile, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import Stripe from "stripe"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { createStoreFn, writeStripeProductsToFile } from "../src/index.js"
import { stripeFingerprintKey } from "../src/stripe.js"

import type { Polar } from "@polar-sh/sdk"

type Metadata = { [k: string]: string }

function page<T>(items: T[]): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]: () => {
      const iterator = items[Symbol.iterator]()
      return { next: () => Promise.resolve(iterator.next()) }
    },
  }
}

function mergeMetadata(existing: Metadata, update: unknown): Metadata {
  const merged = { ...existing, ...((update ?? {}) as Metadata) }
  return Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== ""))
}

function createMemoryStripe() {
  const meters: Stripe.Billing.Meter[] = []
  const features: Stripe.Entitlements.Feature[] = []
  const products: Stripe.Product[] = []
  const prices: Stripe.Price[] = []
  const productFeatures: Array<{ id: string; product: string; feature: string }> = []
  const calls: string[] = []
  let nextId = 1
  const id = (prefix: string) => `${prefix}_${nextId++}`

  const find = <T extends { id: string }>(items: T[], itemId: string) => {
    const item = items.find((candidate) => candidate.id === itemId)
    if (!item) throw new Error(`missing ${itemId}`)
    return item
  }

  const client = {
    Decimal: Stripe.Decimal,
    billing: {
      meters: {
        list: () => page(meters),
        create: (params: Stripe.Billing.MeterCreateParams) => {
          calls.push("meters.create")
          const meter = {
            id: id("mtr"),
            object: "billing.meter",
            status: "active",
            display_name: params.display_name,
            event_name: params.event_name,
            default_aggregation: params.default_aggregation,
            customer_mapping: params.customer_mapping ?? {
              type: "by_id",
              event_payload_key: "stripe_customer_id",
            },
            value_settings: params.value_settings ?? { event_payload_key: "value" },
            event_time_window: params.event_time_window ?? null,
          } as Stripe.Billing.Meter
          meters.push(meter)
          return meter
        },
        update: (meterId: string, params: Stripe.Billing.MeterUpdateParams) => {
          calls.push("meters.update")
          return Object.assign(find(meters, meterId), params)
        },
        reactivate: (meterId: string) => {
          calls.push("meters.reactivate")
          return Object.assign(find(meters, meterId), { status: "active" })
        },
      },
    },
    entitlements: {
      features: {
        list: () => page(features),
        create: (params: Stripe.Entitlements.FeatureCreateParams) => {
          calls.push("features.create")
          const feature = {
            id: id("feat"),
            object: "entitlements.feature",
            active: true,
            livemode: false,
            lookup_key: params.lookup_key,
            name: params.name,
            metadata: mergeMetadata({}, params.metadata),
          } as Stripe.Entitlements.Feature
          features.push(feature)
          return feature
        },
        update: (featureId: string, params: Stripe.Entitlements.FeatureUpdateParams) => {
          calls.push("features.update")
          const feature = find(features, featureId)
          return Object.assign(feature, params, {
            metadata: mergeMetadata(feature.metadata, params.metadata),
          })
        },
      },
    },
    products: {
      list: () => page(products),
      create: (params: Stripe.ProductCreateParams) => {
        calls.push("products.create")
        const product = {
          ...params,
          id: id("prod"),
          object: "product",
          active: true,
          default_price: null,
          metadata: mergeMetadata({}, params.metadata),
        } as unknown as Stripe.Product
        products.push(product)
        return product
      },
      update: (productId: string, params: Stripe.ProductUpdateParams) => {
        calls.push("products.update")
        const product = find(products, productId)
        return Object.assign(product, params, {
          metadata: mergeMetadata(product.metadata, params.metadata),
        })
      },
      listFeatures: (productId: string) =>
        page(
          productFeatures
            .filter((item) => item.product === productId)
            .map((item) => ({
              id: item.id,
              object: "product_feature",
              entitlement_feature: find(features, item.feature),
            })),
        ),
      createFeature: (productId: string, params: Stripe.ProductCreateFeatureParams) => {
        calls.push("products.createFeature")
        productFeatures.push({
          id: id("prodft"),
          product: productId,
          feature: params.entitlement_feature,
        })
      },
      deleteFeature: (productId: string, attachmentId: string) => {
        calls.push("products.deleteFeature")
        const index = productFeatures.findIndex(
          (item) => item.product === productId && item.id === attachmentId,
        )
        productFeatures.splice(index, 1)
      },
    },
    prices: {
      list: (params: Stripe.PriceListParams) =>
        page(
          prices.filter(
            (price) =>
              price.product === params.product &&
              (params.active === undefined || price.active === params.active),
          ),
        ),
      create: (params: Stripe.PriceCreateParams) => {
        calls.push("prices.create")
        const { expand: _expand, transfer_lookup_key: _transfer, ...rest } = params
        const price = {
          ...rest,
          id: id("price"),
          object: "price",
          active: true,
          metadata: mergeMetadata({}, params.metadata),
        } as unknown as Stripe.Price
        prices.push(price)
        return price
      },
      update: (priceId: string, params: Stripe.PriceUpdateParams) => {
        calls.push("prices.update")
        const price = find(prices, priceId)
        const { expand: _expand, transfer_lookup_key: _transfer, ...rest } = params
        return Object.assign(price, rest, {
          metadata: mergeMetadata(price.metadata, params.metadata),
        })
      },
    },
  }

  return {
    client: client as unknown as Stripe,
    meters,
    features,
    products,
    prices,
    productFeatures,
    calls,
  }
}

function defineProPlan(store: ReturnType<typeof createStripeStoreFor>, overageDollars = 0.1) {
  store.defineMeter({
    key: "invocations",
    display_name: "Invocations",
    event_name: "invocation",
    default_aggregation: { formula: "count" },
  })
  store.defineBenefit({
    key: "priority-support",
    name: "Priority support",
  })
  return store.defineProduct({
    key: "pro",
    name: "Pro Plan",
    description: "1,000 invocations included",
    benefits: ["priority-support"],
    prices: [
      {
        currency: "usd",
        unit_amount: 29.99,
        recurring: { interval: "month" },
      },
      {
        currency: "usd",
        billing_scheme: "tiered",
        tiers_mode: "graduated",
        tiers: [
          { up_to: 1000, unit_amount: 0 },
          { up_to: "inf", unit_amount: overageDollars },
        ],
        recurring: { interval: "month", usage_type: "metered", meter: "invocations" },
      },
    ],
  })
}

function createStripeStoreFor(client: Stripe) {
  return createStoreFn({ provider: "stripe", client })
}

describe("createStoreFn provider", () => {
  it("throws when provider is missing", () => {
    expect(() =>
      createStoreFn({ client: {} } as unknown as Parameters<typeof createStoreFn>[0]),
    ).toThrow('createStoreFn needs provider "polar" or "stripe", got undefined')
  })

  it("exposes the provider on the store", () => {
    expect(createStripeStoreFor({} as Stripe).provider).toBe("stripe")
  })

  it("types definitions by provider", () => {
    const stripeStore = createStripeStoreFor({} as Stripe)
    const polarStore = createStoreFn({
      provider: "polar",
      client: {} as Polar,
      organizationId: "org_test",
    })

    stripeStore.defineProduct({
      key: "stripe-shape",
      name: "Stripe shape",
      // @ts-expect-error -- Polar price fields are not valid on a Stripe store
      prices: [{ amountType: "fixed", priceAmount: 10 }],
    })
    // @ts-expect-error -- Polar benefit types are not valid on a Stripe store
    stripeStore.defineBenefit({ key: "flag", type: "feature_flag", description: "Flag" })
    polarStore.defineProduct({
      key: "polar-shape",
      name: "Polar shape",
      // @ts-expect-error -- Stripe price fields are not valid on a Polar store
      prices: [{ currency: "usd", unit_amount: 10 }],
    })
    // @ts-expect-error -- provider is required
    expect(() => createStoreFn({ client: {} as Stripe })).toThrow()
  })
})

describe("stripe defineProduct", () => {
  it("converts dollar amounts to cents and stores key in metadata", () => {
    const store = createStripeStoreFor({} as Stripe)
    const product = store.defineProduct({
      key: "pro",
      name: "Pro Plan",
      metadata: { seats: 5 },
      prices: [
        { currency: "usd", unit_amount: 29.99 },
        {
          currency: "usd",
          custom_unit_amount: { enabled: true, minimum: 5, maximum: 1000, preset: 25 },
        },
        {
          currency: "usd",
          billing_scheme: "tiered",
          tiers_mode: "graduated",
          tiers: [
            { up_to: 1000, unit_amount: 0, flat_amount: 10 },
            { up_to: "inf", unit_amount: 0.001 },
          ],
          recurring: { interval: "month", usage_type: "metered", meter: "invocations" },
        },
      ],
    })

    expect(product.metadata).toEqual({ key: "pro", seats: 5 })
    expect(product.prices[0]?.unit_amount).toBe(2999)
    expect(product.prices[1]?.custom_unit_amount).toEqual({
      enabled: true,
      minimum: 500,
      maximum: 100000,
      preset: 2500,
    })
    expect(product.prices[2]?.tiers).toEqual([
      { up_to: 1000, unit_amount: 0, flat_amount: 1000 },
      { up_to: "inf", unit_amount: 0.1 },
    ])
    expect(product.prices[2]?.recurring?.meter).toBe("invocations")
  })
})

describe("stripe push", () => {
  it("creates meters, features, products, and prices with resolved ids", async () => {
    const stripe = createMemoryStripe()
    const store = createStripeStoreFor(stripe.client)
    defineProPlan(store)

    const result = await store.push()
    const product = result.updatedProducts[0]

    expect(stripe.meters).toHaveLength(1)
    expect(stripe.features[0]?.lookup_key).toBe("priority-support")
    expect(stripe.features[0]?.metadata).toEqual({ key: "priority-support" })
    expect(stripe.products[0]?.metadata).toEqual({ key: "pro" })
    expect(stripe.prices).toHaveLength(2)
    expect(stripe.prices[0]?.unit_amount).toBe(2999)
    expect(stripe.prices[1]?.recurring?.meter).toBe(stripe.meters[0]?.id)
    expect(stripe.prices[1]?.tiers).toEqual([
      { up_to: 1000, unit_amount: 0 },
      { up_to: "inf", unit_amount: 10 },
    ])
    expect(stripe.prices.every((price) => price.metadata[stripeFingerprintKey])).toBe(true)
    expect(stripe.products[0]?.default_price).toBe(stripe.prices[0]?.id)
    expect(stripe.productFeatures).toEqual([
      expect.objectContaining({ product: product?.id, feature: stripe.features[0]?.id }),
    ])

    expect(product?.prices.map((price) => price.id)).toEqual(stripe.prices.map((p) => p.id))
    expect(product?.features.map((feature) => feature.lookup_key)).toEqual(["priority-support"])
  })

  it("reuses unchanged prices on the next push", async () => {
    const stripe = createMemoryStripe()
    const first = createStripeStoreFor(stripe.client)
    defineProPlan(first)
    await first.push()

    const second = createStripeStoreFor(stripe.client)
    defineProPlan(second)
    stripe.calls.length = 0
    await second.push()

    expect(stripe.meters).toHaveLength(1)
    expect(stripe.features).toHaveLength(1)
    expect(stripe.products).toHaveLength(1)
    expect(stripe.prices).toHaveLength(2)
    expect(stripe.prices.every((price) => price.active)).toBe(true)
    expect(stripe.calls).not.toContain("prices.create")
    expect(stripe.calls).not.toContain("products.createFeature")
  })

  it("archives a changed price and creates its replacement", async () => {
    const stripe = createMemoryStripe()
    const first = createStripeStoreFor(stripe.client)
    defineProPlan(first, 0.1)
    await first.push()
    const oldMetered = stripe.prices[1]

    const second = createStripeStoreFor(stripe.client)
    defineProPlan(second, 0.2)
    const result = await second.push()

    expect(stripe.prices).toHaveLength(3)
    expect(oldMetered?.active).toBe(false)
    expect(stripe.prices[0]?.active).toBe(true)
    expect(stripe.prices[2]?.tiers?.[1]?.unit_amount).toBe(20)
    expect(result.updatedProducts[0]?.prices.map((price) => price.id)).toEqual([
      stripe.prices[0]?.id,
      stripe.prices[2]?.id,
    ])
  })

  it("leaves prices store-fn did not create untouched", async () => {
    const stripe = createMemoryStripe()
    const first = createStripeStoreFor(stripe.client)
    defineProPlan(first)
    await first.push()
    stripe.prices.push({
      id: "price_dashboard",
      object: "price",
      active: true,
      product: stripe.products[0]?.id,
      metadata: {},
    } as unknown as Stripe.Price)

    const second = createStripeStoreFor(stripe.client)
    defineProPlan(second)
    await second.push()

    expect(stripe.prices.find((price) => price.id === "price_dashboard")?.active).toBe(true)
  })

  it("sends fractional cents as unit_amount_decimal", async () => {
    const stripe = createMemoryStripe()
    const store = createStripeStoreFor(stripe.client)
    store.defineProduct({
      key: "tokens",
      name: "Tokens",
      prices: [{ currency: "usd", unit_amount: 0.0015 }],
    })

    await store.push()

    expect(stripe.prices[0]?.unit_amount).toBeUndefined()
    expect(String(stripe.prices[0]?.unit_amount_decimal)).toBe("0.15")
  })

  it("throws when an existing meter has a different aggregation", async () => {
    const stripe = createMemoryStripe()
    const first = createStripeStoreFor(stripe.client)
    first.defineMeter({
      key: "invocations",
      display_name: "Invocations",
      event_name: "invocation",
      default_aggregation: { formula: "count" },
    })
    await first.push()

    const second = createStripeStoreFor(stripe.client)
    second.defineMeter({
      key: "invocations",
      display_name: "Invocations",
      event_name: "invocation",
      default_aggregation: { formula: "sum" },
    })

    await expect(second.push()).rejects.toThrow(
      "Stripe meter for event 'invocation' has a different default_aggregation",
    )
  })

  it("updates the meter display name in place", async () => {
    const stripe = createMemoryStripe()
    const first = createStripeStoreFor(stripe.client)
    first.defineMeter({
      key: "invocations",
      display_name: "Invocations",
      event_name: "invocation",
      default_aggregation: { formula: "count" },
    })
    await first.push()

    const second = createStripeStoreFor(stripe.client)
    second.defineMeter({
      key: "invocations",
      display_name: "API invocations",
      event_name: "invocation",
      default_aggregation: { formula: "count" },
    })
    await second.push()

    expect(stripe.meters).toHaveLength(1)
    expect(stripe.meters[0]?.display_name).toBe("API invocations")
  })

  it("throws before product writes on an unknown meter key", async () => {
    const stripe = createMemoryStripe()
    const store = createStripeStoreFor(stripe.client)
    store.defineProduct({
      key: "pro",
      name: "Pro Plan",
      prices: [
        {
          currency: "usd",
          unit_amount: 0.1,
          recurring: { interval: "month", usage_type: "metered", meter: "missing" },
        },
      ],
    })

    await expect(store.push()).rejects.toThrow("Unknown meter key 'missing' on product 'Pro Plan'")
    expect(stripe.products).toHaveLength(0)
  })

  it("throws before product writes on an unknown benefit key", async () => {
    const stripe = createMemoryStripe()
    const store = createStripeStoreFor(stripe.client)
    store.defineProduct({
      key: "pro",
      name: "Pro Plan",
      benefits: ["missing"],
      prices: [{ currency: "usd", unit_amount: 10 }],
    })

    await expect(store.push()).rejects.toThrow(
      "Unknown benefit key 'missing' on product 'Pro Plan'",
    )
    expect(stripe.products).toHaveLength(0)
  })

  it("throws when a metered price has no meter", async () => {
    const stripe = createMemoryStripe()
    const store = createStripeStoreFor(stripe.client)
    store.defineProduct({
      key: "pro",
      name: "Pro Plan",
      prices: [
        {
          currency: "usd",
          unit_amount: 0.1,
          recurring: { interval: "month", usage_type: "metered" },
        },
      ],
    })

    await expect(store.push()).rejects.toThrow(
      "Metered price on product 'Pro Plan' needs 'recurring.meter'",
    )
  })

  it("detaches features and unsets metadata the config no longer has", async () => {
    const stripe = createMemoryStripe()
    const first = createStripeStoreFor(stripe.client)
    first.defineBenefit({ key: "priority-support", name: "Priority support" })
    first.defineProduct({
      key: "pro",
      name: "Pro Plan",
      metadata: { legacy: true },
      benefits: ["priority-support"],
      prices: [{ currency: "usd", unit_amount: 10 }],
    })
    await first.push()

    const second = createStripeStoreFor(stripe.client)
    second.defineProduct({
      key: "pro",
      name: "Pro Plan",
      prices: [{ currency: "usd", unit_amount: 10 }],
    })
    const result = await second.push()

    expect(stripe.productFeatures).toHaveLength(0)
    expect(stripe.products[0]?.metadata).toEqual({ key: "pro" })
    expect(result.updatedProducts[0]?.features).toEqual([])
  })

  it("keeps the config's typed metadata on the returned product", async () => {
    const stripe = createMemoryStripe()
    const store = createStripeStoreFor(stripe.client)
    store.defineProduct({
      key: "pro",
      name: "Pro Plan",
      metadata: { maxUsers: 5, featured: true },
      prices: [{ currency: "usd", unit_amount: 10 }],
    })

    const result = await store.push()

    expect(stripe.products[0]?.metadata).toEqual({ key: "pro", maxUsers: "5", featured: "true" })
    expect(result.updatedProducts[0]?.metadata).toEqual({
      key: "pro",
      maxUsers: 5,
      featured: true,
    })
  })

  it("maps virtual products without writing them to Stripe", async () => {
    const stripe = createMemoryStripe()
    const store = createStripeStoreFor(stripe.client)
    store.defineMeter({
      key: "invocations",
      display_name: "Invocations",
      event_name: "invocation",
      default_aggregation: { formula: "count" },
    })
    store.defineBenefit({ key: "priority-support", name: "Priority support" })
    store.defineProduct({
      virtual: true,
      key: "local-pro",
      name: "Local Pro",
      description: "Only in the generated file",
      metadata: { seats: 3 },
      benefits: ["priority-support"],
      prices: [
        { currency: "usd", unit_amount: 29.99, recurring: { interval: "month" } },
        {
          currency: "usd",
          billing_scheme: "tiered",
          tiers_mode: "graduated",
          tiers: [
            { up_to: 1000, unit_amount: 0 },
            { up_to: "inf", unit_amount: 0.0015 },
          ],
          recurring: { interval: "month", usage_type: "metered", meter: "invocations" },
        },
      ],
    })
    store.defineProduct({
      virtual: true,
      id: "explicit-id",
      key: "local-free",
      name: "Local Free",
      prices: [],
    })

    const result = await store.push()
    const [pro, free] = result.updatedProducts

    expect(stripe.products).toHaveLength(0)
    expect(stripe.prices).toHaveLength(0)
    expect(stripe.productFeatures).toHaveLength(0)

    expect(pro?.id).toBe("local-pro")
    expect(pro?.description).toBe("Only in the generated file")
    expect(pro?.metadata).toEqual({ key: "local-pro", seats: 3 })
    expect(pro?.default_price).toBe("local-pro_price_0")
    expect(pro?.features.map((feature) => feature.id)).toEqual([stripe.features[0]?.id])
    expect(pro?.prices[0]).toMatchObject({
      id: "local-pro_price_0",
      product: "local-pro",
      type: "recurring",
      unit_amount: 2999,
      recurring: { interval: "month", interval_count: 1, usage_type: "licensed" },
    })
    expect(pro?.prices[0]?.metadata).toEqual({})
    expect(pro?.prices[1]?.recurring?.meter).toBe(stripe.meters[0]?.id)
    expect(pro?.prices[1]?.billing_scheme).toBe("tiered")
    expect(pro?.prices[1]?.tiers?.[1]?.up_to).toBeNull()
    expect(pro?.prices[1]?.tiers?.[1]?.unit_amount).toBeNull()
    expect(String(pro?.prices[1]?.tiers?.[1]?.unit_amount_decimal)).toBe("0.15")
    expect(pro).not.toHaveProperty("virtual")

    expect(free?.id).toBe("explicit-id")
    expect(free?.prices).toEqual([])
    expect(free?.default_price).toBeNull()
  })

  it("throws for an unknown benefit key on a virtual product", async () => {
    const stripe = createMemoryStripe()
    const store = createStripeStoreFor(stripe.client)
    store.defineProduct({
      virtual: true,
      key: "local-pro",
      name: "Local Pro",
      benefits: ["missing"],
      prices: [],
    })

    await expect(store.push()).rejects.toThrow(
      "Unknown benefit key 'missing' on product 'Local Pro'",
    )
  })

  it("keeps typescript out of every Stripe payload", async () => {
    const stripe = createMemoryStripe()
    const store = createStripeStoreFor(stripe.client)
    store.defineMeter({
      key: "invocations",
      display_name: "Invocations",
      event_name: "invocation",
      default_aggregation: { formula: "count" },
      typescript: { variableName: "invocationsMeter" },
    })
    store.defineBenefit({
      key: "priority-support",
      name: "Priority support",
      typescript: { variableName: "prioritySupport" },
    })
    store.defineProduct({
      key: "pro",
      name: "Pro Plan",
      prices: [{ currency: "usd", unit_amount: 10 }],
      typescript: { variableName: "pro" },
    })

    const result = await store.push()

    expect(stripe.meters[0]).not.toHaveProperty("typescript")
    expect(stripe.features[0]).not.toHaveProperty("typescript")
    expect(stripe.products[0]).not.toHaveProperty("typescript")
    expect(result.updatedProducts[0]).not.toHaveProperty("typescript")
  })

  it("does not mutate the stored definition so a second push still resolves keys", async () => {
    const stripe = createMemoryStripe()
    const store = createStripeStoreFor(stripe.client)
    const product = defineProPlan(store)

    await store.push()
    await store.push()

    expect(product.prices[1]?.recurring?.meter).toBe("invocations")
    expect(stripe.prices).toHaveLength(2)
  })
})

describe("writeStripeProductsToFile", () => {
  let tempDir: string

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "store-fn-stripe-"))
  })

  afterAll(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it("writes Stripe products under typescript.variableName", async () => {
    const stripe = createMemoryStripe()
    const store = createStripeStoreFor(stripe.client)
    store.defineProduct({
      key: "pro",
      name: "Pro Plan",
      prices: [{ currency: "usd", unit_amount: 10 }],
      typescript: { variableName: "pro" },
    })
    const result = await store.push()

    const outputPath = join(tempDir, "products.ts")
    await writeStripeProductsToFile(result.updatedProducts, outputPath)
    const content = await readFile(outputPath, "utf-8")

    expect(content).toMatch(/export const pro =/)
    expect(content).toContain(stripe.products[0]?.id)
    expect(content).toContain(stripe.prices[0]?.id)
    expect(content).toContain("as const")
    expect(content).not.toContain("variableName")
  })

  it("writes virtual products with their config metadata and variable name", async () => {
    const stripe = createMemoryStripe()
    const store = createStripeStoreFor(stripe.client)
    store.defineProduct({
      virtual: true,
      key: "local-pro",
      name: "Local Pro",
      metadata: { seats: 3, featured: true },
      prices: [{ currency: "usd", unit_amount: 10 }],
      typescript: { variableName: "localPro" },
    })
    const result = await store.push()

    const outputPath = join(tempDir, "virtual-products.ts")
    await writeStripeProductsToFile(result.updatedProducts, outputPath)
    const content = await readFile(outputPath, "utf-8")

    expect(content).toMatch(/export const localPro =/)
    expect(content).toContain('id: "local-pro"')
    expect(content).toContain("seats: 3")
    expect(content).toContain("featured: true")
    expect(content).not.toContain("virtual")
    expect(content).not.toContain("variableName")
  })
})
