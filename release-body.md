## Changes

### Breaking changes

- `createStoreFn` now requires `provider: "polar"` or `provider: "stripe"`. Existing Polar configs
  need `provider: "polar"` added; nothing else changes for Polar
- `ReturnType<typeof createStoreFn>` now resolves to the Stripe store. Use the exported `PolarStore`
  or `StripeStore` types instead

### Features

- Stripe support: with `provider: "stripe"`, `defineProduct`, `defineBenefit`, and `defineMeter` use
  Stripe's own create params, and `push()` syncs billing meters, entitlement features, products, and
  prices
- Stripe prices are matched by a fingerprint of their amounts, currency, recurring settings, and
  tiers. Unchanged prices are reused; changed prices are recreated and the old ones archived
- Stripe products support `virtual`, `metadata`, and `typescript.variableName`, like Polar products
- The CLI writes Stripe products with `writeStripeProductsToFile`, chosen from the store's
  `provider`
- `stripe` is an optional peer dependency
