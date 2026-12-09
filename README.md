# store-fn

A simple utility function to define and sync Polar or Stripe products using code. Define your
products in TypeScript and keep them in sync with your store.

## Installation

```bash
pnpm install store-fn
```

For Stripe, also install the Stripe SDK (an optional peer dependency):

```bash
pnpm install stripe
```

`createStoreFn` requires a `provider`: `"polar"` or `"stripe"`. The provider selects the types used
by `defineProduct`, `defineBenefit`, and `defineMeter`. Polar stores use Polar's fields, and Stripe
stores use Stripe's. See [Stripe](#stripe) for the Stripe shapes.

## Setup

### 1. Create a store configuration file

```ts
// store.config.ts

import { Polar } from "@polar-sh/sdk"
import { createStoreFn } from "store-fn"

const polarClient = new Polar({
  accessToken: process.env.POLAR_API_KEY!,
})

const store = createStoreFn({
  provider: "polar",
  client: polarClient,
  organizationId: process.env.POLAR_ORGANIZATION_ID!,
})

// Define your products here
store.defineProduct({
  key: "basic",
  name: "Basic Plan",
  description: "Get started with the essentials.",
  recurringInterval: "month",
  recurringIntervalCount: 1,
  prices: [
    {
      amountType: "fixed",
      priceAmount: 9.99, // Automatically converted to 999 cents
      priceCurrency: "usd",
    },
  ],
  metadata: {
    maxUsers: 5,
  },
})

export default store
```

### 2. Sync products to Polar

You can sync products programmatically or using the CLI.

**Programmatically:**

```ts
import store from "./store.config.js"

// Sync all defined products to Polar
const result = await store.push()
console.log(`Synced ${result.updatedProducts.length} products`)
```

**Using CLI:**

```bash
store-fn push -i store.config.ts -o products.ts
```

## API Reference

### `createStoreFn(options)`

Creates a store instance for defining and syncing products.

**Parameters:**

- `options.provider` - Required: `"polar"` or `"stripe"`
- `options.client` - A Polar SDK client (`provider: "polar"`) or a Stripe SDK client
  (`provider: "stripe"`)
- `options.organizationId` - Your Polar organization ID (Polar only)

