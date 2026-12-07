import type { OntologyMetadata } from "./metadata.ts";
import { blankBinds, outputPredicates, readOsdkBinds } from "./osdk.ts";
import {
  type FoundryEvaluateOptions,
  type FoundryVadalog,
  records,
  type VadalogResult,
} from "./vadalog.ts";
import { vadalogLiteral } from "./values.ts";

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
 * an object lacks throws. With `metadata`, values follow their property's
 * type as the engine reads it from Foundry: an OSDK `long` string is a number.
 */
export function withMockObjects(
  program: string,
  objects: MockObjects,
  metadata?: OntologyMetadata,
): string {
  const byType = groupObjects(objects);
  return replaceReads(program, metadata, (read) => byType.get(read.objectType) ?? []);
}

/** One osdk read of a program: what it asks the ontology for. */
export interface OsdkRead {
  predicate: string;
  objectType: string;
  /** The `@schema` columns, in order: the properties the read selects. */
  $select: string[];
}

/**
 * The osdk reads of a program. Reading through a client, each becomes
 * `client(objectType).asyncIter({ $select })`, which is what a test stubs on
 * a mock client. A read without `@schema` throws.
 */
export function osdkReads(program: string): OsdkRead[] {
  return readOsdkBinds(program)
    .filter((bind) => !bind.output)
    .map((bind) => {
      const columns = bind.columns ?? [];
      if (columns.length === 0) {
        throw new TypeError(
          `"${bind.predicate}" reads ${bind.target} without an @schema: name the properties it reads, so a test can stand in for it`,
        );
      }
      return { predicate: bind.predicate, objectType: bind.target, $select: columns };
    });
}

/** An object type as an OSDK client takes it; a generated SDK's definitions fit. */
export interface ObjectTypeRef {
  type: "object";
  apiName: string;
}

/**
 * An OSDK client: `createMockClient()` from `@osdk/unit-testing`, the client
 * of an `@osdk/integration-testing` server, or a real one. Typed loosely so
 * any OSDK version fits; only `client(objectType).asyncIter(...)` is used.
 */
export type OsdkClientLike = (objectType: never) => unknown;

/**
 * The program with every osdk read replaced by facts built from what `client`
 * returns for it (see {@link osdkReads}). Each object type is passed to the
 * client as the matching entry of `objectTypes`, or as a bare
 * `{ type: "object", apiName }` when there is none. `metadata` types the
 * values as in {@link withMockObjects}.
 */
export async function readThrough(
  client: OsdkClientLike,
  program: string,
  options: { objectTypes?: readonly ObjectTypeRef[]; metadata?: OntologyMetadata } = {},
): Promise<string> {
  const { objectTypes = [], metadata } = options;
  const read = client as unknown as ObjectReader;
  const definitions = new Map(objectTypes.map((type) => [type.apiName, type]));
  const results = await Promise.all(
    osdkReads(program).map(async ({ predicate, objectType, $select }) => {
      const definition = definitions.get(objectType) ?? {
        type: "object" as const,
        apiName: objectType,
      };
      const objects: object[] = [];
      for await (const object of read(definition).asyncIter({ $select })) objects.push(object);
      return [predicate, objects] as const;
    }),
  );
  const byPredicate = new Map(results);
  return replaceReads(program, metadata, (read) => byPredicate.get(read.predicate) ?? []);
}

type ObjectReader = (objectType: ObjectTypeRef) => {
  asyncIter(options: { $select: string[] }): AsyncIterable<object>;
};

function replaceReads(
  program: string,
  metadata: OntologyMetadata | undefined,
  objectsFor: (read: OsdkRead) => readonly object[],
): string {
  const reads = osdkReads(program);
  const facts = reads.flatMap((read) => {
    const properties = metadata?.objectTypes[read.objectType]?.objectType.properties ?? {};
    const types = read.$select.map((column) => properties[column]?.dataType.type);
    return objectsFor(read).map((object, i) =>
      fact(read.predicate, read.$select, types, object, `${read.objectType} object ${i + 1}`),
    );
  });
  const blanked = blankBinds(program, new Set(reads.map((read) => read.predicate)));
  return facts.length === 0 ? blanked : `${blanked}\n${facts.join("\n")}\n`;
}

export interface VadalogTestOptions
  extends Pick<FoundryEvaluateOptions, "params" | "parallelism" | "signal"> {
  /** What the program's osdk reads see instead of the ontology. Default: none. */
  objects?: MockObjects;
  /**
   * Read each osdk input through this client instead (see {@link readThrough}):
   * a mock client's stubs, or a local ontology server's store.
   */
  client?: OsdkClientLike;
  /** Definitions to pass to `client`, e.g. from the generated SDK. */
  objectTypes?: readonly ObjectTypeRef[];
  /** Types read values as the engine reads them from Foundry (see {@link withMockObjects}). */
  metadata?: OntologyMetadata;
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
 * Runs a program as a test: its osdk reads see `objects`, or what `client`
 * returns, instead of the ontology, and its outputs are not written, so no
 * action fires. Assert on `rows(...)`, e.g. the rows an action would have
 * received, or turn them into edits with {@link actionEdits}.
 */
export async function runVadalogTest(
  vadalog: FoundryVadalog,
  program: string,
  options: VadalogTestOptions = {},
): Promise<VadalogTestRun> {
  const { objects, client, objectTypes, metadata, lite = true, ...rest } = options;
  if (objects && client) throw new TypeError("Pass objects or a client, not both");
  const tested = client
    ? await readThrough(client, program, {
        ...(objectTypes ? { objectTypes } : {}),
        ...(metadata ? { metadata } : {}),
      })
    : withMockObjects(program, objects ?? {}, metadata);
  const result = await vadalog.evaluate(tested, {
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

function fact(
  predicate: string,
  columns: string[],
  types: (string | undefined)[],
  object: object,
  where: string,
): string {
  const values = columns.map((column, i) =>
    vadalogLiteral(
      (object as Record<string, unknown>)[column],
      types[i],
      `${where}, property ${column}`,
    ),
  );
  return `${predicate}(${values.join(", ")}).`;
}

function canonical(row: Record<string, unknown>): string {
  return JSON.stringify(
    Object.keys(row)
      .sort()
      .map((key) => [key, row[key]]),
  );
}
