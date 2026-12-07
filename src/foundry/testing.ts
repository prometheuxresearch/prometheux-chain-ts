import { blankBinds, outputPredicates, readOsdkBinds } from "./osdk.ts";
import {
  type FoundryEvaluateOptions,
  type FoundryVadalog,
  records,
  type VadalogResult,
} from "./vadalog.ts";

/**
 * Objects standing in for the ontology in a test, by object type API name.
 * OSDK objects (from `createMockOsdkObject`, for instance) can be passed as a
 * list instead: each is filed under its `$objectType` or `$apiName`.
 */
export type MockObjects = Readonly<Record<string, readonly object[]>> | readonly object[];

/**
 * The program with every osdk bind it reads replaced by facts built from
 * `objects`: each object becomes one fact of the bind's predicate, its values
 * taken by name in the order of the predicate's `@schema`. An object type
 * with no mock objects reads as empty; nothing is read from Foundry.
 * Strings, finite numbers, bigints, booleans (`#T`/`#F`) and dates (ISO
 * strings) are written as Vadalog literals; a property a `@schema` reads but
 * an object lacks throws.
 */
export function withMockObjects(program: string, objects: MockObjects): string {
  const byType = groupObjects(objects);
  const reads = readOsdkBinds(program).filter((bind) => !bind.output);
  const facts = reads.flatMap((bind) => {
    const columns = bind.columns ?? [];
    if (columns.length === 0) {
      throw new TypeError(
        `"${bind.predicate}" reads ${bind.target} without an @schema: name the properties it reads, so mock objects can stand in for it`,
      );
    }
    return (byType.get(bind.target) ?? []).map((object, i) =>
      fact(bind.predicate, columns, object, `${bind.target} mock object ${i + 1}`),
    );
  });
  const blanked = blankBinds(program, new Set(reads.map((bind) => bind.predicate)));
  return facts.length === 0 ? blanked : `${blanked}\n${facts.join("\n")}\n`;
}

export interface VadalogTestOptions
  extends Pick<FoundryEvaluateOptions, "params" | "parallelism" | "signal"> {
  /** What the program's osdk reads see instead of the ontology. Default: none. */
  objects?: MockObjects;
  /** Run in the engine's lite mode. Default true. */
  lite?: boolean;
}

export interface VadalogTestRun {
  result: VadalogResult;
  /**
   * The rows of an output, as objects keyed by column: name it by predicate,
   * or by the action (or other bind target) the output would have written to.
   */
  rows(name: string): Record<string, unknown>[];
}

/**
 * Runs a program as a test: its osdk reads see `objects` instead of the
 * ontology (see {@link withMockObjects}) and its outputs are not written, so
 * no action fires. Assert on `rows(...)`, e.g. the rows an action would have
 * received.
 */
export async function runVadalogTest(
  vadalog: FoundryVadalog,
  program: string,
  options: VadalogTestOptions = {},
): Promise<VadalogTestRun> {
  const { objects = {}, lite = true, ...rest } = options;
  const result = await vadalog.evaluate(withMockObjects(program, objects), {
    ...rest,
    lite,
    applyOutputs: false,
  });
  const outputs = new Set([...outputPredicates(program), ...Object.keys(result.rows)]);
  const targets = new Map(
    (result.skippedOutputs ?? []).map((bind) => [bind.table, bind.predicate]),
  );
  return {
    result,
    rows(name) {
      const predicate = outputs.has(name) ? name : targets.get(name);
      if (predicate === undefined) {
        throw new Error(
          `"${name}" is not an output of this program, nor what one writes to. Outputs: ${[...outputs, ...targets.keys()].join(", ")}`,
        );
      }
      return records(result, predicate);
    },
  };
}

/** What two lists of rows disagree on, compared as multisets (order does not matter). */
export function compareRows(
  actual: readonly Record<string, unknown>[],
  expected: readonly Record<string, unknown>[],
): { missing: Record<string, unknown>[]; unexpected: Record<string, unknown>[] } {
  const left = [...actual];
  const missing = expected.filter((row) => {
    const i = left.findIndex((candidate) => canonical(candidate) === canonical(row));
    if (i < 0) return true;
    left.splice(i, 1);
    return false;
  });
  return { missing: [...missing], unexpected: left };
}

function isList(objects: MockObjects): objects is readonly object[] {
  return Array.isArray(objects);
}

function groupObjects(objects: MockObjects): Map<string, readonly object[]> {
  if (!isList(objects)) return new Map(Object.entries(objects));
  const groups = new Map<string, object[]>();
  for (const object of objects) {
    const type = objectType(object);
    groups.set(type, [...(groups.get(type) ?? []), object]);
  }
  return groups;
}

function objectType(object: object): string {
  const fields = object as { $objectType?: unknown; $apiName?: unknown };
  const type = fields.$objectType ?? fields.$apiName;
  if (typeof type !== "string") {
    throw new TypeError(
      "A mock object passed in a list needs $objectType or $apiName; pass { ObjectType: [...] } otherwise",
    );
  }
  return type;
}

function fact(predicate: string, columns: string[], object: object, where: string): string {
  const values = columns.map((column) =>
    literal((object as Record<string, unknown>)[column], `${where}, property ${column}`),
  );
  return `${predicate}(${values.join(", ")}).`;
}

function literal(value: unknown, where: string): string {
  if (typeof value === "string") return `"${value.replaceAll('"', '""')}"`;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "boolean") return value ? "#T" : "#F";
  if (value instanceof Date) return `"${value.toISOString()}"`;
  const what = value === undefined || value === null ? "no value" : `a ${typeof value}`;
  throw new TypeError(`${where}: ${what}, which a Vadalog fact cannot hold`);
}

function canonical(row: Record<string, unknown>): string {
  return JSON.stringify(
    Object.keys(row)
      .sort()
      .map((key) => [key, row[key]]),
  );
}
