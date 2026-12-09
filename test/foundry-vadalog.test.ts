/**
 * The Foundry transport turns the compute module's string-typed functions into
 * typed results and errors, and stops a run its caller gave up on.
 */
import { describe, expect, it } from "vitest";
import {
  createFoundryVadalog,
  executeQueryCall,
  type FunctionCall,
  osdkCall,
  records,
  VadalogError,
} from "../src/foundry/index.ts";
import { APIError } from "../src/index.ts";

interface Call {
  name: string;
  input: Record<string, unknown>;
}

function fake(...replies: unknown[]): { call: FunctionCall; calls: Call[] } {
  const calls: Call[] = [];
  const call: FunctionCall = async (name, input) => {
    calls.push({ name, input });
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { call, calls };
}

const DATA = {
  resultSet: { toCreate: [["T-1", 500]] },
  columnNames: { toCreate: ["tradeId", "qty"] },
  types: { toCreate: ["string", "int"] },
  elapsedTime: 12,
};

describe("evaluate", () => {
  it("sends the engine's string inputs and returns rows by predicate", async () => {
    const { call, calls } = fake(JSON.stringify({ data: DATA, message: "ok" }));
    const result = await createFoundryVadalog(call).evaluate("p(1).", {
      params: { day: "2026-11-30" },
      lite: true,
      runId: "run-1",
      parallelism: 2,
    });
    expect(calls).toEqual([
      {
        name: "runPX",
        input: {
          program: "p(1).",
          params: '{"day":"2026-11-30"}',
          liteMode: "on",
          measureElapsedTime: "true",
          id: "run-1",
          parallelism: "2",
        },
      },
    ]);
    expect(result).toEqual({
      rows: DATA.resultSet,
      columns: DATA.columnNames,
      types: DATA.types,
      elapsedTime: 12,
      truncated: false,
      runId: "run-1",
    });
    expect(records(result, "toCreate")).toEqual([{ tradeId: "T-1", qty: 500 }]);
    expect(records(result, "missing")).toEqual([]);
  });

  it("reads a BOOLEAN column's #T and #F as true and false", async () => {
    const data = {
      resultSet: {
        flag: [
          ["T-1", "#T"],
          ["T-2", "#F"],
          ["T-3", null],
        ],
      },
      columnNames: { flag: ["tradeId", "overLimit"] },
      types: { flag: ["STRING", "BOOLEAN"] },
    };
    const { call } = fake(JSON.stringify({ data }));
    const result = await createFoundryVadalog(call).evaluate("p(1).");
    expect(result.rows.flag).toEqual(data.resultSet.flag);
    expect(records(result, "flag")).toEqual([
      { tradeId: "T-1", overLimit: true },
      { tradeId: "T-2", overLimit: false },
      { tradeId: "T-3", overLimit: null },
    ]);
  });

  it("tags each run with a fresh id and runs in full mode by default", async () => {
    const { call, calls } = fake({ data: {} }, { data: {} });
    const vadalog = createFoundryVadalog(call);
    const [a, b] = [await vadalog.evaluate("p(1)."), await vadalog.evaluate("p(1).")];
    expect(a.runId).not.toBe(b.runId);
    expect(calls[0]?.input).toMatchObject({ liteMode: "off", params: "{}" });
    expect(a).toMatchObject({ rows: {}, columns: {}, truncated: false });
  });

  it("throws the engine's error with its code", async () => {
    const { call } = fake(JSON.stringify({ error: "busy", error_code: "ENGINE_BUSY" }));
    const error = await createFoundryVadalog(call)
      .evaluate("p(1).")
      .catch((e) => e);
    expect(error).toBeInstanceOf(VadalogError);
    expect(error).toMatchObject({ message: "busy", code: "ENGINE_BUSY" });
  });

  it("refuses a truncated result unless allowed", async () => {
    const truncated = { data: { ...DATA, truncated: true } };
    const { call } = fake(truncated, truncated);
    const vadalog = createFoundryVadalog(call);
    await expect(vadalog.evaluate("p(1).")).rejects.toMatchObject({ code: "OUTPUT_TRUNCATED" });
    const result = await vadalog.evaluate("p(1).", { allowTruncated: true });
    expect(result.truncated).toBe(true);
  });

  it("stops the run when the caller aborts", async () => {
    const controller = new AbortController();
    const aborted = new Error("aborted");
    const { call, calls } = fake(aborted, { stopped: true });
    controller.abort();
    const error = await createFoundryVadalog(call)
      .evaluate("p(1).", { runId: "run-9", signal: controller.signal })
      .catch((e) => e);
    expect(error).toBe(aborted);
    expect(calls.map((c) => [c.name, c.input.id])).toEqual([
      ["runPX", "run-9"],
      ["stopEvaluationPX", "run-9"],
    ]);
  });

  it("rethrows a failed call without stopping when not aborted", async () => {
    const { call, calls } = fake(new Error("network"));
    await expect(createFoundryVadalog(call).evaluate("p(1).")).rejects.toThrow("network");
    expect(calls).toHaveLength(1);
  });

  it("rejects an answer it cannot read", async () => {
    const { call } = fake("not json");
    await expect(createFoundryVadalog(call).evaluate("p(1).")).rejects.toMatchObject({
      code: "BAD_RESPONSE",
    });
  });

  it("uses the function names it is given", async () => {
    const { call, calls } = fake({ data: {} });
    await createFoundryVadalog(call, { names: { run: "evaluateWithParams" } }).evaluate("p(1).");
    expect(calls[0]?.name).toBe("evaluateWithParams");
  });
});

describe("validate, analyze, stop", () => {
  it("validate resolves with the verdict and the code", async () => {
    const { call } = fake(
      { valid: true, message: "parsed" },
      { valid: false, message: "line 1: bad", error_code: "INVALID_PROGRAM" },
    );
    const vadalog = createFoundryVadalog(call);
    expect(await vadalog.validate("p(1).")).toEqual({ valid: true, message: "parsed" });
    expect(await vadalog.validate("p(")).toEqual({
      valid: false,
      message: "line 1: bad",
      errorCode: "INVALID_PROGRAM",
    });
  });

  it("analyze lists predicates and binds", async () => {
    const { call } = fake({
      ok: true,
      input_predicates: ["trade"],
      head_predicates: ["toCreate"],
      output_predicates: ["toCreate"],
      input_binds: [
        {
          predicate: "trade",
          datasource_type: "osdk",
          path: "ri.o",
          table: "Trade",
          columns: ["id"],
        },
        { predicate: "fill", datasource_type: "osdk", path: "ri.o", table: "Fill", columns: null },
      ],
      output_binds: [
        { predicate: "toCreate", datasource_type: "osdk", path: "ri.o", table: "create-trade" },
      ],
      schema_columns: true,
    });
    expect(await createFoundryVadalog(call).analyze("p.")).toEqual({
      inputPredicates: ["trade"],
      headPredicates: ["toCreate"],
      outputPredicates: ["toCreate"],
      inputBinds: [
        {
          predicate: "trade",
          datasourceType: "osdk",
          path: "ri.o",
          table: "Trade",
          columns: ["id"],
        },
        { predicate: "fill", datasourceType: "osdk", path: "ri.o", table: "Fill" },
      ],
      outputBinds: [
        { predicate: "toCreate", datasourceType: "osdk", path: "ri.o", table: "create-trade" },
      ],
      schemaColumns: true,
    });
  });

  it("analyze says when the compute module does not report @schema columns", async () => {
    const { call } = fake({ ok: true, input_binds: [], output_binds: [] });
    expect((await createFoundryVadalog(call).analyze("p.")).schemaColumns).toBe(false);
  });

  it("analyze throws when the program does not parse", async () => {
    const { call } = fake(
      { ok: false, message: "bad", error_code: "INVALID_PROGRAM" },
      { ok: false },
    );
    const vadalog = createFoundryVadalog(call);
    await expect(vadalog.analyze("p(")).rejects.toMatchObject({ code: "INVALID_PROGRAM" });
    await expect(vadalog.analyze("p(")).rejects.toMatchObject({
      message: "The program does not parse",
    });
  });

  it("stop tells whether a run was stopped", async () => {
    const { call, calls } = fake(
      JSON.stringify({ id: "r", stopped: true }),
      JSON.stringify({ id: "r", stopped: false }),
      JSON.stringify({ error: "Internal error", error_code: "INTERNAL_ERROR" }),
    );
    const vadalog = createFoundryVadalog(call);
    expect(await vadalog.stop("r")).toBe(true);
    expect(await vadalog.stop("r")).toBe(false);
    await expect(vadalog.stop("r")).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
    expect(calls[0]).toEqual({ name: "stopEvaluationPX", input: { id: "r" } });
  });
});

describe("osdkCall", () => {
  /** An OSDK client as far as osdkCall uses it: `client(query).executeFunction(parameters)`. */
  function osdkClient(reply: unknown) {
    const executed: { query: unknown; parameters: unknown }[] = [];
    const client = (query: unknown) => ({
      executeFunction: async (parameters: unknown) => {
        executed.push({ query, parameters });
        return reply;
      },
    });
    return { client, executed };
  }

  it("runs the compute module's function by API name through the client", async () => {
    const { client, executed } = osdkClient(JSON.stringify({ data: DATA, message: "ok" }));
    const result = await createFoundryVadalog(osdkCall(client)).evaluate("p(1).", { runId: "r1" });

    expect(records(result, "toCreate")).toEqual([{ tradeId: "T-1", qty: 500 }]);
    expect(executed).toEqual([
      {
        query: { type: "query", apiName: "runPX" },
        parameters: expect.objectContaining({ program: "p(1).", id: "r1" }),
      },
    ]);
  });

  it("does not call when the signal is already aborted", async () => {
    const { client, executed } = osdkClient("{}");
    const controller = new AbortController();
    controller.abort();

    await expect(osdkCall(client)("runPX", {}, controller.signal)).rejects.toThrow();
    expect(executed).toEqual([]);
  });
});

describe("executeQueryCall", () => {
  function server(status: number, body: string) {
    const requests: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      return new Response(body, { status });
    }) as unknown as typeof fetch;
    return { fetchImpl, requests };
  }

  it("posts the parameters and returns the value", async () => {
    const { fetchImpl, requests } = server(200, JSON.stringify({ value: '{"data":{}}' }));
    const call = executeQueryCall({
      host: "https://acme.example.com/",
      ontology: "ri.ontology.main.ontology.x",
      token: "secret",
      fetch: fetchImpl,
    });
    const controller = new AbortController();
    expect(await call("runPX", { program: "p(1)." }, controller.signal)).toBe('{"data":{}}');
    expect(requests[0]?.url).toBe(
      "https://acme.example.com/api/v2/ontologies/ri.ontology.main.ontology.x/queries/runPX/execute",
    );
    expect(requests[0]?.init).toMatchObject({
      method: "POST",
      headers: { Authorization: "Bearer secret", "Content-Type": "application/json" },
      body: '{"parameters":{"program":"p(1)."}}',
      signal: controller.signal,
    });
  });

  it("returns a body without value as is", async () => {
    const { fetchImpl } = server(200, JSON.stringify({ other: 1 }));
    const call = executeQueryCall({
      host: "https://h",
      ontology: "o",
      token: "t",
      fetch: fetchImpl,
    });
    expect(await call("f", {})).toEqual({ other: 1 });
  });

  it("throws APIError with Foundry's error name, and a clear 401", async () => {
    const denied = server(
      403,
      JSON.stringify({ errorName: "QueryNotFound", parameters: { queryApiName: "runPX" } }),
    );
    const call = executeQueryCall({
      host: "https://h",
      ontology: "o",
      token: "t",
      fetch: denied.fetchImpl,
    });
    const error = await call("runPX", {}).catch((e) => e);
    expect(error).toBeInstanceOf(APIError);
    expect(error).toMatchObject({
      status: 403,
      message: 'Foundry QueryNotFound (403) {"queryApiName":"runPX"}',
    });

    const expired = server(401, "");
    const call401 = executeQueryCall({
      host: "https://h",
      ontology: "o",
      token: "t",
      fetch: expired.fetchImpl,
    });
    await expect(call401("runPX", {})).rejects.toThrow("Foundry rejected the token (401)");

    const plain = server(500, "oops");
    const call500 = executeQueryCall({
      host: "https://h",
      ontology: "o",
      token: "t",
      fetch: plain.fetchImpl,
    });
    await expect(call500("runPX", {})).rejects.toThrow("Foundry HTTP 500 (500)");
  });
});
