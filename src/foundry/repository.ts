import type { OntologyMetadata } from "./metadata.ts";
import { checkOsdkBinds, type OsdkBindIssue, osdkBindsFor } from "./osdk.ts";
import {
  applyRewrites,
  diffOntology,
  impactOn,
  lockOntology,
  type OntologyDiff,
  type OntologyLock,
  type SchemaRewrite,
  type SyncIssue,
} from "./sync.ts";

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
 * Brings a repository's programs in step with a new ontology build. With a lock it diffs the
 * build against it and rewrites the `@schema` columns of declared renames; then it checks every
 * osdk bind by name against the build, so binds a program added since the lock are checked
 * too. When no program has an issue it returns the lock to commit once the tests pass.
 */
export function syncPrograms(options: {
  metadata: OntologyMetadata;
  /** Program text by path. */
  programs: Readonly<Record<string, string>>;
  lock?: OntologyLock;
  /** `"<target>.<old>"` to `"<new>"`, as for {@link diffOntology}. */
  renames?: Readonly<Record<string, string>>;
}): SyncResult {
  const { metadata, lock, renames } = options;
  const diff = lock ? diffOntology(lock, metadata, renames) : undefined;
  const programs = Object.fromEntries(
    Object.entries(options.programs).map(([path, program]) => [
      path,
      syncProgram(program, metadata, diff),
    ]),
  );
  const clean = Object.values(programs).every((program) => program.issues.length === 0);
  const texts = Object.values(programs).map((program) => program.text);
  return {
    ...(diff ? { diff } : {}),
    programs,
    ...(clean ? { lock: lockOntology(metadata, texts) } : {}),
  };
}

function syncProgram(
  program: string,
  metadata: OntologyMetadata,
  diff: OntologyDiff | undefined,
): ProgramSync {
  const impact = diff ? impactOn(program, diff) : { rewrites: [], issues: [] };
  const text = applyRewrites(program, impact.rewrites);
  const key = (issue: ProgramIssue) => `${issue.predicate}\u0000${issue.name ?? ""}`;
  const reported = new Set(impact.issues.map(key));
  const checks = checkOsdkBinds(text, metadata).filter((issue) => !reported.has(key(issue)));
  return { text, rewrites: impact.rewrites, issues: [...impact.issues, ...checks] };
}
