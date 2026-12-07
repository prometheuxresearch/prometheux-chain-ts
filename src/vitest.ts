/**
 * Vitest matchers for the rows a Vadalog run returns. Import once, in a test
 * file or a `setupFiles` entry:
 *
 * ```ts
 * import "@pmtx/chain/vitest";
 *
 * const run = await runVadalogTest(vadalog, program, { objects });
 * expect(run.rows("edit-trade")).toHaveRows([{ Trade: "T-1", settled: true }]);
 * expect(run.rows("delete-trade")).toHaveNoRows();
 * ```
 *
 * Vitest declares its `Matchers` interface differently across major versions,
 * so the types are added on the caller's side, in any `.d.ts` the tests see:
 *
 * ```ts
 * import type { RowMatchers } from "@pmtx/chain/vitest";
 * declare module "vitest" {
 *   interface Matchers<T = any> extends RowMatchers<T> {} // Vitest 3.2
 *   // Vitest 5: interface Matchers<R extends void | Promise<void> = void | Promise<void>, T = unknown> extends RowMatchers<R> {}
 * }
 * ```
 */
import { expect } from "vitest";
import { compareRows } from "./foundry/testing.ts";

type Row = Record<string, unknown>;

export interface RowMatchers<R = unknown> {
  /** Exactly these rows, in any order: none missing, none extra. */
  toHaveRows(expected: readonly Row[]): R;
  toHaveNoRows(): R;
}

function rowsOf(received: unknown): Row[] | undefined {
  return Array.isArray(received) && received.every((row) => typeof row === "object" && row !== null)
    ? (received as Row[])
    : undefined;
}

const show = (rows: readonly Row[]) => rows.map((row) => `  ${JSON.stringify(row)}`).join("\n");

expect.extend({
  toHaveRows(received: unknown, expected: readonly Row[]) {
    const rows = rowsOf(received);
    if (!rows) return { pass: false, message: () => "expected a list of rows (objects)" };
    const { missing, unexpected } = compareRows(rows, expected);
    const pass = missing.length === 0 && unexpected.length === 0;
    return {
      pass,
      message: () =>
        pass
          ? `expected rows other than:\n${show(expected)}`
          : [
              missing.length ? `missing:\n${show(missing)}` : "",
              unexpected.length ? `unexpected:\n${show(unexpected)}` : "",
            ]
              .filter(Boolean)
              .join("\n"),
    };
  },
  toHaveNoRows(received: unknown) {
    const rows = rowsOf(received);
    if (!rows) return { pass: false, message: () => "expected a list of rows (objects)" };
    return {
      pass: rows.length === 0,
      message: () =>
        rows.length === 0
          ? "expected some rows, got none"
          : `expected no rows, got:\n${show(rows)}`,
    };
  },
});
