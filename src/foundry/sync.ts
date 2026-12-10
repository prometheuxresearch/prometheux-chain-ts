import type { DataType, OntologyMetadata } from "./metadata.ts";
import { type OsdkBind, readOsdkBinds, renameSchemaColumns } from "./osdk.ts";

/**
 * The ontology a repository's programs were last synced against, committed
 * next to them (e.g. `vadalog/ontology.lock.json`). It holds only the object
 * types and actions the programs bind, with each property's or parameter's
 * type, so the next build can be compared with it.
 */
export interface OntologyLock {
  version: 1;
  ontologyRid: string;
  objectTypes: Record<string, { primaryKey: string; properties: Record<string, string> }>;
  actionTypes: Record<string, { parameters: Record<string, LockedParameter> }>;
}

export interface LockedParameter {
  type: string;
  required: boolean;
}

/** What changed for one object type or action since the lock, by API name. */
export type OntologyChange =
  | { kind: "targetRemoved"; target: string }
  | { kind: "added"; target: string; name: string; type: string; required?: boolean }
  | { kind: "removed"; target: string; name: string; type: string }
  /**
   * An API name change, which the metadata shows as a removal plus an addition.
   * Declared by the author, or `inferred` when it is the target's only removal
   * and only addition of that type and requiredness.
   */
  | { kind: "renamed"; target: string; name: string; to: string; inferred?: true }
  /** `widening` when every value of the old type fits the new one (integer to long). */
  | {
      kind: "typeChanged";
      target: string;
      name: string;
      from: string;
      to: string;
      widening: boolean;
    }
  | { kind: "requiredChanged"; target: string; name: string; required: boolean };

export interface OntologyDiff {
  ontologyRid: string;
  changes: OntologyChange[];
}

/** A column of a program's `@schema` that follows a declared rename. */
export interface SchemaRewrite {
  predicate: string;
  line: number;
  from: string;
  to: string;
}

export type SyncIssueCode =
  | "TARGET_REMOVED"
  | "COLUMN_REMOVED"
  | "TYPE_CHANGED"
  | "REQUIRED_PARAMETER_ADDED"
  | "PARAMETER_NOW_REQUIRED"
  /** No `@schema`: the predicate takes every property, so any added or removed one shifts its columns. */
  | "MISSING_SCHEMA"
  /** The engine does not read the rewritten program as the rewrite intended, so it is not applied. */
  | "REWRITE_UNVERIFIED";

/** A change the sync cannot apply by itself: a choice for the author or an agent. */
export interface SyncIssue {
  code: SyncIssueCode;
  predicate: string;
  target: string;
  line: number;
  name?: string;
  message: string;
}

export interface ProgramImpact {
  rewrites: SchemaRewrite[];
  issues: SyncIssue[];
}

/**
 * Locks the object types and actions that `programs` bind in this ontology.
 * Throws when a program binds one the metadata does not have: sync the
 * programs first.
 */
export function lockOntology(
  metadata: OntologyMetadata,
  programs: readonly string[],
): OntologyLock {
  return lockBinds(metadata, programs.flatMap(readOsdkBinds));
}

/** {@link lockOntology} for binds already read, e.g. by `osdkBindsFromAnalysis`. */
export function lockBinds(metadata: OntologyMetadata, binds: readonly OsdkBind[]): OntologyLock {
  const rid = metadata.ontology.rid;
  const targets = new Set(
    binds.filter((bind) => bind.ontologyRid === rid).map((bind) => bind.target),
  );
  const lock: OntologyLock = { version: 1, ontologyRid: rid, objectTypes: {}, actionTypes: {} };
  for (const target of [...targets].sort()) {
    const objectType = metadata.objectTypes[target]?.objectType;
    const action = metadata.actionTypes[target];
    if (objectType) {
      lock.objectTypes[target] = {
        primaryKey: objectType.primaryKey,
        properties: sorted(objectType.properties, (p) => typeName(p.dataType)),
      };
    } else if (action) {
      lock.actionTypes[target] = {
        parameters: sorted(action.parameters, (p) => ({
          type: typeName(p.dataType),
          required: p.required,
        })),
      };
    } else {
      throw new Error(`A program binds ${target}, which the ontology ${rid} does not have`);
    }
  }
  return lock;
}

/**
 * Compares the lock with new metadata, for the object types and actions the
 * lock holds. A removal and an addition on one target that are its only ones
 * of the same type and requiredness are read as a rename. `renames` declares
 * the others as `"<target>.<old>"` to `"<new>"`, e.g.
 * `{ "OsdkTestTrades.security": "instrument" }`, and declares a removal as
 * `"<target>.<old>"` to `null`, so it is never read as a rename of an addition
 * of the same type. A declaration that does not match the lock and the
 * metadata throws, so a typo cannot pass as a removal.
 */
