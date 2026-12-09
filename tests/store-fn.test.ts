import { Polar } from "@polar-sh/sdk"
import { describe, it, expect, beforeAll, afterAll } from "vitest"

import { createStoreFn } from "../src/index.js"
import { fetchPolarIterator } from "../src/utils.js"

import type { PolarStore } from "../src/index.js"

// Ensure globals are available
declare global {
  var polarClient: Polar
  var polarOrganizationId: string
}

const POLAR_API_KEY = import.meta.env.POLAR_ACCESS_TOKEN ?? ""
const POLAR_ORGANIZATION_ID = import.meta.env.POLAR_ORGANIZATION_ID ?? ""
const hasPolarEnv = Boolean(POLAR_API_KEY && POLAR_ORGANIZATION_ID)

describe.skipIf(!hasPolarEnv)("store-fn", () => {
  let polarClient: Polar
  let store: PolarStore
  const createdProductIds: string[] = []
  const createdBenefitIds: string[] = []
  const createdMeterIds: string[] = []

  beforeAll(() => {
    if (!POLAR_API_KEY || !POLAR_ORGANIZATION_ID) {
      throw new Error(
        "Missing required environment variables: POLAR_ACCESS_TOKEN or POLAR_ORGANIZATION_ID",
      )
    }

    polarClient = new Polar({
      accessToken: POLAR_API_KEY,
      server: "sandbox",
    })

    // Initialize global variables that push() uses
    globalThis.polarClient = polarClient
    globalThis.polarOrganizationId = POLAR_ORGANIZATION_ID

    store = createStoreFn({
      provider: "polar",
      client: polarClient,
      organizationId: POLAR_ORGANIZATION_ID,
    })
  })

  afterAll(async () => {
    // Clean up: archive all created products
    for (const productId of createdProductIds) {
      try {
        await polarClient.products.update({
          id: productId,
          productUpdate: {
            isArchived: true,
          },
        })
      } catch (error) {
        console.error(`Error archiving product ${productId}:`, error)
      }
    }

    for (const benefitId of createdBenefitIds) {
      try {
        await polarClient.benefits.delete({ id: benefitId })
      } catch (error) {
        console.error(`Error deleting benefit ${benefitId}:`, error)
      }
    }

    for (const meterId of createdMeterIds) {
      try {
        await polarClient.meters.update({
          id: meterId,
          meterUpdate: { isArchived: true },
        })
      } catch (error) {
        console.error(`Error archiving meter ${meterId}:`, error)
      }
    }
  })

  describe("defineProduct", () => {
    it("should define a product with fixed pricing", () => {
      const product = store.defineProduct({
        key: "test-fixed-product",
        name: "Test Fixed Product",
        description: "A test product with fixed pricing",
        prices: [
          {
            amountType: "fixed",
            priceAmount: 19.99,
            priceCurrency: "usd",
          },
        ],
      })

      expect(product).toBeDefined()
      expect(product.metadata?.key).toBe("test-fixed-product")
      const fixedPrice = product.prices[0]
      if (fixedPrice.amountType === "fixed") {
        expect(fixedPrice.priceAmount).toBe(1999) // Should be converted to cents
        expect(fixedPrice.priceCurrency).toBe("usd")
      }
    })

    it("should define a product with recurring interval", () => {
      const product = store.defineProduct({
        key: "test-recurring-product",
        name: "Test Recurring Product",
        description: "A test product with monthly recurring billing",
        recurringInterval: "month",
        recurringIntervalCount: 1,
        prices: [
          {
            amountType: "fixed",
            priceAmount: 29.99,
            priceCurrency: "usd",
          },
        ],
      })

      expect(product).toBeDefined()
      expect(product.recurringInterval).toBe("month")
      expect(product.recurringIntervalCount).toBe(1)
      const fixedPrice = product.prices[0]
      if (fixedPrice.amountType === "fixed") {
        expect(fixedPrice.priceAmount).toBe(2999)
      }
    })

    it("should define a product with custom pricing", () => {
      const product = store.defineProduct({
        key: "test-custom-product",
        name: "Test Custom Product",
        description: "A test product with custom pricing",
        prices: [
          {
            amountType: "custom",
            presetAmount: 50,
            minimumAmount: 10,
            maximumAmount: 100,
            priceCurrency: "usd",
          },
        ],
      })

      expect(product).toBeDefined()
      expect(product.prices[0].amountType).toBe("custom")
    })

    it("should define a product with free pricing", () => {
      const product = store.defineProduct({
        key: "test-free-product",
        name: "Test Free Product",
        description: "A test product with free pricing",
        prices: [
          {
            amountType: "fixed",
            priceAmount: 0,
          },
        ],
      })

      expect(product).toBeDefined()
      expect(product.prices[0].amountType).toBe("fixed")
      if (product.prices[0].amountType === "fixed") {
        expect(product.prices[0].priceAmount).toBe(0)
      }
    })

    it("should define a virtual product", () => {
      const product = store.defineProduct({
        key: "test-virtual-product",
        name: "Test Virtual Product",
        description: "A virtual product that doesn't sync to Polar",
        virtual: true,
        id: "virtual-test-123",
        prices: [
          {
            amountType: "fixed",
            priceAmount: 9.99,
            priceCurrency: "usd",
          },
        ],
      })

      expect(product).toBeDefined()
      expect(product.virtual).toBe(true)
      if ("id" in product && product.id) {
        expect(product.id).toBe("virtual-test-123")
      }
    })

    it("should include custom metadata", () => {
      const product = store.defineProduct({
        key: "test-metadata-product",
        name: "Test Metadata Product",
        description: "A product with custom metadata",
        prices: [
          {
            amountType: "fixed",
            priceAmount: 15.99,
            priceCurrency: "usd",
          },
        ],
        metadata: {
          maxUsers: 10,
          featureList: "feature1,feature2",
        },
      })

      expect(product.metadata?.key).toBe("test-metadata-product")
      expect(product.metadata?.maxUsers).toBe(10)
      expect(product.metadata?.featureList).toBe("feature1,feature2")
    })
  })

  describe("push", () => {
    it("should create a new product in Polar", async () => {
      const uniqueKey = `test-sync-create-${Date.now()}`
      store.defineProduct({
        key: uniqueKey,
        name: "Test Sync Create Product",
        description: "A product created via sync",
        prices: [
          {
            amountType: "fixed",
            priceAmount: 39.99,
            priceCurrency: "usd",
          },
        ],
      })

      await store.push()

      // Download all products from Polar to verify sync
      const products = await fetchPolarIterator(
        polarClient.products.list({
          organizationId: POLAR_ORGANIZATION_ID,
        }),
      )

      const createdProduct = products.find((p) => p.metadata?.key === uniqueKey)
      expect(createdProduct).toBeDefined()
      expect(createdProduct?.name).toBe("Test Sync Create Product")
      expect(createdProduct?.description).toBe("A product created via sync")

      // Verify prices match
      const fixedPrice = createdProduct?.prices.find((p) => p.amountType === "fixed")
      expect(fixedPrice).toBeDefined()
      if (fixedPrice && "priceAmount" in fixedPrice) {
        expect(fixedPrice.priceAmount).toBe(3999) // 39.99 * 100 cents
        expect(fixedPrice.priceCurrency).toBe("usd")
      }

      if (createdProduct?.id) {
        createdProductIds.push(createdProduct.id)
      }
    }, 30000)

    it("should update an existing product in Polar", async () => {
      // First, create a product
      const uniqueKey = `test-sync-update-${Date.now()}`
      store.defineProduct({
        key: uniqueKey,
        name: "Test Sync Update Product - Original",
        description: "Original description",
        prices: [
          {
            amountType: "fixed",
            priceAmount: 49.99,
            priceCurrency: "usd",
          },
        ],
      })

      await store.push()

      // Download products to verify creation
      let products = await fetchPolarIterator(
        polarClient.products.list({
          organizationId: POLAR_ORGANIZATION_ID,
        }),
      )

      const createdProduct = products.find((p) => p.metadata?.key === uniqueKey)
      expect(createdProduct).toBeDefined()
      expect(createdProduct?.name).toBe("Test Sync Update Product - Original")

      // Verify original prices match
      const originalPrice = createdProduct?.prices.find((p) => p.amountType === "fixed")
      expect(originalPrice).toBeDefined()
      if (originalPrice && "priceAmount" in originalPrice) {
        expect(originalPrice.priceAmount).toBe(4999) // 49.99 * 100 cents
        expect(originalPrice.priceCurrency).toBe("usd")
      }

      if (createdProduct?.id) {
        createdProductIds.push(createdProduct.id)
      }

      // Now update it
      store.defineProduct({
        key: uniqueKey,
        name: "Test Sync Update Product - Updated",
        description: "Updated description",
        prices: [
          {
            amountType: "fixed",
            priceAmount: 59.99,
            priceCurrency: "usd",
          },
        ],
      })

      await store.push()

      // Download products again to verify update
      products = await fetchPolarIterator(
        polarClient.products.list({
          organizationId: POLAR_ORGANIZATION_ID,
        }),
      )

      const updatedProduct = products.find((p) => p.metadata?.key === uniqueKey)

      expect(updatedProduct).toBeDefined()
      expect(updatedProduct?.name).toBe("Test Sync Update Product - Updated")
      expect(updatedProduct?.description).toBe("Updated description")

      // Verify updated prices match
      const updatedPrice = updatedProduct?.prices.find((p) => p.amountType === "fixed")
      expect(updatedPrice).toBeDefined()
      if (updatedPrice && "priceAmount" in updatedPrice) {
        expect(updatedPrice.priceAmount).toBe(5999) // 59.99 * 100 cents
        expect(updatedPrice.priceCurrency).toBe("usd")
      }
    }, 30000)

    it("should handle virtual products without syncing", async () => {
      const virtualKey = `test-virtual-sync-${Date.now()}`
      store.defineProduct({
        key: virtualKey,
        name: "Test Virtual Sync Product",
        description: "A virtual product",
        virtual: true,
        id: `virtual-${Date.now()}`,
        prices: [
          {
            amountType: "fixed",
            priceAmount: 9.99,
            priceCurrency: "usd",
          },
        ],
      })

      await store.push()

      // Download all products from Polar to verify virtual products are NOT synced
      const products = await fetchPolarIterator(
        polarClient.products.list({
          organizationId: POLAR_ORGANIZATION_ID,
        }),
      )

      // Virtual products should not exist in Polar
      const existsInPolar = products.some((p) => p.metadata?.key === virtualKey)
      expect(existsInPolar).toBe(false)
    }, 30000)

    it("should convert price amounts to cents correctly", async () => {
      const uniqueKey = `test-price-conversion-${Date.now()}`
      store.defineProduct({
        key: uniqueKey,
        name: "Test Price Conversion",
        description: "Testing price conversion to cents",
        prices: [
          {
            amountType: "fixed",
            priceAmount: 12.34, // Should become 1234 cents
            priceCurrency: "usd",
          },
        ],
      })

      await store.push()

      // Download all products from Polar to verify sync
      const products = await fetchPolarIterator(
        polarClient.products.list({
          organizationId: POLAR_ORGANIZATION_ID,
        }),
      )

      const product = products.find((p) => p.metadata?.key === uniqueKey)
      expect(product).toBeDefined()

      const price = product?.prices.find((p) => p.amountType === "fixed")
      expect(price).toBeDefined()
      // The price in Polar should be in cents
      if (price && "priceAmount" in price) {
        expect(price.priceAmount).toBe(1234) // 12.34 * 100 cents
        expect(price.priceCurrency).toBe("usd")
      }

      if (product?.id) {
        createdProductIds.push(product.id)
      }
    }, 30000)
  })

  describe("benefits", () => {
    it("creates a custom benefit and attaches it to a product", async () => {
      const store = createStoreFn({
        provider: "polar",
        client: polarClient,
        organizationId: POLAR_ORGANIZATION_ID,
      })
      const benefitKey = `test-benefit-attach-${Date.now()}`
      const productKey = `test-product-attach-${Date.now()}`

      store.defineBenefit({
        key: benefitKey,
        type: "custom",
        description: "Test attach benefit",
        properties: { note: "integration" },
      })
      store.defineProduct({
        key: productKey,
        name: "Test Benefit Attach Product",
        prices: [{ amountType: "fixed", priceAmount: 5, priceCurrency: "usd" }],
        benefits: [benefitKey],
      })

      const result = await store.push()
      const product = result.updatedProducts[0]
      if (product?.id) createdProductIds.push(product.id)
      if (product?.benefits[0]?.id) createdBenefitIds.push(product.benefits[0].id)

      expect(product?.benefits).toHaveLength(1)
      expect(product?.benefits[0]?.metadata.key).toBe(benefitKey)
    }, 30000)

    it("updates a benefit description on a second push", async () => {
      const benefitKey = `test-benefit-update-${Date.now()}`
      const productKey = `test-product-benefit-update-${Date.now()}`

      const first = createStoreFn({
        provider: "polar",
        client: polarClient,
        organizationId: POLAR_ORGANIZATION_ID,
      })
      first.defineBenefit({
        key: benefitKey,
        type: "custom",
        description: "Original benefit",
        properties: { note: null },
      })
      first.defineProduct({
        key: productKey,
        name: "Test Benefit Update Product",
        prices: [{ amountType: "fixed", priceAmount: 5, priceCurrency: "usd" }],
        benefits: [benefitKey],
      })
      const created = await first.push()
      if (created.updatedProducts[0]?.id) createdProductIds.push(created.updatedProducts[0].id)
      const benefitId = created.updatedProducts[0]?.benefits[0]?.id
      if (benefitId) createdBenefitIds.push(benefitId)

      const second = createStoreFn({
        provider: "polar",
        client: polarClient,
        organizationId: POLAR_ORGANIZATION_ID,
      })
      second.defineBenefit({
        key: benefitKey,
        type: "custom",
        description: "Updated benefit",
        properties: { note: null },
      })
      second.defineProduct({
        key: productKey,
        name: "Test Benefit Update Product",
        prices: [{ amountType: "fixed", priceAmount: 5, priceCurrency: "usd" }],
        benefits: [benefitKey],
      })
      const updated = await second.push()
      expect(updated.updatedProducts[0]?.benefits[0]?.description).toBe("Updated benefit")
    }, 30000)

    it("clears product attachments when benefits are omitted", async () => {
      const benefitKey = `test-benefit-clear-${Date.now()}`
      const productKey = `test-product-clear-${Date.now()}`

      const first = createStoreFn({
        provider: "polar",
        client: polarClient,
        organizationId: POLAR_ORGANIZATION_ID,
      })
      first.defineBenefit({
        key: benefitKey,
        type: "custom",
        description: "Clear-me benefit",
        properties: { note: null },
      })
      first.defineProduct({
        key: productKey,
        name: "Test Benefit Clear Product",
        prices: [{ amountType: "fixed", priceAmount: 5, priceCurrency: "usd" }],
        benefits: [benefitKey],
      })
      const created = await first.push()
      if (created.updatedProducts[0]?.id) createdProductIds.push(created.updatedProducts[0].id)
      if (created.updatedProducts[0]?.benefits[0]?.id) {
        createdBenefitIds.push(created.updatedProducts[0].benefits[0].id)
      }
      expect(created.updatedProducts[0]?.benefits).toHaveLength(1)

      const second = createStoreFn({
        provider: "polar",
        client: polarClient,
        organizationId: POLAR_ORGANIZATION_ID,
      })
      second.defineBenefit({
        key: benefitKey,
        type: "custom",
        description: "Clear-me benefit",
        properties: { note: null },
      })
      second.defineProduct({
        key: productKey,
        name: "Test Benefit Clear Product",
        prices: [{ amountType: "fixed", priceAmount: 5, priceCurrency: "usd" }],
      })
      const cleared = await second.push()
      expect(cleared.updatedProducts[0]?.benefits).toEqual([])
    }, 30000)

    it("leaves Polar benefits that are not in the store config", async () => {
      const orphan = await polarClient.benefits.create({
        type: "custom",
        description: `Orphan ${Date.now()}`,
        properties: { note: null },
      })
      createdBenefitIds.push(orphan.id)

      const store = createStoreFn({
        provider: "polar",
        client: polarClient,
        organizationId: POLAR_ORGANIZATION_ID,
      })
      store.defineProduct({
        key: `test-orphan-product-${Date.now()}`,
        name: "Test Orphan Product",
        prices: [{ amountType: "fixed", priceAmount: 5, priceCurrency: "usd" }],
      })
      const result = await store.push()
      if (result.updatedProducts[0]?.id) createdProductIds.push(result.updatedProducts[0].id)

      const fetched = await polarClient.benefits.get({ id: orphan.id })
      expect(fetched.id).toBe(orphan.id)
    }, 30000)

    it("throws when a product references a benefit key that was not defined", async () => {
      const store = createStoreFn({
        provider: "polar",
        client: polarClient,
        organizationId: POLAR_ORGANIZATION_ID,
      })
      const productKey = `test-missing-benefit-${Date.now()}`
      store.defineProduct({
        key: productKey,
        name: "Test Missing Benefit Product",
        prices: [{ amountType: "fixed", priceAmount: 5, priceCurrency: "usd" }],
        benefits: ["does-not-exist"],
      })

      try {
        await expect(store.push()).rejects.toThrow(
          "Unknown benefit key 'does-not-exist' on product 'Test Missing Benefit Product'",
        )
      } finally {
        const products = await fetchPolarIterator(
          polarClient.products.list({
            organizationId: POLAR_ORGANIZATION_ID,
          }),
        )
        const created = products.find((p) => p.metadata?.key === productKey)
        if (created?.id) createdProductIds.push(created.id)
      }
    }, 30000)
  })

  describe("meters", () => {
    it("creates a meter, credits it on a benefit, and bills overage on a product", async () => {
      const store = createStoreFn({
        provider: "polar",
        client: polarClient,
        organizationId: POLAR_ORGANIZATION_ID,
      })
      const meterKey = `test-meter-${Date.now()}`
      const benefitKey = `test-meter-credit-${Date.now()}`
      const productKey = `test-meter-product-${Date.now()}`

      store.defineMeter({
        key: meterKey,
        name: `Test Invocations ${Date.now()}`,
        unit: "custom",
        customLabel: "invocation",
        filter: {
          conjunction: "and",
          clauses: [{ property: "name", operator: "eq", value: `invocation.${meterKey}` }],
        },
        aggregation: { func: "count" },
      })
      store.defineBenefit({
        key: benefitKey,
        type: "meter_credit",
        description: "Test 1000 included",
        properties: { meter: meterKey, units: 1000, rollover: false },
      })
      store.defineProduct({
        key: productKey,
        name: "Test Metered Plan",
        recurringInterval: "month",
        recurringIntervalCount: 1,
        prices: [
          { amountType: "fixed", priceAmount: 29.99, priceCurrency: "usd" },
          {
            amountType: "metered_unit",
            meter: meterKey,
            unitAmount: 0.1,
            priceCurrency: "usd",
          },
        ],
        benefits: [benefitKey],
      })

      const result = await store.push()
      const product = result.updatedProducts[0]
      if (product?.id) createdProductIds.push(product.id)
      if (product?.benefits[0]?.id) createdBenefitIds.push(product.benefits[0].id)

      const metered = product?.prices.find((price) => price.amountType === "metered_unit")
      expect(metered?.amountType).toBe("metered_unit")
      if (metered?.amountType === "metered_unit") {
        createdMeterIds.push(metered.meterId)
        expect(metered.meterId).toBeTruthy()
        expect(product?.benefits[0]?.type).toBe("meter_credit")
        if (product?.benefits[0]?.type === "meter_credit") {
          expect(product.benefits[0].properties.meterId).toBe(metered.meterId)
        }
      }
    }, 30000)

    it("updates a meter name on a second push", async () => {
      const meterKey = `test-meter-update-${Date.now()}`
      const productKey = `test-meter-update-product-${Date.now()}`
      const filter = {
        conjunction: "and" as const,
        clauses: [{ property: "name", operator: "eq" as const, value: `invocation.${meterKey}` }],
      }

      const first = createStoreFn({
        provider: "polar",
        client: polarClient,
        organizationId: POLAR_ORGANIZATION_ID,
      })
      first.defineMeter({
        key: meterKey,
        name: "Original Meter",
        unit: "scalar",
        filter,
        aggregation: { func: "count" },
      })
      first.defineProduct({
        key: productKey,
        name: "Test Meter Update Product",
        recurringInterval: "month",
        recurringIntervalCount: 1,
        prices: [
          {
            amountType: "metered_unit",
            meter: meterKey,
            unitAmount: 0.1,
            priceCurrency: "usd",
          },
        ],
      })
      const created = await first.push()
      if (created.updatedProducts[0]?.id) createdProductIds.push(created.updatedProducts[0].id)
      const createdMetered = created.updatedProducts[0]?.prices.find(
        (price) => price.amountType === "metered_unit",
      )
      if (createdMetered?.amountType === "metered_unit") {
        createdMeterIds.push(createdMetered.meterId)
      }

      const second = createStoreFn({
        provider: "polar",
        client: polarClient,
        organizationId: POLAR_ORGANIZATION_ID,
      })
      second.defineMeter({
        key: meterKey,
        name: "Updated Meter",
        unit: "scalar",
        filter,
        aggregation: { func: "count" },
      })
      second.defineProduct({
        key: productKey,
        name: "Test Meter Update Product",
        recurringInterval: "month",
        recurringIntervalCount: 1,
        prices: [
          {
            amountType: "metered_unit",
            meter: meterKey,
            unitAmount: 0.1,
            priceCurrency: "usd",
          },
        ],
      })
      const updated = await second.push()
      const updatedProduct = updated.updatedProducts[0]
      expect(updatedProduct).toBeDefined()
      const updatedMetered = updatedProduct?.prices.find(
        (price) => price.amountType === "metered_unit",
      )
      expect(updatedMetered).toBeDefined()
      expect(updatedMetered?.amountType).toBe("metered_unit")
      if (updatedMetered?.amountType !== "metered_unit") {
        throw new Error("Expected a metered unit price")
      }
      expect(updatedMetered.meter.name).toBe("Updated Meter")
    }, 30000)

    it("leaves Polar meters that are not in the store config", async () => {
      const orphan = await polarClient.meters.create({
        name: `Orphan meter ${Date.now()}`,
        unit: "scalar",
        filter: {
          conjunction: "and",
          clauses: [{ property: "name", operator: "eq", value: `orphan.${Date.now()}` }],
        },
        aggregation: { func: "count" },
      })
      createdMeterIds.push(orphan.id)

      const store = createStoreFn({
        provider: "polar",
        client: polarClient,
        organizationId: POLAR_ORGANIZATION_ID,
      })
      store.defineProduct({
        key: `test-orphan-meter-product-${Date.now()}`,
        name: "Test Orphan Meter Product",
        prices: [{ amountType: "fixed", priceAmount: 5, priceCurrency: "usd" }],
      })
      const result = await store.push()
      if (result.updatedProducts[0]?.id) createdProductIds.push(result.updatedProducts[0].id)

      const fetched = await polarClient.meters.get({ id: orphan.id })
      expect(fetched.id).toBe(orphan.id)
      expect(fetched.archivedAt ?? null).toBeNull()
    }, 30000)

    it("throws when a product references a meter key that was not defined", async () => {
      const store = createStoreFn({
        provider: "polar",
        client: polarClient,
        organizationId: POLAR_ORGANIZATION_ID,
      })
      const productKey = `test-missing-meter-${Date.now()}`
      store.defineProduct({
        key: productKey,
        name: "Test Missing Meter Product",
        recurringInterval: "month",
        recurringIntervalCount: 1,
        prices: [
          {
            amountType: "metered_unit",
            meter: "does-not-exist",
            unitAmount: 0.1,
            priceCurrency: "usd",
          },
        ],
      })

      try {
        await expect(store.push()).rejects.toThrow(
          "Unknown meter key 'does-not-exist' on product 'Test Missing Meter Product'",
        )
      } finally {
        const products = await fetchPolarIterator(
          polarClient.products.list({
            organizationId: POLAR_ORGANIZATION_ID,
          }),
        )
        const created = products.find((p) => p.metadata?.key === productKey)
        expect(created).toBeUndefined()
        if (created?.id) createdProductIds.push(created.id)
      }
    }, 30000)
  })
})
