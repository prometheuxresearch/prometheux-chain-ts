import type {
  ActionTypeMetadata,
  DataType,
  ObjectTypeMetadata,
  OntologyMetadata,
} from "./metadata.ts";
import { type FoundryAnalyzeResult, VadalogError } from "./vadalog.ts";

/**
 * An osdk bind in a Vadalog program: `@bind("<predicate>", "osdk",
 * "<ontology rid>", "<object type or action>")`, with the columns its
 * `@schema` names, in the order the predicate's terms take them.
 */
export interface OsdkBind {
  predicate: string;
  ontologyRid: string;
  /** API name of the object type it reads, or of the action it fires. */
  target: string;
  /** From the predicate's `@schema`; absent when the program declares none. */
  columns?: string[];
  /** Whether the predicate is an `@output`, i.e. the program writes it. */
  output: boolean;
  /** 1-based line of the `@bind`. */
  line: number;
}

export type OsdkBindIssueCode =
  /** The bind's ontology is none of the ones checked against. */
  | "UNKNOWN_ONTOLOGY"
  /** The ontology has no object type or action with that API name. */
  | "UNKNOWN_TARGET"
  /** No `@schema` for the predicate, so its columns depend on the order Foundry lists them in. */
  | "MISSING_SCHEMA"
  | "DUPLICATE_COLUMN"
  /** A column the object type has no property for. */
  | "UNKNOWN_PROPERTY"
  /** A column the action has no parameter for. */
  | "UNKNOWN_PARAMETER"
  /** A required action parameter the `@schema` leaves out. */
  | "MISSING_PARAMETER"
  /** Bound to an action but not an `@output`, so the action never fires. */
  | "ACTION_NOT_OUTPUT";

export interface OsdkBindIssue {
  code: OsdkBindIssueCode;
  predicate: string;
  target: string;
  line: number;
  /** The column, property or parameter the issue is about, when there is one. */
  name?: string;
  message: string;
}

/** The binds `osdkBindsFor` writes for one object type, to paste into a program. */
export interface OsdkBindScaffold {
  /** Reads the object type: every property, primary key first. */
  read: ScaffoldedBind;
  /** One per action that creates, edits or deletes the object type. */
  actions: (ScaffoldedBind & { action: string })[];
}

export interface ScaffoldedBind {
  predicate: string;
  columns: string[];
  /** The annotations, one per line (`@output` included for actions). */
  text: string;
}

const BIND = /@bind\s*\(\s*"([^"]*)"\s*,\s*"([^"]*)"\s*,\s*"([^"]*)"\s*,\s*"([^"]*)"\s*\)/g;
const SCHEMA = /@schema\s*\(\s*"([^"]*)"\s*,\s*"([^"]*)"\s*\)/g;
const OUTPUT = /@output\s*\(\s*"([^"]*)"\s*\)/g;

/** Lists a program's osdk binds. `%` comments are ignored. */
export function readOsdkBinds(program: string): OsdkBind[] {
  const code = stripComments(program);
  const schemas = new Map([...code.matchAll(SCHEMA)].map((m) => [m[1], parseColumns(m[2])]));
  const outputs = new Set([...code.matchAll(OUTPUT)].map((m) => m[1]));
  return [...code.matchAll(BIND)]
    .filter((m) => m[2]?.toLowerCase() === "osdk")
    .map((m) => {
      const predicate = m[1] ?? "";
      const columns = schemas.get(predicate);
      return {
        predicate,
        ontologyRid: m[3] ?? "",
        target: m[4] ?? "",
        ...(columns ? { columns } : {}),
        output: outputs.has(predicate),
        line: lineOf(code, m.index),
      };
    });
}

/**
 * A program's osdk binds as the engine reads them, from `FoundryVadalog.analyze`
 * on that program. Only `line` comes from the text, to point the author at the
 * bind (0 when it cannot be found). Throws `SCHEMA_COLUMNS_UNSUPPORTED` when the
 * compute module does not report `@schema` columns, which a bind without
 * `columns` could not then be told apart from.
 */