export function diffOntology(
  lock: OntologyLock,
  metadata: OntologyMetadata,
  renames: Readonly<Record<string, string | null>> = {},
): OntologyDiff {
  if (metadata.ontology.rid !== lock.ontologyRid) {
    throw new Error(`The lock is for ontology ${lock.ontologyRid}, not ${metadata.ontology.rid}`);
  }
  const objectTypes = Object.entries(lock.objectTypes).flatMap(([target, locked]) => {
    const current = metadata.objectTypes[target]?.objectType;
    if (!current) return [{ kind: "targetRemoved" as const, target }];
    const now = mapValues(current.properties, (p) => ({ type: typeName(p.dataType) }));
    return compare(
      target,
      mapValues(locked.properties, (type) => ({ type })),
      now,
      renames,
    );
  });
  const actionTypes = Object.entries(lock.actionTypes).flatMap(([target, locked]) => {
    const current = metadata.actionTypes[target];
    if (!current) return [{ kind: "targetRemoved" as const, target }];
    const now = mapValues(current.parameters, (p) => ({
      type: typeName(p.dataType),
      required: p.required,
    }));
    return compare(target, locked.parameters, now, renames);
  });
  const locked = [...Object.keys(lock.objectTypes), ...Object.keys(lock.actionTypes)];
  const unused = Object.keys(renames).filter(
    (key) => !locked.some((target) => key.startsWith(`${target}.`)),
  );
  if (unused.length > 0) {
    throw new Error(
      `Renames for object types or actions the lock does not hold: ${unused.join(", ")}`,
    );
  }
  return { ontologyRid: lock.ontologyRid, changes: [...objectTypes, ...actionTypes] };
}

/**
 * What a diff means for one program, from its osdk binds: declared renames of
 * columns it uses become `@schema` rewrites; a column it uses that was removed
 * or changed type (other than a widening), a target removed, and a required
 * parameter missing from an action it writes become issues. An added
 * property, or a change to a column it does not use, has no effect.
 */
export function impactOn(program: string, diff: OntologyDiff): ProgramImpact {
  return impactOnBinds(readOsdkBinds(program), diff);
}

/** {@link impactOn} for binds already read, e.g. by `osdkBindsFromAnalysis`. */
export function impactOnBinds(binds: readonly OsdkBind[], diff: OntologyDiff): ProgramImpact {
  const impacts = binds
    .filter((bind) => bind.ontologyRid === diff.ontologyRid)
    .map((bind) =>
      bindImpact(
        bind,
        diff.changes.filter((change) => change.target === bind.target),
      ),
    );
  return {
    rewrites: impacts.flatMap((impact) => impact.rewrites),
    issues: impacts.flatMap((impact) => impact.issues),
  };
}

/** The program with its `@schema` rewrites applied. */
export function applyRewrites(program: string, rewrites: readonly SchemaRewrite[]): string {
  const predicates = [...new Set(rewrites.map((rewrite) => rewrite.predicate))];
  return predicates.reduce((text, predicate) => {
    const renames = rewrites.filter((rewrite) => rewrite.predicate === predicate);
    return renameSchemaColumns(text, predicate, new Map(renames.map((r) => [r.from, r.to])));
  }, program);
}

function bindImpact(bind: OsdkBind, changes: OntologyChange[]): ProgramImpact {
  const issue = (code: SyncIssueCode, message: string, name?: string): SyncIssue => ({
    code,
    predicate: bind.predicate,
    target: bind.target,
    line: bind.line,
    ...(name === undefined ? {} : { name }),
    message: `${bind.predicate} (line ${bind.line}): ${message}`,
  });
  if (changes.length === 0) return { rewrites: [], issues: [] };
  if (changes.some((change) => change.kind === "targetRemoved")) {
    return { rewrites: [], issues: [issue("TARGET_REMOVED", `${bind.target} no longer exists`)] };
  }
  if (!bind.columns) {
    const shifts = changes.some((c) => c.kind !== "typeChanged" && c.kind !== "requiredChanged");
    return {
      rewrites: [],
      issues: shifts
        ? [
            issue(
              "MISSING_SCHEMA",
              `${bind.target} changed shape and the bind has no @schema to keep its columns in place`,
            ),
          ]
        : [],
    };
  }
  const columns = bind.columns;
  const used = (name: string) => columns.includes(name);
  const rewrites = changes.flatMap((change) =>
    change.kind === "renamed" && used(change.name)
      ? [{ predicate: bind.predicate, line: bind.line, from: change.name, to: change.to }]
      : [],
  );
  const issues = changes.flatMap((change): SyncIssue[] => {
    switch (change.kind) {
      case "removed":
        return used(change.name)
          ? [
              issue(
                "COLUMN_REMOVED",
                `${bind.target}.${change.name} was removed and the program uses it`,
                change.name,
              ),
            ]
          : [];
      case "typeChanged":
        return used(change.name) && !change.widening
          ? [
              issue(
                "TYPE_CHANGED",
                `${bind.target}.${change.name} changed from ${change.from} to ${change.to}`,
                change.name,
              ),
            ]
          : [];
      case "added":
        return bind.output && change.required && !used(change.name)
          ? [
              issue(
                "REQUIRED_PARAMETER_ADDED",
                `${bind.target} has a new required parameter ${change.name} (${change.type}): decide what the program passes`,
                change.name,
              ),
            ]
          : [];
      case "requiredChanged":
        return bind.output && change.required && !used(change.name)
          ? [
              issue(
                "PARAMETER_NOW_REQUIRED",
                `${bind.target}.${change.name} is now required: decide what the program passes`,
                change.name,
              ),
            ]
          : [];
      case "renamed":
      case "targetRemoved":
        return [];
      default: {
        const unhandled: never = change;
        throw new Error(`Unhandled change ${JSON.stringify(unhandled)}`);
      }
    }
  });
  return { rewrites, issues };
}

