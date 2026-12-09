import { APIError, PrometheuxError } from "../core/errors.ts";
import type { JsonObject } from "../core/types.ts";

/**
 * Runs one function of the Prometheux compute module and resolves to what it
 * returned. Where an OSDK client exists (a Foundry TypeScript function, an
 * app, a test), `osdkCall` wraps it; elsewhere, `executeQueryCall` goes
 * through Foundry's API with a token.
 */
export type FunctionCall = (
  functionName: string,
  input: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<unknown>;

/** API names the compute module's functions are published under in Foundry. */
export interface FunctionNames {
  run: string;
  validate: string;
  analyze: string;
  stop: string;
}

/** The names for a suffix (`runPX`, `validatePX`, `analyzePX`, `stopEvaluationPX` by default). */
export function functionNames(suffix = "PX"): FunctionNames {
  return {
    run: `run${suffix}`,
    validate: `validate${suffix}`,
    analyze: `analyze${suffix}`,
    stop: `stopEvaluation${suffix}`,
  };
}

export interface FoundryVadalogOptions {
  /** Default: `functionNames()`. */
  names?: Partial<FunctionNames>;
}

export interface FoundryEvaluateOptions {
  /** Values for the program's `@param` declarations. */
  params?: JsonObject;
  /** Run in the engine's lite mode (single process, fast on small data). */
  lite?: boolean;
  /** Tags the run so `stop(runId)` ends it. Default: a random UUID. */
  runId?: string;
  parallelism?: number;
  /** Resolve with a truncated result instead of throwing. Default false. */
  allowTruncated?: boolean;
  /**
   * `false` runs the program without writing its outputs: no file, table or
   * Foundry action. Each output's rows come back under its `@schema` columns
   * (an action's parameter names), and `skippedOutputs` lists the binds not
   * written. Needs a compute module that supports it; the call throws
   * otherwise, before anything runs. Default true.
   */
  applyOutputs?: boolean;
  /** Aborting stops the run on the engine before the call rejects. */
  signal?: AbortSignal;
}

/** What an evaluation derived, per output predicate. */
export interface VadalogResult {
  rows: Record<string, unknown[][]>;
  columns: Record<string, string[]>;
  types: Record<string, string[]>;
  elapsedTime?: number;
  /** The compute module capped the output: `rows` holds only part of it. */
  truncated: boolean;
  runId: string;
  /** With `applyOutputs: false`, the output binds that were not written. */
  skippedOutputs?: FoundryBind[];
}

export interface FoundryValidateResult {
  valid: boolean;
  message: string;
  errorCode?: string;
}

export interface FoundryAnalyzeResult {
  /** What the program reads but never derives: a change to these should re-run it. */
  inputPredicates: string[];
  headPredicates: string[];
  outputPredicates: string[];
  inputBinds: FoundryBind[];
  outputBinds: FoundryBind[];
  /**
   * Whether the compute module reports the columns of `@schema`. When false (one
   * that predates it), no bind has `columns`, whether the program declares a
   * `@schema` or not.
   */
  schemaColumns: boolean;
}

export interface FoundryBind {
  predicate: string;
  datasourceType: string;
  path: string;
  table: string;
  /** The names the predicate's `@schema` gives its terms, in order; absent without one. */
  columns?: string[];
}

export interface FoundryVadalog {
  evaluate(program: string, options?: FoundryEvaluateOptions): Promise<VadalogResult>;
  /** An invalid program resolves to `{ valid: false }`; it does not throw. */
  validate(program: string, signal?: AbortSignal): Promise<FoundryValidateResult>;
  analyze(program: string, signal?: AbortSignal): Promise<FoundryAnalyzeResult>;
  /** Resolves to whether a run with that id was stopped. */
  stop(runId: string, signal?: AbortSignal): Promise<boolean>;
}

/** The compute module refused or failed a call; `code` is its `error_code` (`INVALID_PROGRAM`, `ENGINE_BUSY`...). */
export class VadalogError extends PrometheuxError {
  override name = "VadalogError";
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

/** Vadalog on the Prometheux compute module of a Foundry stack. */
export function createFoundryVadalog(
  call: FunctionCall,
  options: FoundryVadalogOptions = {},
): FoundryVadalog {
  const names = { ...functionNames(), ...options.names };

  async function stop(runId: string, signal?: AbortSignal): Promise<boolean> {
    const reply = record(parseJson(await call(names.stop, { id: runId }, signal)), names.stop);
    if (typeof reply.error === "string") throw failure(reply);
    return reply.stopped === true;
  }

  async function evaluate(
    program: string,
    opts: FoundryEvaluateOptions = {},
  ): Promise<VadalogResult> {
    const runId = opts.runId ?? globalThis.crypto.randomUUID();
    const input: Record<string, unknown> = {
      program,
      params: JSON.stringify(opts.params ?? {}),
      liteMode: opts.lite ? "on" : "off",
      measureElapsedTime: "true",
      id: runId,
    };
    if (opts.parallelism !== undefined) input.parallelism = String(opts.parallelism);
    const outputsOff = opts.applyOutputs === false;
    if (outputsOff) input.applyOutputs = "off";
    let raw: unknown;
    try {
      raw = await call(names.run, input, opts.signal);
    } catch (error) {
      if (opts.signal?.aborted) await stop(runId).catch(() => false);
      throw error;
    }
    const reply = record(parseJson(raw), names.run);
    if (typeof reply.error === "string") throw failure(reply);
    const data = record(reply.data, names.run);
    if (outputsOff && data.outputsApplied !== false) {
      throw new VadalogError(
        "The compute module did not confirm that outputs were off; treat this run's outputs as written.",
        "OUTPUTS_NOT_CONFIRMED",
      );
    }
    const result = toResult(data, runId);
    if (outputsOff) result.skippedOutputs = binds(data.skippedOutputBinds);
    if (result.truncated && !opts.allowTruncated) {
      throw new VadalogError(
        "The result was truncated by the compute module's output cap; narrow the program's output or pass allowTruncated.",
        "OUTPUT_TRUNCATED",
      );
    }
    return result;
  }

  async function validate(program: string, signal?: AbortSignal): Promise<FoundryValidateResult> {
    const reply = record(
      parseJson(await call(names.validate, { program }, signal)),
      names.validate,
    );
    const result: FoundryValidateResult = {
      valid: reply.valid === true,
      message: String(reply.message ?? ""),
    };
    if (typeof reply.error_code === "string") result.errorCode = reply.error_code;
    return result;
  }

  async function analyze(program: string, signal?: AbortSignal): Promise<FoundryAnalyzeResult> {
    const reply = record(parseJson(await call(names.analyze, { program }, signal)), names.analyze);
    if (reply.ok !== true) {
      throw new VadalogError(
        String(reply.message ?? "The program does not parse"),
        String(reply.error_code ?? "INVALID_PROGRAM"),
      );
    }
    return {
      inputPredicates: strings(reply.input_predicates),
      headPredicates: strings(reply.head_predicates),
      outputPredicates: strings(reply.output_predicates),
      inputBinds: binds(reply.input_binds),
      outputBinds: binds(reply.output_binds),
      schemaColumns: reply.schema_columns === true,
    };
  }

  return { evaluate, validate, analyze, stop };
}

export interface ExecuteQueryOptions {
  /** The Foundry stack, e.g. `https://acme.palantirfoundry.com`. */
  host: string;
  /** RID or API name of the ontology the functions are registered in. */
  ontology: string;
  token: string;
  fetch?: typeof fetch;
}

/**
 * A `FunctionCall` through Foundry's API:
 * `POST /api/v2/ontologies/{ontology}/queries/{apiName}/execute`.
 */
export function executeQueryCall(options: ExecuteQueryOptions): FunctionCall {
  const base = options.host.replace(/\/+$/, "");
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const root = `${base}/api/v2/ontologies/${encodeURIComponent(options.ontology)}/queries`;
  return async (functionName, input, signal) => {
    const init: RequestInit = {
      method: "POST",
      headers: { Authorization: `Bearer ${options.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ parameters: input }),
    };
    if (signal) init.signal = signal;
    const response = await fetchImpl(`${root}/${encodeURIComponent(functionName)}/execute`, init);
    const text = await response.text();
    const body = parseJson(text);
    if (!response.ok) {
      throw new APIError(
        response.status,
        body,
        response.headers,
        foundryMessage(response.status, body),
      );
    }
    return typeof body === "object" && body !== null && "value" in body ? body.value : body;
  };
}

/**
 * An OSDK client, as `createClient` from `@osdk/client` or a Foundry function's
 * runtime makes it. Typed loosely so any OSDK version fits; only
 * `client(query).executeFunction(parameters)` is used.
 */
export type OsdkQueryClient = (query: never) => unknown;

interface QueryExecutor {
  executeFunction(parameters: Record<string, unknown>): Promise<unknown>;
}

/**
 * A `FunctionCall` through an OSDK client: the client's authentication,
 * ontology, branch and scenario apply, and no token is handled here. The
 * compute module's functions are not in a generated SDK, so each is named
 * by API name; the client reads its parameters from the ontology.
 *
 * An aborted `signal` rejects before the call; once it is under way, the
 * client cannot cancel it, so stop a run with `FoundryVadalog.stop`.
 */
export function osdkCall(client: OsdkQueryClient): FunctionCall {
  const query = client as unknown as (definition: {
    type: "query";
    apiName: string;
  }) => QueryExecutor;
  return async (functionName, input, signal) => {
    signal?.throwIfAborted();
    return query({ type: "query", apiName: functionName }).executeFunction(input);
  };
}

/**
 * Rows of one predicate as objects keyed by column name. A `BOOLEAN` column's
 * values are `true` and `false`; `rows` keeps the engine's `#T` and `#F`.
 */
export function records(result: VadalogResult, predicate: string): Record<string, unknown>[] {
  const columns = result.columns[predicate] ?? [];
  const types = result.types[predicate] ?? [];
  return (result.rows[predicate] ?? []).map((row) =>
    Object.fromEntries(
      row.map((value, i) => [
        columns[i] ?? `_${i}`,
        types[i] === "BOOLEAN" ? booleanValue(value) : value,
      ]),
    ),
  );
}

function booleanValue(value: unknown): unknown {
  if (value === "#T") return true;
  if (value === "#F") return false;
  return value;
}

function toResult(data: Record<string, unknown>, runId: string): VadalogResult {
  const result: VadalogResult = {
    rows: tables(data.resultSet),
    columns: tables(data.columnNames),
    types: tables(data.types),
    truncated: data.truncated === true,
    runId,
  };
  if (typeof data.elapsedTime === "number") result.elapsedTime = data.elapsedTime;
  return result;
}

function failure(reply: Record<string, unknown>): VadalogError {
  return new VadalogError(String(reply.error), String(reply.error_code ?? "ERROR"));
}

function foundryMessage(status: number, body: unknown): string {
  if (status === 401) return "Foundry rejected the token (401): sign in again or use a fresh token";
  const detail = typeof body === "object" && body !== null ? body : {};
  const name = "errorName" in detail ? String(detail.errorName) : `HTTP ${status}`;
  const parameters = "parameters" in detail ? ` ${JSON.stringify(detail.parameters)}` : "";
  return `Foundry ${name} (${status})${parameters}`;
}

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function record(value: unknown, functionName: string): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  throw new VadalogError(`${functionName} returned an unreadable result`, "BAD_RESPONSE");
}

function tables<T>(value: unknown): Record<string, T[]> {
  if (typeof value !== "object" || value === null) return {};
  return Object.fromEntries(Object.entries(value).filter(([, v]) => Array.isArray(v))) as Record<
    string,
    T[]
  >;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

function binds(value: unknown): FoundryBind[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((b): b is Record<string, unknown> => typeof b === "object" && b !== null)
    .map((b) => ({
      predicate: String(b.predicate ?? ""),
      datasourceType: String(b.datasource_type ?? ""),
      path: String(b.path ?? ""),
      table: String(b.table ?? ""),
      ...(Array.isArray(b.columns) ? { columns: b.columns.map(String) } : {}),
    }));
}