export function osdkBindsFromAnalysis(program: string, analysis: FoundryAnalyzeResult): OsdkBind[] {
  if (!analysis.schemaColumns) {
    throw new VadalogError(
      "The compute module does not report @schema columns: deploy a version of it that does",
      "SCHEMA_COLUMNS_UNSUPPORTED",
    );
  }
  const code = stripComments(program);
  const read = (binds: FoundryAnalyzeResult["inputBinds"], output: boolean): OsdkBind[] =>
    binds
      .filter((bind) => bind.datasourceType.toLowerCase() === "osdk")
      .map((bind) => ({
        predicate: bind.predicate,
        ontologyRid: bind.path,
        target: bind.table,
        ...(bind.columns ? { columns: bind.columns } : {}),
        output,
        line: bindLine(code, bind.predicate),
      }));
  return [...read(analysis.inputBinds, false), ...read(analysis.outputBinds, true)];
}

/** The program's `@output` predicates. `%` comments are ignored. */
export function outputPredicates(program: string): string[] {
  return [...new Set([...stripComments(program).matchAll(OUTPUT)].map((m) => m[1] ?? ""))];
}

/**
 * The program with the `@bind` of each of `predicates` blanked out, its dot
 * included. Lengths and line breaks are kept, so the engine's line numbers
 * still match the caller's program.
 */
export function blankBinds(program: string, predicates: ReadonlySet<string>): string {
  const code = stripComments(program);
  let out = program;
  for (const m of code.matchAll(BIND)) {
    if (!predicates.has(m[1] ?? "")) continue;
    const dot = /^\s*\./.exec(code.slice(m.index + m[0].length));
    const end = m.index + m[0].length + (dot?.[0].length ?? 0);
    out = out.slice(0, m.index) + out.slice(m.index, end).replace(/[^\n]/g, " ") + out.slice(end);
  }
  return out;
}

/**
 * The program with columns of `predicate`'s `@schema` renamed (`renames` maps
 * old to new). The rest of the text, and the list's quoting and spacing, stay
 * as they were.
 */
