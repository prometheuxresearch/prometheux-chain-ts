import type { OntologyMetadata } from "./metadata.ts";
import {
  checkBinds,
  type OsdkBind,
  type OsdkBindIssue,
  osdkBindsFor,
  osdkBindsFromAnalysis,
} from "./osdk.ts";
import {
  applyRewrites,
  diffOntology,
  impactOnBinds,
  lockBinds,
  type OntologyDiff,
  type OntologyLock,
  type SchemaRewrite,
  type SyncIssue,
} from "./sync.ts";
import { type FoundryVadalog, VadalogError } from "./vadalog.ts";

/** The binds for one object type, written to a file a build regenerates. */
export interface VadalogModule {
  objectType: string;
  /** `<name>.vada`, from the last segment of the API name, or the whole API name when two collide. */
  file: string;
  text: string;
}

/**
 * One module per object type: the bind that reads it, with every property as a column. A build
 * writes them from the ontology it just built, so a new object type has its predicate as soon as
 * it exists; a program copies the bind and keeps only the columns its rules use. Action binds
 * are left to the programs that write, which `checkOsdkBinds` checks by name.
 */
export function vadalogModules(metadata: OntologyMetadata): VadalogModule[] {
  const names = Object.keys(metadata.objectTypes).sort();
  const short = (apiName: string) => apiName.split(".").pop() ?? apiName;
  const taken = names.map(short);
  return names.map((objectType) => {
    const scaffold = osdkBindsFor(metadata, objectType);
    const primaryKey = metadata.objectTypes[objectType]?.objectType.primaryKey;
    const name = short(objectType);
    const unique = taken.indexOf(name) === taken.lastIndexOf(name);
    return {
      objectType,
      file: `${unique ? name : objectType}.vada`,
      text: [
        `% ${objectType}: generated from the ontology metadata, do not edit.`,
        "% Copy the bind into a program and keep only the columns its rules use.",
        `% Primary key: ${primaryKey}.`,
        "",
        scaffold.read.text,
        "",
      ].join("\n"),
    };
  });
}

export type ProgramIssue = SyncIssue | OsdkBindIssue;

export interface ProgramSync {
  /** The program with the `@schema` rewrites of declared renames applied. */
  text: string;
  rewrites: SchemaRewrite[];
  /** What the sync cannot fix by itself: the author (or an agent) decides. */
  issues: ProgramIssue[];
}

export interface SyncResult {
  /** What changed since the lock; absent when there was no lock yet. */
  diff?: OntologyDiff;
  programs: Record<string, ProgramSync>;
  /** The lock for the synced programs, absent while any program has issues. */
  lock?: OntologyLock;
}

/**
 * Brings a repository's programs in step with a new ontology build. The engine reads each
 * program, through the compute module's `analyze`: its osdk binds and their `@schema` columns.
 * With a lock it diffs the build against it and rewrites the `@schema` columns of renames; the
 * engine reads the rewritten program again, and a rewrite it does not read as intended is not
 * applied but reported. Then it checks every osdk bind by name against the build, so binds a
 * program added since the lock are checked too. When no program has an issue it returns the
 * lock to commit once the tests pass.
 *
 * Rejects when the compute module cannot read a program (`INVALID_PROGRAM`, unreachable...)
 * or does not report `@schema` columns (`SCHEMA_COLUMNS_UNSUPPORTED`): nothing else reads it.
 */
