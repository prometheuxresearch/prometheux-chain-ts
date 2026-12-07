import type { RowMatchers } from "../src/vitest.ts";

declare module "vitest" {
  interface Matchers<R extends void | Promise<void> = void | Promise<void>, T = unknown>
    extends RowMatchers<R> {}
}