**Returns:** An object with `provider`, `defineProduct`, `defineBenefit`, `defineMeter`, and `push`.
The definitions below are the Polar shapes; see [Stripe](#stripe) for the Stripe ones.

### `store.defineProduct(definition)`

Defines a product. Products are identified by their `key` in metadata.

**Parameters:**

- `definition.key` - Unique identifier for the product (stored in metadata)
- `definition.typescript.variableName` - Optional exact `const` name in the generated TypeScript
  file. When omitted, the export is the camel-cased product name plus `Product` (`"Basic Plan"`
  becomes `basicPlanProduct`). Not sent to Polar
- `definition.name` - Product name
- `definition.description` - Product description
- `definition.recurringInterval` - Optional: `"month"` | `"year"` | `"week"` | `"day"`
- `definition.recurringIntervalCount` - Optional: Number of intervals (default: 1)
- `definition.prices` - Array of price definitions. Metered prices use `meter` (store-fn key) plus
  `unitAmount` in dollars
- `definition.metadata` - Optional: Custom metadata object
- `definition.benefits` - Optional: Array of benefit keys. Omitted means no benefits; `push`
  replaces Polar attachments
- `definition.virtual` - Optional: Set to `true` for virtual products (not synced to Polar)
- `definition.id` - Required if `virtual: true`

**Returns:** The product definition (with prices converted to cents)

### `store.defineBenefit(definition)`

Defines a benefit. Benefits are identified by their `key` in metadata.

**Parameters:**

- `definition.key` - Unique identifier (stored in metadata)
- `definition.typescript.variableName` - Optional exact `const` name when this benefit is emitted in
  the generated TypeScript file. Not sent to Polar
- `definition.type` - Polar benefit type
- `definition.description` - Shown on products that grant the benefit
- `definition.properties` - Polar type-specific properties. For `meter_credit`, use
  `properties.meter` (store-fn key), `units`, and `rollover`
- `definition.metadata` - Optional
- `definition.visibility` - Optional

**Returns:** The benefit definition

### `store.defineMeter(definition)`

Defines a meter. Meters are identified by their `key` in metadata.

**Parameters:**

- `definition.key` - Unique identifier (stored in metadata)
- `definition.typescript.variableName` - Optional exact `const` name when this meter is emitted in
  the generated TypeScript file. Not sent to Polar
- `definition.name` - Shown on invoices and usage
- `definition.unit` - Optional: `"scalar"` | `"token"` | `"custom"`
- `definition.customLabel` / `definition.customMultiplier` - Required when `unit` is `"custom"`
  (label)
- `definition.filter` - Which events to include
- `definition.aggregation` - How to calculate quantity (`count`, `sum`, …)
- `definition.metadata` - Optional

**Returns:** The meter definition

Polar locks `filter` and `aggregation` after a meter starts aggregating events. `push()` still
updates name, unit, labels, and metadata. To change the filter or aggregation, define a new `key` (a
new Polar meter).

### `store.push()`

Syncs meters first, then benefits, then products. Creates new products or updates existing ones
based on the `key` in metadata. Does not delete Polar meters or benefits missing from the config.

**Returns:** `Promise<{ updatedProducts: Product[] }>` for Polar, or
`Promise<{ updatedProducts: StripeStoreProduct[] }>` for Stripe

### `writeProductsToFile(products, path)` / `writeStripeProductsToFile(products, path)`

Utility functions to write Polar or Stripe products to a TypeScript file. Used internally by the
CLI, which picks one from the store's `provider`.

**Parameters:**

- `products` - Array of Product objects
- `path` - File path where products will be written

## Usage Examples

### Basic Product with Fixed Pricing

```ts
store.defineProduct({
  key: "basic",
  name: "Basic Plan",
  description: "Get started with the essentials.",
  prices: [
    {
      amountType: "fixed",
      priceAmount: 9.99, // Converts to 999 cents
      priceCurrency: "usd",
    },
  ],
})
```

### Custom Benefit and Product Attach

```ts
store.defineBenefit({
  key: "priority-support",
  type: "custom",
  description: "Priority support",
  properties: {
    note: "Email support@example.com",
  },
})

store.defineProduct({
  key: "pro",
  name: "Pro Plan",
  description: "For professionals and small teams.",
  recurringInterval: "month",
  recurringIntervalCount: 1,
  prices: [
    {
      amountType: "fixed",
      priceAmount: 29.99,
      priceCurrency: "usd",
    },
  ],
  benefits: ["priority-support"],
})
```

### Recurring Subscription

```ts
store.defineProduct({
  key: "pro-monthly",
  name: "Pro Plan",
  description: "Monthly subscription for professionals.",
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
```

### Annual Subscription

```ts
store.defineProduct({
  key: "pro-yearly",
  name: "Pro Plan (Annual)",
  description: "Annual subscription with 2 months free.",
  recurringInterval: "year",
  recurringIntervalCount: 1,
  prices: [
    {
      amountType: "fixed",
      priceAmount: 299.99, // $29.99/month * 10 months
      priceCurrency: "usd",
    },
  ],
})
```

### Custom Pricing (Pay What You Want)

```ts
store.defineProduct({
  key: "custom-donation",
  name: "Custom Donation",
  description: "Support us with any amount.",
  prices: [
    {
      amountType: "custom",
      presetAmount: 25.0, // Suggested amount
      minimumAmount: 5.0, // Minimum allowed
      maximumAmount: 1000.0, // Maximum allowed
      priceCurrency: "usd",
    },
  ],
})
```

### Free Product

```ts
store.defineProduct({
  key: "free-tier",
  name: "Free Plan",
  description: "Forever free, no credit card required.",
  prices: [
    {
      amountType: "free",
    },
  ],
})
```

### Seat-Based Pricing

```ts
store.defineProduct({
  key: "team-plan",
  name: "Team Plan",
  description: "Perfect for teams of all sizes.",
  prices: [
    {
      amountType: "seat_based",
      priceCurrency: "usd",
      seatTiers: [
        {
          upTo: 5,
          unitAmount: 10.0, // $10 per seat for first 5 seats
        },
        {
          upTo: 20,
          unitAmount: 8.0, // $8 per seat for seats 6-20
        },
        {
          upTo: null, // Unlimited
          unitAmount: 5.0, // $5 per seat for 21+
        },
      ],
    },
  ],
})
```

### Plan with included usage and overage

```ts
store.defineMeter({
  key: "invocations",
  name: "Invocations",
  unit: "custom",
  customLabel: "invocation",
  filter: {
    conjunction: "and",
    clauses: [{ property: "name", operator: "eq", value: "invocation" }],
  },
  aggregation: { func: "count" },
})

store.defineBenefit({
  key: "included-invocations",
  type: "meter_credit",
  description: "1,000 invocations included",
  properties: {
    meter: "invocations",
    units: 1000,
    rollover: false,
  },
})

store.defineProduct({
  key: "pro",
  name: "Pro Plan",
  description: "1,000 invocations included. Extra invocations billed at $0.10.",
  recurringInterval: "month",
  recurringIntervalCount: 1,
  prices: [
    {
      amountType: "fixed",
      priceAmount: 29.99,
      priceCurrency: "usd",
    },
    {
      amountType: "metered_unit",
      meter: "invocations",
      unitAmount: 0.1, // $0.10 per extra invocation
      priceCurrency: "usd",
    },
  ],
  benefits: ["included-invocations"],
})
```

### Product with Custom Metadata

```ts
store.defineProduct({
  key: "enterprise",
  name: "Enterprise Plan",
  description: "For large organizations.",
  recurringInterval: "month",
  recurringIntervalCount: 1,
  prices: [
    {
      amountType: "fixed",
      priceAmount: 499.99,
      priceCurrency: "usd",
    },
  ],
  metadata: {
    maxUsers: 1000,
    features: ["priority-support", "custom-integrations", "sla"],
    trialDays: 30,
  },
})
```

### Virtual Products (Not Synced to Polar)

Virtual products are useful for local development or products that exist only in your application:

```ts
store.defineProduct({
  virtual: true,
  key: "local-test",
  name: "Local Test Product",
  description: "Only exists locally, not synced to Polar.",
  prices: [
    {
      amountType: "free",
    },
  ],
})
```

### Multiple Products

```ts
// Basic tier
store.defineProduct({
  key: "basic",
  name: "Basic Plan",
  description: "Perfect for individuals.",
  recurringInterval: "month",
  recurringIntervalCount: 1,
  prices: [
    {
      amountType: "fixed",
      priceAmount: 9.99,
      priceCurrency: "usd",
    },
  ],
})

// Pro tier
store.defineProduct({
  key: "pro",
  name: "Pro Plan",
  description: "For professionals and small teams.",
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

// Enterprise tier
store.defineProduct({
  key: "enterprise",
  name: "Enterprise Plan",
  description: "For large organizations.",
  recurringInterval: "month",
  recurringIntervalCount: 1,
  prices: [
    {
      amountType: "fixed",
      priceAmount: 99.99,
      priceCurrency: "usd",
    },
  ],
  metadata: {
    includesSupport: true,
    maxUsers: 1000,
  },
})
```

## Stripe

With `provider: "stripe"`, definitions use Stripe's own create params (snake_case) plus store-fn's
`key`, `benefits`, `prices`, and `typescript` fields:

| store-fn        | Stripe object                                      | Matched on `push()` by |
| --------------- | -------------------------------------------------- | ---------------------- |
| `defineMeter`   | Billing meter (`Stripe.Billing.MeterCreateParams`) | `event_name`           |
| `defineBenefit` | Entitlement feature (`key` becomes `lookup_key`)   | `lookup_key`           |
| `defineProduct` | Product, with its prices and attached features     | `metadata.key`         |

```ts
// store.config.ts

import Stripe from "stripe"
import { createStoreFn } from "store-fn"

const store = createStoreFn({
  provider: "stripe",
  client: new Stripe(process.env.STRIPE_SECRET_KEY!),
})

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

store.defineProduct({
  key: "pro",
  name: "Pro Plan",
  description: "1,000 invocations included. Extra invocations billed at $0.10.",
  benefits: ["priority-support"],
  prices: [
    {
      currency: "usd",
      unit_amount: 29.99, // Converts to 2999 cents
      recurring: { interval: "month" },
    },
    {
      currency: "usd",
      billing_scheme: "tiered",
      tiers_mode: "graduated",
      tiers: [
        { up_to: 1000, unit_amount: 0 }, // Included usage
        { up_to: "inf", unit_amount: 0.1 }, // Overage
      ],
      recurring: { interval: "month", usage_type: "metered", meter: "invocations" },
    },
  ],
})

export default store
```

Your app reports usage by sending Stripe meter events with the meter's `event_name`, and grants
access from the customer's active entitlements (the feature `lookup_key`s).

**Prices**

- Amounts are dollars: `unit_amount`, tier `unit_amount` / `flat_amount`, and
  `custom_unit_amount.minimum` / `maximum` / `preset`. Fractional cents are sent as
  `unit_amount_decimal`.
- `recurring.meter` is a store-fn meter key. A metered price must set it.
- The first price becomes the product's `default_price`. Every product needs at least one price.
- Stripe prices can't change after creation. store-fn tags each price it creates with a
  `store_fn_fingerprint` metadata entry (a hash of its amounts, currency, recurring settings, and
  tiers). On `push()`, a price whose fingerprint still matches is reused, and only its `nickname`,
  `lookup_key`, and `metadata` are updated. A changed price is created anew and the old one is
  archived. Prices created outside store-fn are never archived.
- `currency_options` is not supported.

**Meters**

Stripe meters have no metadata, so `push()` matches them by `event_name`. Only `display_name` can
change after creation. If the aggregation, customer mapping, value settings, or time window differ
from the existing meter, `push()` throws. Use a new `event_name` to change them. Deactivated meters
are reactivated.

**Benefits and metadata**

`benefits` replaces the product's attached features on every push; omitted means none. Metadata
values are stored as strings, and keys removed from the config are removed from Stripe. Products,
features, and meters missing from the config are left untouched.

**Virtual products**

`virtual: true` works as on Polar: the product is never sent to Stripe, but it is included in the
generated file. Its `id` defaults to `key`. Its prices are Stripe-shaped, with ids `<id>_price_0`,
`<id>_price_1`, and so on, and metered prices point at the synced meter's id. `benefits` resolve to
the synced Stripe features. Virtual products may have no prices.

**Generated file**

The CLI writes Stripe products as `export const proProduct = { ... } as const`. Each entry is the
Stripe product plus `prices` (Stripe prices) and `features` (attached entitlement features). The
type is exported as `StripeStoreProduct`. `metadata` is the config's metadata, so numbers and
booleans keep their types even though Stripe stores them as strings. `typescript.variableName` names
the export and, like `virtual`, is never sent to Stripe or written to the file.

## CLI Usage

The CLI allows you to sync products and generate a TypeScript file with all your products.

### Commands

#### `push` - Sync products to Polar or Stripe and generate products file

```bash
store-fn push -i <input-file> -o <output-file>
```

**Options:**

- `-i` - Path to your store definition file (default: `store.config.ts`)
- `-o` - Path where the generated products file will be written (default: `store/products.ts`)

**Example:**

```bash
store-fn push -i store.config.ts -o products.ts
```

This command will:

1. Load your store definition file
2. Sync all products to Polar (create new ones or update existing ones)
3. Generate a TypeScript file with all synced products

### Generated Products File

After running `push`, you'll get a TypeScript file with all your products. Each export is named from
the product's display name: `"Basic Plan"` becomes `basicPlanProduct`. Set `typescript.variableName`
on `defineProduct` to choose the exact name instead. Generation throws if two exports would use the
same name, or if a name is not a valid TypeScript identifier.

```ts
// products.ts (generated)

import type { Product } from "@polar-sh/sdk/models/components/product.js"

export const basicPlanProduct = {
  id: "prod_123...",
  name: "Basic Plan",
  // ... full product object
} as const satisfies Product

export const proPlanProduct = {
  id: "prod_456...",
  name: "Pro Plan",
  // ... full product object
} as const satisfies Product
```

You can then import and use these products in your application:

```ts
import { basicPlanProduct, proPlanProduct } from "./products.js"

// Use the product ID
const productId = basicPlanProduct.id

// Access product details
const price = basicPlanProduct.prices[0]
```

## Notes

- **Price Conversion**: All price amounts are automatically converted from dollars to cents
  (multiplied by 100)
- **Product Identification**: Products are matched by the `key` field in metadata. If a product with
  the same key exists, it will be updated; otherwise, a new product will be created
- **Virtual Products**: Products marked as `virtual: true` are not synced to Polar but are included
  in the generated products file
- **Benefit attachments**: The next `push()` replaces Polar dashboard attachments for products in
  the config. Omitted `benefits` means an empty list.
- **Type Safety**: The generated products file includes TypeScript types for full type safety