export async function syncPrograms(options: {
  metadata: OntologyMetadata;
  /** Program text by path. */
  programs: Readonly<Record<string, string>>;
  /** Reads the programs: `createFoundryVadalog` on the compute module the programs run on. */
  vadalog: Pick<FoundryVadalog, "analyze">;
  lock?: OntologyLock;
  /** `"<target>.<old>"` to `"<new>"`, or to `null` for a removal, as for {@link diffOntology}. */
  renames?: Readonly<Record<string, string | null>>;
  signal?: AbortSignal;
}): Promise<SyncResult> {
  const { metadata, lock, renames, vadalog, signal } = options;
  const diff = lock ? diffOntology(lock, metadata, renames) : undefined;
  const synced: [string, ProgramSync & { binds: OsdkBind[] }][] = [];
  for (const [path, program] of Object.entries(options.programs)) {
    const read = async (text: string) => {
      try {
        return osdkBindsFromAnalysis(text, await vadalog.analyze(text, signal));
      } catch (error) {
        if (error instanceof VadalogError) {
          throw new VadalogError(`${path}: ${error.message}`, error.code);
        }
        throw error;
      }
    };
    synced.push([path, await syncProgram(program, metadata, diff, read)]);
  }
  const programs = Object.fromEntries(
    synced.map(([path, { text, rewrites, issues }]) => [path, { text, rewrites, issues }]),
  );
  const clean = synced.every(([, program]) => program.issues.length === 0);
  const binds = synced.flatMap(([, program]) => program.binds);
  return {
    ...(diff ? { diff } : {}),
    programs,
    ...(clean ? { lock: lockBinds(metadata, binds) } : {}),
  };
}

async function syncProgram(
  program: string,
  metadata: OntologyMetadata,
  diff: OntologyDiff | undefined,
  read: (text: string) => Promise<OsdkBind[]>,
): Promise<ProgramSync & { binds: OsdkBind[] }> {
  const binds = await read(program);
  const impact = diff ? impactOnBinds(binds, diff) : { rewrites: [], issues: [] };
  let text = program;
  let rewrites = impact.rewrites;
  let final = binds;
  const issues: ProgramIssue[] = [...impact.issues];
  if (rewrites.length > 0) {
    const rewritten = applyRewrites(program, rewrites);
    const after = await read(rewritten);
    const unread = unverified(expectedAfter(binds, rewrites), after);
    if (unread.length === 0) {
      text = rewritten;
      final = after;
    } else {
      issues.push(...unread);
      rewrites = [];
    }
  }
  const key = (issue: ProgramIssue) => `${issue.predicate}\u0000${issue.name ?? ""}`;
  const reported = new Set(issues.map(key));
  const checks = checkBinds(final, metadata).filter((issue) => !reported.has(key(issue)));
  return { text, rewrites, issues: [...issues, ...checks], binds: final };
}

/** The binds as the rewrites intend the engine to read them: only renamed columns differ. */
function expectedAfter(binds: readonly OsdkBind[], rewrites: readonly SchemaRewrite[]): OsdkBind[] {
  return binds.map((bind) => {
    const renames = new Map(
      rewrites.filter((r) => r.predicate === bind.predicate).map((r) => [r.from, r.to]),
    );
    if (!bind.columns || renames.size === 0) return bind;
    return { ...bind, columns: bind.columns.map((column) => renames.get(column) ?? column) };
  });
}

/** An issue for each expected bind the engine does not read from the rewritten program. */
function unverified(expected: readonly OsdkBind[], actual: readonly OsdkBind[]): SyncIssue[] {
  const signature = (bind: OsdkBind) =>
    JSON.stringify([bind.predicate, bind.ontologyRid, bind.target, bind.output, bind.columns]);
  const left = actual.map(signature);
  return expected.flatMap((bind) => {
    const at = left.indexOf(signature(bind));
    if (at >= 0) {
      left.splice(at, 1);
      return [];
    }
    const found = actual.find((b) => b.predicate === bind.predicate)?.columns;
    return [
      {
        code: "REWRITE_UNVERIFIED" as const,
        predicate: bind.predicate,
        target: bind.target,
        line: bind.line,
        message:
          `${bind.predicate} (line ${bind.line}): after the rewrite the engine reads its columns as ` +
          `${JSON.stringify(found ?? null)}, not ${JSON.stringify(bind.columns ?? null)}; the rewrite is not applied`,
      },
    ];
  });
}
