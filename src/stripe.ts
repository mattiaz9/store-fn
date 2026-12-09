import pc from "picocolors"

import {
  outputBindings,
  rememberOutputVariableName,
  resolveBenefits,
  resolveMeter,
  writeTypescriptFile,
} from "./lib"

import type {
  StripeBenefitCreateDefinition,
  StripeBenefitDefinition,
  StripeMeterCreateDefinition,
  StripeMeterDefinition,
  StripePriceDefinition,
  StripeProductCreateDefinition,
  StripeProductDefinition,
  StripeStoreProduct,
} from "./stripe-types"
import type { StoreMetadata } from "./types"
import type Stripe from "stripe"

export interface StripeStoreOptions {
  provider: "stripe"
  client: Stripe
}

/** Price metadata key that identifies prices managed by store-fn. */
export const stripeFingerprintKey = "store_fn_fingerprint"

type StripePricePayload = Omit<Stripe.PriceCreateParams, "product">

type DecimalFactory = (value: string) => Stripe.Decimal

function toCents(dollars: number) {
  return Math.round(dollars * 100)
}

function toPreciseCents(dollars: number) {
  return Number((dollars * 100).toFixed(12))
}

function optional<T, R>(value: T | undefined, map: (value: T) => R): R | undefined {
  return value === undefined ? undefined : map(value)
}

function withoutUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T
}