interface Field {
  type: string;
  required?: boolean;
}

function compare(
  target: string,
  before: Record<string, Field>,
  after: Record<string, Field>,
  renames: Readonly<Record<string, string | null>>,
): OntologyChange[] {
  const declared = new Map(
    Object.entries(renames)
      .filter(([key]) => key.startsWith(`${target}.`))
      .map(([key, to]) => [key.slice(target.length + 1), to]),
  );
  for (const [from, to] of declared) {
    if (to === null && (!(from in before) || from in after)) {
      throw new Error(
        `Removal of ${target}.${from} does not match: ${from} must be in the lock only`,
      );
    }
    if (to !== null && (!(from in before) || from in after || !(to in after) || to in before)) {
      throw new Error(
        `Rename ${target}.${from} to ${to} does not match: ${from} must be in the lock only and ${to} in the new metadata only`,
      );
    }
  }
  const declaredRenames = [...declared].filter(
    (entry): entry is [string, string] => entry[1] !== null,
  );
  const inferred = inferRenames(before, after, declared);
  const renamed = new Map([...declaredRenames, ...inferred]);
  const newName = (name: string) => renamed.get(name) ?? name;
  const targets = new Set(renamed.values());
  const changes: OntologyChange[] = [];
  for (const [name, field] of Object.entries(before)) {
    const now = after[newName(name)];
    if (!now) {
      changes.push({ kind: "removed", target, name, type: field.type });
      continue;
    }
    if (renamed.has(name)) {
      changes.push({
        kind: "renamed",
        target,
        name,
        to: newName(name),
        ...(inferred.has(name) ? { inferred: true as const } : {}),
      });
    }
    if (now.type !== field.type) {
      const widening = widens(field.type, now.type);
      changes.push({
        kind: "typeChanged",
        target,
        name: newName(name),
        from: field.type,
        to: now.type,
        widening,
      });
    }
    if (
      field.required !== undefined &&
      now.required !== undefined &&
      now.required !== field.required
    ) {
      changes.push({
        kind: "requiredChanged",
        target,
        name: newName(name),
        required: now.required,
      });
    }
  }
  for (const [name, field] of Object.entries(after)) {
    if (name in before || targets.has(name)) continue;
    changes.push({
      kind: "added",
      target,
      name,
      type: field.type,
      ...(field.required === undefined ? {} : { required: field.required }),
    });
  }
  return changes;
}

function inferRenames(
  before: Record<string, Field>,
  after: Record<string, Field>,
  declared: ReadonlyMap<string, string | null>,
): Map<string, string> {
  const declaredTargets = new Set(declared.values());
  const removed = Object.entries(before).filter(
    ([name]) => !(name in after) && !declared.has(name),
  );
  const added = Object.entries(after).filter(
    ([name]) => !(name in before) && !declaredTargets.has(name),
  );
  const signature = (field: Field) => `${field.type}|${field.required ?? ""}`;
  const named = (fields: [string, Field][], sig: string) =>
    fields.filter(([, field]) => signature(field) === sig).map(([name]) => name);
  return new Map(
    removed.flatMap(([from, field]): [string, string][] => {
      const sig = signature(field);
      const [to, ...others] = named(added, sig);
      const unique = to !== undefined && others.length === 0 && named(removed, sig).length === 1;
      return unique ? [[from, to]] : [];
    }),
  );
}

const WIDER: Record<string, string[]> = {
  byte: ["short", "integer", "long"],
  short: ["integer", "long"],
  integer: ["long"],
  float: ["double"],
};

function widens(from: string, to: string): boolean {
  return WIDER[from]?.includes(to) ?? false;
}

function typeName(dataType: DataType): string {
  return dataType.type === "object" ? `object:${dataType.objectTypeApiName ?? ""}` : dataType.type;
}

function sorted<T, U>(record: Record<string, T>, value: (t: T) => U): Record<string, U> {
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, value(record[key] as T)]),
  );
}

function mapValues<T, U>(record: Record<string, T>, value: (t: T) => U): Record<string, U> {
  return Object.fromEntries(Object.entries(record).map(([key, v]) => [key, value(v)]));
}