export function renameSchemaColumns(
  program: string,
  predicate: string,
  renames: ReadonlyMap<string, string>,
): string {
  const code = stripComments(program);
  let out = program;
  for (const m of [...code.matchAll(SCHEMA)].reverse()) {
    if (m[1] !== predicate) continue;
    const list = m[2] ?? "";
    const start = m.index + m[0].lastIndexOf(list);
    const renamed = list.replace(
      /(['"]?)([^,'"[\]\s]+)\1/g,
      (token, quote: string, name: string) =>
        renames.has(name) ? `${quote}${renames.get(name)}${quote}` : token,
    );
    out = out.slice(0, start) + renamed + out.slice(start + list.length);
  }
  return out;
}

/**
 * Checks a program's osdk binds against the ontologies they point at, by name:
 * every column an object-type bind reads must be a property, and an action
 * bind must name each required parameter and nothing the action does not take.
 * An empty list means the program still fits the ontology.
 */
export function checkOsdkBinds(
  program: string,
  ontologies: OntologyMetadata | OntologyMetadata[],
): OsdkBindIssue[] {
  return checkBinds(readOsdkBinds(program), ontologies);
}

/** {@link checkOsdkBinds} for binds already read, e.g. by {@link osdkBindsFromAnalysis}. */
export function checkBinds(
  binds: readonly OsdkBind[],
  ontologies: OntologyMetadata | OntologyMetadata[],
): OsdkBindIssue[] {
  const byRid = new Map([ontologies].flat().map((o) => [o.ontology.rid, o]));
  return binds.flatMap((bind) => checkBind(bind, byRid.get(bind.ontologyRid)));
}

/**
 * Writes the osdk binds for one object type and the actions that change it.
 * Read the result as a starting point: a program keeps the columns it uses,
 * in the order its rules write them, and `checkOsdkBinds` keeps it honest.
 */
export function osdkBindsFor(metadata: OntologyMetadata, objectType: string): OsdkBindScaffold {
  const type = metadata.objectTypes[objectType]?.objectType;
  if (!type) throw new Error(`The ontology has no object type ${objectType}`);
  const rid = metadata.ontology.rid;
  const readColumns = primaryKeyFirst(Object.keys(type.properties), type.primaryKey);
  const actions = Object.values(metadata.actionTypes)
    .filter((action) => changes(action, objectType))
    .map((action) => {
      const predicate = predicateName(action.apiName);
      const columns = actionColumns(action, type);
      return {
        action: action.apiName,
        predicate,
        columns,
        text: [
          `@output("${predicate}").`,
          ...bindLines(predicate, rid, action.apiName, columns),
        ].join("\n"),
      };
    });
  const readPredicate = predicateName(objectType);
  return {
    read: {
      predicate: readPredicate,
      columns: readColumns,
      text: bindLines(readPredicate, rid, objectType, readColumns).join("\n"),
    },
    actions,
  };
}

function checkBind(bind: OsdkBind, ontology: OntologyMetadata | undefined): OsdkBindIssue[] {
  const issue = (code: OsdkBindIssueCode, message: string, name?: string): OsdkBindIssue => ({
    code,
    predicate: bind.predicate,
    target: bind.target,
    line: bind.line,
    ...(name === undefined ? {} : { name }),
    message: `${bind.predicate} (line ${bind.line}): ${message}`,
  });
  if (!ontology) return [issue("UNKNOWN_ONTOLOGY", `ontology ${bind.ontologyRid} is not checked`)];
  const objectType = ontology.objectTypes[bind.target]?.objectType;
  const action = ontology.actionTypes[bind.target];
  if (!objectType && !action) {
    return [issue("UNKNOWN_TARGET", `no object type or action ${bind.target}`)];
  }
  if (!bind.columns) {
    return [issue("MISSING_SCHEMA", `add a @schema naming the columns of ${bind.target}`)];
  }
  const duplicates = bind.columns
    .filter((column, i, all) => all.indexOf(column) !== i)
    .map((column) => issue("DUPLICATE_COLUMN", `${column} is listed twice`, column));
  if (objectType) return [...duplicates, ...checkRead(bind.columns, objectType, issue)];
  return [...duplicates, ...checkAction(bind, action, issue)];
}

type MakeIssue = (code: OsdkBindIssueCode, message: string, name?: string) => OsdkBindIssue;

function checkRead(columns: string[], type: ObjectTypeMetadata, issue: MakeIssue): OsdkBindIssue[] {
  const properties = Object.keys(type.properties);
  return columns
    .filter((column) => !(column in type.properties))
    .map((column) =>
      issue(
        "UNKNOWN_PROPERTY",
        `${type.apiName} has no property ${column}${didYouMean(column, properties)}`,
        column,
      ),
    );
}

function checkAction(
  bind: OsdkBind,
  action: ActionTypeMetadata | undefined,
  issue: MakeIssue,
): OsdkBindIssue[] {
  if (!action) return [];
  const columns = bind.columns ?? [];
  const parameters = Object.keys(action.parameters);
  const notOutput = bind.output
    ? []
    : [issue("ACTION_NOT_OUTPUT", `add @output("${bind.predicate}") or the action never fires`)];
  const unknown = columns
    .filter((column) => !(column in action.parameters))
    .map((column) =>
      issue(
        "UNKNOWN_PARAMETER",
        `${action.apiName} has no parameter ${column}${didYouMean(column, parameters)}`,
        column,
      ),
    );
  const missing = Object.entries(action.parameters)
    .filter(([name, parameter]) => parameter.required && !columns.includes(name))
    .map(([name]) =>
      issue("MISSING_PARAMETER", `${action.apiName} requires parameter ${name}`, name),
    );
  return [...notOutput, ...unknown, ...missing];
}

/**
 * The bind for one object type or action, by API name. An object type is read,
 * with every property and the primary key first; an action is written, with
 * `@output`, its object parameters first and the required parameters before
 * the optional ones. Function-backed actions qualify: only their parameters
 * matter. Throws when the ontology has neither.
 */
export function osdkBindFor(
  metadata: OntologyMetadata,
  apiName: string,
): ScaffoldedBind & { kind: "objectType" | "action" } {
  if (metadata.objectTypes[apiName]) {
    return { kind: "objectType", ...osdkBindsFor(metadata, apiName).read };
  }
  const action = metadata.actionTypes[apiName];
  if (!action) throw new Error(`The ontology has no object type or action ${apiName}`);
  const predicate = predicateName(apiName);
  const parameters = Object.entries(action.parameters);
  const objects = parameters.filter(([, p]) => p.dataType.type === "object");
  const rest = parameters.filter(([, p]) => p.dataType.type !== "object");
  const columns = [
    ...objects,
    ...rest.filter(([, p]) => p.required),
    ...rest.filter(([, p]) => !p.required),
  ].map(([name]) => name);
  return {
    kind: "action",
    predicate,
    columns,
    text: [
      `@output("${predicate}").`,
      ...bindLines(predicate, metadata.ontology.rid, apiName, columns),
    ].join("\n"),
  };
}

/** Whether an action creates, edits or deletes objects of this type. */
function changes(action: ActionTypeMetadata, objectType: string): boolean {
  const byOperation = (action.operations ?? []).some((o) => o.objectTypeApiName === objectType);
  return (
    byOperation || Object.values(action.parameters).some((p) => refersTo(p.dataType, objectType))
  );
}

/** The object parameter first (the object an edit or delete changes), then the primary key. */
function actionColumns(action: ActionTypeMetadata, type: ObjectTypeMetadata): string[] {
  const names = Object.keys(action.parameters);
  const objects = names.filter((n) => refersTo(action.parameters[n]?.dataType, type.apiName));
  const others = primaryKeyFirst(
    names.filter((n) => !objects.includes(n)),
    type.primaryKey,
  );
  return [...objects, ...others];
}

function refersTo(dataType: DataType | undefined, objectType: string): boolean {
  return dataType?.type === "object" && dataType.objectTypeApiName === objectType;
}

function primaryKeyFirst(names: string[], primaryKey: string): string[] {
  return names.includes(primaryKey)
    ? [primaryKey, ...names.filter((n) => n !== primaryKey)]
    : names;
}

function bindLines(predicate: string, rid: string, target: string, columns: string[]): string[] {
  const schema = columns.map((c) => `'${c}'`).join(",");
  return [
    `@bind("${predicate}", "osdk", "${rid}", "${target}").`,
    `@schema("${predicate}", "[${schema}]").`,
  ];
}

/** `create-trade-order` -> `createTradeOrder`; `Trade` -> `trade`. */
function predicateName(apiName: string): string {
  const words = (apiName.split(".").pop() ?? apiName).split(/[^0-9A-Za-z]+/).filter(Boolean);
  const camel = words.map((w, i) => (i === 0 ? w : w[0]?.toUpperCase() + w.slice(1))).join("");
  return camel.charAt(0).toLowerCase() + camel.slice(1);
}

/** Suggests the name that differs only in case, `_` or `-` (`trade_id` for `tradeId`). */
function didYouMean(name: string, candidates: string[]): string {
  const key = normalize(name);
  const match = candidates.find((c) => normalize(c) === key);
  return match ? ` (did you mean ${match}?)` : "";
}

function normalize(name: string): string {
  return name.toLowerCase().replace(/[_\-\s]/g, "");
}

/** `"['a','b']"` or `"[a, b]"` -> `["a", "b"]`. */
function parseColumns(schema: string | undefined): string[] {
  const inner = (schema ?? "").trim().replace(/^\[/, "").replace(/\]$/, "");
  return inner
    .split(",")
    .map((c) => c.trim().replace(/^['"]|['"]$/g, ""))
    .filter(Boolean);
}

/** Blanks out `%` comments, keeping offsets, so matches report the right line. */
function stripComments(program: string): string {
  let inString = false;
  let inComment = false;
  let out = "";
  for (let i = 0; i < program.length; i++) {
    const ch = program[i] as string;
    if (ch === "\n") inComment = false;
    else if (!inComment && ch === '"' && program[i - 1] !== "\\") inString = !inString;
    else if (!inString && ch === "%") inComment = true;
    out += inComment ? " " : ch;
  }
  return out;
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

function bindLine(code: string, predicate: string): number {
  const match = [...code.matchAll(BIND)].find((m) => m[1] === predicate);
  return match ? lineOf(code, match.index) : 0;
}
