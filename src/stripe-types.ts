import type { StoreMetadata, TypescriptOutputConfig } from "./types"
import type Stripe from "stripe"

/** Amounts are dollars. `unit_amount` keeps fractional cents. */
export type StripePriceTierDefinition = Omit<
  Stripe.PriceCreateParams.Tier,
  "unit_amount" | "unit_amount_decimal" | "flat_amount" | "flat_amount_decimal"
> & {
  unit_amount?: number
  flat_amount?: number
}

export type StripePriceRecurringDefinition = Omit<Stripe.PriceCreateParams.Recurring, "meter"> & {
  /** store-fn meter key. */
  meter?: string
}

/** Amounts are dollars, converted to cents by `defineProduct`. */
export type StripePriceDefinition = Omit<
  Stripe.PriceCreateParams,
  | "active"
  | "currency_options"
  | "expand"
  | "product"
  | "product_data"
  | "recurring"
  | "tiers"
  | "transfer_lookup_key"
  | "unit_amount"
  | "unit_amount_decimal"
> & {
  unit_amount?: number
  tiers?: StripePriceTierDefinition[]
  recurring?: StripePriceRecurringDefinition
}

type StripeProductFields = Omit<
  Stripe.ProductCreateParams,
  "active" | "default_price_data" | "expand" | "id" | "metadata"
>

type WithStripeProductFields<TMeta extends StoreMetadata> = StripeProductFields & {
  /** Emitted in the generated file but never synced to Stripe. */
  virtual?: boolean
  /** Optional id for virtual products. Defaults to `metadata.key` when omitted. */
  id?: string
  /** Stripe entitlement feature keys to attach. Omitted means no features (source of truth). */
  benefits?: string[]
  /** The first price becomes the product's `default_price`. Synced products need at least one. */
  prices: StripePriceDefinition[]
  typescript?: TypescriptOutputConfig
  metadata?: TMeta
}

export type StripeProductDefinition<TMeta extends StoreMetadata = StoreMetadata> =
  WithStripeProductFields<TMeta> & {
    key: string
  }

export type StripeProductCreateDefinition<TMeta extends StoreMetadata = StoreMetadata> = Omit<
  WithStripeProductFields<TMeta>,
  "metadata"
> & {
  metadata: TMeta & { key: string }
}

type StripeFeatureFields = Omit<
  Stripe.Entitlements.FeatureCreateParams,
  "expand" | "lookup_key" | "metadata"
>

/** A Stripe entitlement feature. `key` becomes its `lookup_key`. */
export type StripeBenefitDefinition<TMeta extends StoreMetadata = StoreMetadata> =
  StripeFeatureFields & {
    key: string
    metadata?: TMeta
    typescript?: TypescriptOutputConfig
  }

export type StripeBenefitCreateDefinition<TMeta extends StoreMetadata = StoreMetadata> =
  StripeFeatureFields & {
    metadata: TMeta & { key: string }
    typescript?: TypescriptOutputConfig
  }

/**
 * A Stripe billing meter. Stripe meters have no metadata, so `push` matches them by `event_name`.
 * Only `display_name` can change after creation.
 */
export type StripeMeterDefinition = Omit<Stripe.Billing.MeterCreateParams, "expand"> & {
  key: string
  typescript?: TypescriptOutputConfig
}

export type StripeMeterCreateDefinition = StripeMeterDefinition

/** `metadata` is the config's metadata (with `key`), not Stripe's stringified copy. */
export type StripeStoreProduct = Omit<Stripe.Product, "metadata"> & {
  metadata: StoreMetadata & { key: string }
  prices: Stripe.Price[]
  features: Stripe.Entitlements.Feature[]
}
