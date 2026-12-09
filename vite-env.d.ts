/// <reference types="vitest/importMeta" />

interface ImportMetaEnv {
  readonly POLAR_ACCESS_TOKEN?: string
  readonly POLAR_ORGANIZATION_ID?: string
  readonly STRIPE_SECRET_KEY?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
