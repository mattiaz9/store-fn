import { writeProductsToFile } from "./lib"
import { createPolarStore } from "./polar"
import { createStripeStore, writeStripeProductsToFile } from "./stripe"

import type { PolarStore, PolarStoreOptions } from "./polar"
import type { StripeStore, StripeStoreOptions } from "./stripe"
import type {
  StripeBenefitCreateDefinition,
  StripeBenefitDefinition,
  StripeMeterCreateDefinition,
  StripeMeterDefinition,
  StripePriceDefinition,
  StripePriceRecurringDefinition,
  StripePriceTierDefinition,
  StripeProductCreateDefinition,
  StripeProductDefinition,
  StripeStoreProduct,
} from "./stripe-types"
import type {
  BenefitCreateDefinition,
  BenefitDefinition,
  FreePriceDefinition,
  MeterCreateDefinition,
  MeterDefinition,
  ProductCreateDefinition,
  ProductDefinition,
  StoreMetadata,
  TypescriptOutputConfig,
} from "./types"

type CreateStoreFnOptions = PolarStoreOptions | StripeStoreOptions

function createStoreFn(options: PolarStoreOptions): PolarStore
function createStoreFn(options: StripeStoreOptions): StripeStore
function createStoreFn(options: CreateStoreFnOptions): PolarStore | StripeStore {
  switch (options.provider) {
    case "polar":
      return createPolarStore(options)
    case "stripe":
      return createStripeStore(options)
    default:
      throw new Error(
        `createStoreFn needs provider "polar" or "stripe", got ${JSON.stringify((options as { provider?: unknown }).provider)}`,
      )
  }
}

export type {
  BenefitCreateDefinition,
  BenefitDefinition,
  CreateStoreFnOptions,
  FreePriceDefinition,
  MeterCreateDefinition,
  MeterDefinition,
  PolarStore,
  PolarStoreOptions,
  ProductCreateDefinition,
  ProductDefinition,
  StoreMetadata,
  StripeBenefitCreateDefinition,
  StripeBenefitDefinition,
  StripeMeterCreateDefinition,
  StripeMeterDefinition,
  StripePriceDefinition,
  StripePriceRecurringDefinition,
  StripePriceTierDefinition,
  StripeProductCreateDefinition,
  StripeProductDefinition,
  StripeStore,
  StripeStoreOptions,
  StripeStoreProduct,
  TypescriptOutputConfig,
}
export { createStoreFn, writeProductsToFile, writeStripeProductsToFile }