export function stripePriceToCents(price: StripePriceDefinition): StripePriceDefinition {
  return withoutUndefined({
    ...price,
    unit_amount: optional(price.unit_amount, toPreciseCents),
    custom_unit_amount: optional(price.custom_unit_amount, (custom) =>
      withoutUndefined({
        ...custom,
        maximum: optional(custom.maximum, toCents),
        minimum: optional(custom.minimum, toCents),
        preset: optional(custom.preset, toCents),
      }),
    ),
    tiers: optional(price.tiers, (tiers) =>
      tiers.map((tier) =>
        withoutUndefined({
          ...tier,
          unit_amount: optional(tier.unit_amount, toPreciseCents),
          flat_amount: optional(tier.flat_amount, toCents),
        }),
      ),
    ),
  })
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`
  }
  return JSON.stringify(value)
}

/** cyrb53: a small, stable, non-cryptographic hash. */
function hashString(value: string) {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < value.length; i++) {
    const char = value.charCodeAt(i)
    h1 = Math.imul(h1 ^ char, 2654435761)
    h2 = Math.imul(h2 ^ char, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0")
}

function unitAmountFields(
  cents: number | undefined,
  decimal: DecimalFactory,
): { unit_amount?: number; unit_amount_decimal?: Stripe.Decimal } {
  if (cents === undefined) return {}
  if (Number.isInteger(cents)) return { unit_amount: cents }
  return { unit_amount_decimal: decimal(String(cents)) }
}

function flatAmountFields(
  cents: number | undefined,
  decimal: DecimalFactory,
): { flat_amount?: number; flat_amount_decimal?: Stripe.Decimal } {
  if (cents === undefined) return {}
  if (Number.isInteger(cents)) return { flat_amount: cents }
  return { flat_amount_decimal: decimal(String(cents)) }
}

export function toStripeMetadata(metadata: {
  [k: string]: string | number | boolean | null | undefined
}): { [k: string]: string } {
  return Object.fromEntries(
    Object.entries(metadata)
      .filter(([, value]) => value !== null && value !== undefined)
      .map(([key, value]) => [key, String(value)]),
  )
}

/** Stripe merges metadata on update. Empty strings unset keys the config no longer has. */
function replaceStripeMetadata(next: { [k: string]: string }, existing: { [k: string]: string }) {
  const cleared = Object.fromEntries(
    Object.keys(existing)
      .filter((key) => !(key in next))
      .map((key) => [key, ""]),
  )
  return { ...cleared, ...next }
}

/**
 * Builds the Stripe create payload for a price (amounts already in cents) and its fingerprint.
 * The fingerprint covers every field Stripe cannot change after creation.
 */
export function toStripePricePayload(
  productName: string,
  price: StripePriceDefinition,
  metersByKey: Map<string, Stripe.Billing.Meter>,
  decimal: DecimalFactory,
): { fingerprint: string; payload: StripePricePayload } {
  const { nickname, lookup_key, metadata, ...pricing } = price

  if (pricing.recurring?.usage_type === "metered" && !pricing.recurring.meter) {
    throw new Error(`Metered price on product '${productName}' needs 'recurring.meter'`)
  }

  const recurring = optional(pricing.recurring, (recurring) =>
    withoutUndefined({
      ...recurring,
      meter: optional(recurring.meter, (meterKey) =>
        resolveMeter("product", productName, meterKey, metersByKey),
      )?.id,
    }),
  )
  const resolved = withoutUndefined({ ...pricing, recurring })
  const fingerprint = hashString(stableStringify(resolved))

  const { unit_amount, tiers, ...rest } = resolved
  const payload: StripePricePayload = withoutUndefined({
    ...rest,
    ...unitAmountFields(unit_amount, decimal),
    tiers: tiers?.map(({ unit_amount: tierUnitAmount, flat_amount, ...tier }) => ({
      ...tier,
      ...unitAmountFields(tierUnitAmount, decimal),
      ...flatAmountFields(flat_amount, decimal),
    })),
    nickname,
    lookup_key,
    transfer_lookup_key: lookup_key === undefined ? undefined : true,
    metadata: { ...metadata, [stripeFingerprintKey]: fingerprint },
  })

  return { fingerprint, payload }
}

function toVirtualStripePrice(
  productId: string,
  index: number,
  payload: StripePricePayload,
  decimal: DecimalFactory,
): Stripe.Price {
  const { [stripeFingerprintKey]: _fingerprint, ...metadata } = toStripeMetadata(
    payload.metadata ?? {},
  )
  const decimalOf = (cents: number | undefined, exact: Stripe.Decimal | undefined) =>
    exact ?? (cents === undefined ? null : decimal(String(cents)))

  return {
    id: `${productId}_price_${index}`,
    object: "price",
    active: true,
    billing_scheme: payload.billing_scheme ?? (payload.tiers ? "tiered" : "per_unit"),
    created: 0,
    currency: payload.currency,
    custom_unit_amount: payload.custom_unit_amount
      ? {
          maximum: payload.custom_unit_amount.maximum ?? null,
          minimum: payload.custom_unit_amount.minimum ?? null,
          preset: payload.custom_unit_amount.preset ?? null,
        }
      : null,
    livemode: false,
    lookup_key: payload.lookup_key ?? null,
    metadata,
    nickname: payload.nickname ?? null,
    product: productId,
    recurring: payload.recurring
      ? {
          interval: payload.recurring.interval,
          interval_count: payload.recurring.interval_count ?? 1,
          meter: payload.recurring.meter ?? null,
          trial_period_days: payload.recurring.trial_period_days ?? null,
          usage_type: payload.recurring.usage_type ?? "licensed",
        }
      : null,
    tax_behavior: payload.tax_behavior ?? null,
    ...(payload.tiers
      ? {
          tiers: payload.tiers.map((tier) => ({
            up_to: tier.up_to === "inf" ? null : tier.up_to,
            flat_amount: tier.flat_amount ?? null,
            flat_amount_decimal: decimalOf(tier.flat_amount, tier.flat_amount_decimal),
            unit_amount: tier.unit_amount ?? null,
            unit_amount_decimal: decimalOf(tier.unit_amount, tier.unit_amount_decimal),
          })),
        }
      : {}),
    tiers_mode: payload.tiers_mode ?? null,
    transform_quantity: payload.transform_quantity ?? null,
    type: payload.recurring ? "recurring" : "one_time",
    unit_amount: payload.unit_amount ?? null,
    unit_amount_decimal: decimalOf(payload.unit_amount, payload.unit_amount_decimal),
  }
}

/** Builds Stripe-shaped objects for a virtual product. Never calls Stripe. */
export function mapVirtualStripeProduct(
  product: StripeProductCreateDefinition,
  prices: Array<{ payload: StripePricePayload }>,
  features: Stripe.Entitlements.Feature[],
  decimal: DecimalFactory,
): StripeStoreProduct {
  const productId = product.id ?? String(product.metadata.key)
  const mappedPrices = prices.map(({ payload }, index) =>
    toVirtualStripePrice(productId, index, payload, decimal),
  )

  return {
    id: productId,
    object: "product",
    active: true,
    created: 0,
    default_price: mappedPrices[0]?.id ?? null,
    description: product.description ?? null,
    images: product.images ?? [],
    livemode: false,
    marketing_features: (product.marketing_features ?? []).map(({ name, loss_message }) =>
      withoutUndefined({ name, loss_message: loss_message ?? undefined }),
    ),
    metadata: product.metadata,
    name: product.name,
    package_dimensions: product.package_dimensions ?? null,
    shippable: product.shippable ?? null,
    statement_descriptor: product.statement_descriptor ?? null,
    tax_code: product.tax_code ?? null,
    tax_details: (product.tax_details ?? null) as Stripe.Product["tax_details"],
    type: product.type ?? "service",
    unit_label: product.unit_label ?? null,
    updated: 0,
    url: product.url ?? null,
    prices: mappedPrices,
    features,
  }
}

function meterSettingMismatch(
  definition: Omit<StripeMeterCreateDefinition, "key" | "typescript">,
  existing: Stripe.Billing.Meter,
): string | undefined {
  if (definition.default_aggregation.formula !== existing.default_aggregation.formula) {
    return "default_aggregation"
  }
  if (
    definition.customer_mapping &&
    definition.customer_mapping.event_payload_key !== existing.customer_mapping.event_payload_key
  ) {
    return "customer_mapping"
  }
  if (
    definition.value_settings &&
    definition.value_settings.event_payload_key !== existing.value_settings.event_payload_key
  ) {
    return "value_settings"
  }
  if (
    definition.event_time_window !== undefined &&
    definition.event_time_window !== existing.event_time_window
  ) {
    return "event_time_window"
  }
  return undefined
}

async function collect<T>(items: AsyncIterable<T>) {
  const result: T[] = []
  for await (const item of items) {
    result.push(item)
  }
  return result
}

function preferActive<T extends { id: string }>(items: T[], isActive: (item: T) => boolean) {
  return items.find(isActive) ?? items[0]
}

export function createStripeStore(options: StripeStoreOptions) {
  const definedProducts: StripeProductCreateDefinition[] = []
  const definedBenefits: StripeBenefitCreateDefinition[] = []
  const definedMeters: StripeMeterCreateDefinition[] = []

  function defineProduct<TMeta extends StoreMetadata = StoreMetadata>({
    key,
    ...details
  }: StripeProductDefinition<TMeta>) {
    const definition = {
      ...details,
      prices: details.prices.map(stripePriceToCents),
      metadata: {
        key,
        ...details.metadata,
      } as TMeta & { key: string },
    } satisfies StripeProductCreateDefinition<TMeta>

    definedProducts.push(definition)

    return definition
  }

  function defineBenefit<TMeta extends StoreMetadata = StoreMetadata>({
    key,
    ...details
  }: StripeBenefitDefinition<TMeta>) {
    const definition = {
      ...details,
      metadata: {
        key,
        ...details.metadata,
      } as TMeta & { key: string },
    } satisfies StripeBenefitCreateDefinition<TMeta>

    definedBenefits.push(definition)

    return definition
  }

  function defineMeter(definition: StripeMeterDefinition) {
    definedMeters.push(definition)

    return definition
  }

  async function push() {
    const { client } = options
    const decimal: DecimalFactory = (value) => client.Decimal.from(value)

    const [stripeMeters, stripeFeatures, stripeProducts] = await Promise.all([
      collect(client.billing.meters.list({ limit: 100 })),
      collect(client.entitlements.features.list({ limit: 100 })),
      collect(client.products.list({ limit: 100 })),
    ])

    const metersByKey = new Map<string, Stripe.Billing.Meter>()

    for (const { key, typescript: _typescript, ...meter } of definedMeters) {
      if (!key) {
        throw new Error(`Missing 'key' in meter ${meter.display_name}`)
      }

      const existingMeter = preferActive(
        stripeMeters.filter((item) => item.event_name === meter.event_name),
        (item) => item.status === "active",
      )

      if (existingMeter) {
        const mismatch = meterSettingMismatch(meter, existingMeter)
        if (mismatch) {
          throw new Error(
            `Stripe meter for event '${meter.event_name}' has a different ${mismatch}. Stripe cannot change it after creation; use a new event_name`,
          )
        }
        if (existingMeter.status !== "active") {
          await client.billing.meters.reactivate(existingMeter.id)
        }
        const updatedMeter = await client.billing.meters.update(existingMeter.id, {
          display_name: meter.display_name,
        })
        metersByKey.set(key, updatedMeter)

        console.log(pc.green(`Updated meter '${pc.bold(meter.display_name)}'`))
      } else {
        const createdMeter = await client.billing.meters.create(meter)
        metersByKey.set(key, createdMeter)

        console.log(pc.cyan(`Created new meter '${pc.bold(meter.display_name)}'`))
      }
    }

    const featuresByKey = new Map<string, Stripe.Entitlements.Feature>()

    for (const { typescript: _typescript, metadata, ...feature } of definedBenefits) {
      if (!metadata?.key) {
        throw new Error(`Missing 'key' in benefit ${feature.name}`)
      }

      const stripeMetadata = toStripeMetadata(metadata)
      const existingFeature = stripeFeatures.find(
        (item) => item.active && item.lookup_key === metadata.key,
      )

      if (existingFeature) {
        const updatedFeature = await client.entitlements.features.update(existingFeature.id, {
          ...feature,
          metadata: replaceStripeMetadata(stripeMetadata, existingFeature.metadata),
        })
        featuresByKey.set(metadata.key, updatedFeature)

        console.log(pc.green(`Updated benefit '${pc.bold(feature.name)}'`))
      } else {
        const createdFeature = await client.entitlements.features.create({
          ...feature,
          lookup_key: metadata.key,
          metadata: stripeMetadata,
        })
        featuresByKey.set(metadata.key, createdFeature)

        console.log(pc.cyan(`Created new benefit '${pc.bold(feature.name)}'`))
      }
    }

    const productsWithPayloads = definedProducts.map((product) => {
      if (!product.virtual && product.prices.length === 0) {
        throw new Error(`Product '${product.name}' needs at least one price`)
      }
      return {
        product,
        features: [...new Set(resolveBenefits(product.name, product.benefits, featuresByKey))],
        prices: product.prices.map((price) =>
          toStripePricePayload(product.name, price, metersByKey, decimal),
        ),
      }
    })

    const updatedProducts: StripeStoreProduct[] = []

    for (const { product, features, prices } of productsWithPayloads) {
      const {
        metadata,
        virtual: _virtual,
        id: _id,
        benefits: _benefits,
        prices: _prices,
        typescript,
        type: _type,
        ...fields
      } = product
      if (!metadata?.key) {
        throw new Error(`Missing 'key' in product ${product.name}`)
      }

      if (product.virtual) {
        updatedProducts.push(
          rememberOutputVariableName(
            mapVirtualStripeProduct(product, prices, features, decimal),
            typescript?.variableName,
          ),
        )
        continue
      }

      const stripeMetadata = toStripeMetadata(metadata)
      const existingProduct = preferActive(
        stripeProducts.filter((item) => item.metadata.key === metadata.key),
        (item) => item.active,
      )

      let syncedProduct = existingProduct
        ? await client.products.update(existingProduct.id, {
            ...fields,
            active: true,
            metadata: replaceStripeMetadata(stripeMetadata, existingProduct.metadata),
          })
        : await client.products.create({
            ...fields,
            ...(product.type !== undefined ? { type: product.type } : {}),
            metadata: stripeMetadata,
          })

      if (existingProduct) {
        console.log(pc.green(`Updated product '${pc.bold(product.name)}'`))
      } else {
        console.log(pc.cyan(`Created new product '${pc.bold(product.name)}'`))
      }

      const managedPrices = existingProduct
        ? (
            await collect(
              client.prices.list({
                product: syncedProduct.id,
                active: true,
                limit: 100,
                expand: ["data.tiers"],
              }),
            )
          ).filter((price) => typeof price.metadata[stripeFingerprintKey] === "string")
        : []

      const syncedPrices: Stripe.Price[] = []

      for (const { fingerprint, payload } of prices) {
        const index = managedPrices.findIndex(
          (price) => price.metadata[stripeFingerprintKey] === fingerprint,
        )
        const [matchedPrice] = index === -1 ? [] : managedPrices.splice(index, 1)

        syncedPrices.push(
          matchedPrice
            ? await client.prices.update(matchedPrice.id, {
                ...(payload.nickname !== undefined ? { nickname: payload.nickname } : {}),
                ...(payload.lookup_key !== undefined
                  ? { lookup_key: payload.lookup_key, transfer_lookup_key: true }
                  : {}),
                metadata: replaceStripeMetadata(
                  toStripeMetadata(payload.metadata ?? {}),
                  matchedPrice.metadata,
                ),
                expand: ["tiers"],
              })
            : await client.prices.create({
                ...payload,
                product: syncedProduct.id,
                expand: ["tiers"],
              }),
        )
      }

      const defaultPriceId = syncedPrices[0]?.id
      const currentDefaultPriceId =
        typeof syncedProduct.default_price === "string"
          ? syncedProduct.default_price
          : syncedProduct.default_price?.id
      if (defaultPriceId && currentDefaultPriceId !== defaultPriceId) {
        syncedProduct = await client.products.update(syncedProduct.id, {
          default_price: defaultPriceId,
        })
      }

      for (const stalePrice of managedPrices) {
        await client.prices.update(stalePrice.id, { active: false })
      }

      const attachedFeatures = existingProduct
        ? await collect(client.products.listFeatures(syncedProduct.id, { limit: 100 }))
        : []
      const wantedFeatureIds = new Set(features.map((feature) => feature.id))
      for (const attached of attachedFeatures) {
        if (!wantedFeatureIds.has(attached.entitlement_feature.id)) {
          await client.products.deleteFeature(syncedProduct.id, attached.id)
        }
      }
      const attachedFeatureIds = new Set(
        attachedFeatures.map((attached) => attached.entitlement_feature.id),
      )
      for (const feature of features) {
        if (!attachedFeatureIds.has(feature.id)) {
          await client.products.createFeature(syncedProduct.id, {
            entitlement_feature: feature.id,
          })
        }
      }

      updatedProducts.push(
        rememberOutputVariableName(
          { ...syncedProduct, metadata, prices: syncedPrices, features },
          typescript?.variableName,
        ),
      )
    }

    return {
      updatedProducts,
    }
  }

  return { provider: options.provider, defineProduct, defineBenefit, defineMeter, push }
}

export type StripeStore = ReturnType<typeof createStripeStore>

export async function writeStripeProductsToFile(products: StripeStoreProduct[], path: string) {
  if (typeof window !== "undefined") {
    throw new Error("writeStripeProductsToFile is not supported in the browser")
  }

  const bindings = outputBindings(products)

  await writeTypescriptFile(
    bindings
      .map(
        ({ product, variableName }) =>
          `export const ${variableName} = ${JSON.stringify(product, null, 2)} as const`,
      )
      .join("\n\n"),
    path,
  )
}
