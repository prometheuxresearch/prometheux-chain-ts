/**
 * A program that reads the ontology and writes through actions runs as a test:
 * mock objects stand in for its osdk reads, its outputs are not written, and
 * the rows each action would have received are asserted on.
 */
import { describe, expect, it } from "vitest";
import "../src/vitest.ts";
import {
  actionEdits,
  createFoundryVadalog,
  type FunctionCall,
  type ObjectTypeRef,
  osdkReads,
  readThrough,
  runVadalogTest,
  VadalogError,
  withMockObjects,
} from "../src/foundry/index.ts";
import { RID, tradeOntology, UPSERT } from "./fixtures/trade-ontology.ts";

const PROGRAM = [
  "% settle every trade booked before the cut-off",
  `@bind("trade", "osdk", "${RID}", "Trade").`,
  `@schema("trade", "['tradeId','qty','settled']").`,
  "toSettle(T, #T) <- trade(T, Q, #F), Q > 0.",
  '@output("toSettle").',
  `@bind("toSettle", "osdk", "${RID}", "edit-trade").`,
  `@schema("toSettle", "['Trade','settled']").`,
].join("\n");

interface Call {
  name: string;
  input: Record<string, unknown>;
}

function fake(...replies: unknown[]): { call: FunctionCall; calls: Call[] } {
  const calls: Call[] = [];
  const call: FunctionCall = async (name, input) => {
    calls.push({ name, input });
    return replies.shift();
  };
  return { call, calls };
}

const OFF_REPLY = {
  data: {
    resultSet: { toSettle: [["T-1", true]] },
    columnNames: { toSettle: ["Trade", "settled"] },
    types: { toSettle: ["STRING", "BOOLEAN"] },
    outputsApplied: false,
    skippedOutputBinds: [
      { predicate: "toSettle", datasource_type: "osdk", path: RID, table: "edit-trade" },
    ],
  },
};

describe("withMockObjects", () => {
  it("replaces each osdk read with facts in @schema order and leaves outputs alone", () => {
    const program = withMockObjects(PROGRAM, {
      Trade: [
        { tradeId: "T-1", qty: 500, settled: false, venue: "XNAS" },
        { tradeId: 'say "hi"', qty: 0, settled: true },
      ],
    });
    expect(program).not.toContain('"Trade").');
    expect(program).toContain(`@bind("toSettle", "osdk", "${RID}", "edit-trade").`);
    expect(program).toContain(`@schema("trade", "['tradeId','qty','settled']").`);
    expect(program).toContain('trade("T-1", 500, #F).');
    expect(program).toContain('trade("say ""hi""", 0, #T).');
    const original = PROGRAM.split("\n");
    expect(
      program
        .split("\n")
        .slice(0, original.length)
        .map((l) => l.trim() === ""),
    ).toEqual(original.map((l) => l.includes('"Trade")')));
  });

  it("files OSDK objects passed as a list under $objectType or $apiName", () => {
    const program = withMockObjects(PROGRAM, [
      { $objectType: "Trade", tradeId: "T-1", qty: 1, settled: false },
      { $apiName: "Trade", tradeId: "T-2", qty: 2, settled: false },
      { $objectType: "Venue", mic: "XNAS" },
    ]);
    expect(program).toContain('trade("T-1", 1, #F).');
    expect(program).toContain('trade("T-2", 2, #F).');
  });

  it("writes dates as ISO strings and reads an object type with no mocks as empty", () => {
    const withDate = `@bind("trade", "osdk", "${RID}", "Trade").\n@schema("trade", "['tradeId','bookedAt']").`;
    expect(
      withMockObjects(withDate, {
        Trade: [{ tradeId: "T-1", bookedAt: new Date(Date.UTC(2026, 10, 30)) }],
      }),
    ).toContain('trade("T-1", "2026-11-30T00:00:00.000Z").');
    const empty = withMockObjects(PROGRAM, {});
    expect(empty).not.toContain('"Trade").');
    expect(empty).not.toMatch(/^trade\(/m);
  });

  it("refuses a read without @schema, a missing property, and an untyped list entry", () => {
    expect(() => withMockObjects(`@bind("trade", "osdk", "${RID}", "Trade").`, {})).toThrow(
      '"trade" reads Trade without an @schema',
    );
    expect(() => withMockObjects(PROGRAM, { Trade: [{ tradeId: "T-1", qty: 5 }] })).toThrow(
      "Trade object 1, property settled: no value",
    );
    expect(() => withMockObjects(PROGRAM, [{ tradeId: "T-1" }])).toThrow("$objectType or $apiName");
  });
});

describe("evaluate with applyOutputs: false", () => {
  it("asks for outputs off and reports the binds not written", async () => {
    const { call, calls } = fake(JSON.stringify(OFF_REPLY));
    const result = await createFoundryVadalog(call).evaluate(PROGRAM, { applyOutputs: false });
    expect(calls[0]?.input.applyOutputs).toBe("off");
    expect(result.skippedOutputs).toEqual([
      { predicate: "toSettle", datasourceType: "osdk", path: RID, table: "edit-trade" },
    ]);
  });

  it("sends nothing new by default, for compute modules that predate the option", async () => {
    const { call, calls } = fake(JSON.stringify({ data: { resultSet: {} } }));
    const result = await createFoundryVadalog(call).evaluate(PROGRAM);
    expect("applyOutputs" in (calls[0]?.input ?? {})).toBe(false);
    expect(result.skippedOutputs).toBeUndefined();
  });

  it("throws when the compute module does not confirm outputs were off", async () => {
    const { call } = fake(JSON.stringify({ data: { resultSet: {} } }));
    const run = createFoundryVadalog(call).evaluate(PROGRAM, { applyOutputs: false });
    await expect(run).rejects.toBeInstanceOf(VadalogError);
    await expect(
      createFoundryVadalog(fake(JSON.stringify({ data: {} })).call).evaluate(PROGRAM, {
        applyOutputs: false,
      }),
    ).rejects.toMatchObject({ code: "OUTPUTS_NOT_CONFIRMED" });
  });
});

describe("runVadalogTest", () => {
  it("runs the mocked program with outputs off and returns rows by action or predicate", async () => {
    const { call, calls } = fake(JSON.stringify(OFF_REPLY));
    const run = await runVadalogTest(createFoundryVadalog(call), PROGRAM, {
      objects: { Trade: [{ tradeId: "T-1", qty: 500, settled: false }] },
    });
    const input = calls[0]?.input ?? {};
    expect(input).toMatchObject({ applyOutputs: "off", liteMode: "on" });
    expect(input.program).toContain('trade("T-1", 500, #F).');
    expect(run.rows("edit-trade")).toEqual([{ Trade: "T-1", settled: true }]);
    expect(run.rows("toSettle")).toEqual(run.rows("edit-trade"));
  });

  it("reads an output with no rows as empty and refuses a name that is no output", async () => {
    const reply = { data: { resultSet: {}, outputsApplied: false, skippedOutputBinds: [] } };
    const run = await runVadalogTest(
      createFoundryVadalog(fake(JSON.stringify(reply)).call),
      PROGRAM,
    );
    expect(run.rows("toSettle")).toEqual([]);
    expect(() => run.rows("delete-trade")).toThrow('"delete-trade" is not an output');
  });
});

describe("reading through an OSDK client", () => {
  function fakeClient(objects: Record<string, object[]>) {
    const reads: unknown[] = [];
    const client = (objectType: ObjectTypeRef) => ({
      async *asyncIter(options: { $select: string[] }) {
        reads.push({ objectType, ...options });
        yield* objects[objectType.apiName] ?? [];
      },
    });
    return { client, reads };
  }

  it("lists the reads a test stubs", () => {
    expect(osdkReads(PROGRAM)).toEqual([
      { predicate: "trade", objectType: "Trade", $select: ["tradeId", "qty", "settled"] },
    ]);
  });

  it("asks the client for each read and runs on what it returns", async () => {
    const { client, reads } = fakeClient({ Trade: [{ tradeId: "T-1", qty: 500, settled: false }] });
    const definition = { type: "object" as const, apiName: "Trade", primaryKeyApiName: "tradeId" };
    expect(await readThrough(client, PROGRAM, { objectTypes: [definition] })).toContain(
      'trade("T-1", 500, #F).',
    );
    expect(reads).toEqual([{ objectType: definition, $select: ["tradeId", "qty", "settled"] }]);
    const { call, calls } = fake(JSON.stringify(OFF_REPLY));
    await runVadalogTest(createFoundryVadalog(call), PROGRAM, { client });
    expect(calls[0]?.input.program).toContain('trade("T-1", 500, #F).');
    expect(reads.at(-1)).toEqual({
      objectType: { type: "object", apiName: "Trade" },
      $select: ["tradeId", "qty", "settled"],
    });
    await expect(
      runVadalogTest(createFoundryVadalog(call), PROGRAM, { client, objects: {} }),
    ).rejects.toThrow("objects or a client");
  });
});

describe("actionEdits", () => {
  const ACTIONS: Record<string, string> = {
    toCreate: "create-trade",
    toEdit: "edit-trade",
    toDelete: "delete-trade",
  };
  const upsertReply = (rows: Record<string, unknown[][]>, columns: Record<string, string[]>) =>
    JSON.stringify({
      data: {
        resultSet: rows,
        columnNames: columns,
        outputsApplied: false,
        skippedOutputBinds: Object.keys(rows).map((predicate) => ({
          predicate,
          datasource_type: "osdk",
          path: RID,
          table: ACTIONS[predicate],
        })),
      },
    });
  const run = (reply: string) => runVadalogTest(createFoundryVadalog(fake(reply).call), UPSERT);

  it("turns create, modify and delete rows into the edits a Function would return", async () => {
    const tested = await run(
      upsertReply(
        { toCreate: [["T-2", 5]], toEdit: [["T-1", 7]], toDelete: [["T-3"]] },
        { toCreate: ["tradeId", "qty"], toEdit: ["Trade", "qty"], toDelete: ["Trade"] },
      ),
    );
    const metadata = tradeOntology();
    metadata.actionTypes["delete-trade"] = {
      ...(metadata.actionTypes["delete-trade"] ?? { apiName: "delete-trade", parameters: {} }),
      operations: [{ type: "deleteObject", objectTypeApiName: "Trade" }],
    };
    expect(actionEdits(tested, metadata)).toEqual([
      {
        type: "createObject",
        obj: { type: "object", apiName: "Trade" },
        properties: { tradeId: "T-2", qty: 5 },
      },
      {
        type: "updateObject",
        obj: { $apiName: "Trade", $primaryKey: "T-1" },
        properties: { qty: 7 },
      },
      { type: "deleteObject", obj: { $apiName: "Trade", $primaryKey: "T-3" } },
    ]);
  });

  it("carries values in their OSDK types, both ways", async () => {
    const longs = `@bind("trade", "osdk", "${RID}", "Trade").\n@schema("trade", "['tradeId','notional']").`;
    const objects = { Trade: [{ tradeId: "T-1", notional: "90071992547409930" }] };
    expect(withMockObjects(longs, objects, tradeOntology())).toContain(
      'trade("T-1", 90071992547409930).',
    );
    expect(withMockObjects(longs, objects)).toContain('trade("T-1", "90071992547409930").');
    const tested = await run(
      upsertReply(
        { toEdit: [["T-1", 113925, "false", "7"]] },
        { toEdit: ["Trade", "notional", "settled", "qty"] },
      ),
    );
    expect(actionEdits(tested, tradeOntology())).toEqual([
      {
        type: "updateObject",
        obj: { $apiName: "Trade", $primaryKey: "T-1" },
        properties: { notional: "113925", settled: false, qty: 7 },
      },
    ]);
    const wrong = await run(upsertReply({ toEdit: [["T-1", 1.5]] }, { toEdit: ["Trade", "qty"] }));
    expect(() => actionEdits(wrong, tradeOntology())).toThrow(
      "edit-trade, parameter qty: 1.5 does not fit integer",
    );
  });

  it("refuses what it cannot derive", async () => {
    const unknownColumn = await run(
      upsertReply({ toCreate: [["T-2", 1]] }, { toCreate: ["tradeId", "desk"] }),
    );
    expect(() => actionEdits(unknownColumn, tradeOntology())).toThrow(
      "desk name no property of Trade",
    );
    const noOperation = await run(upsertReply({ toDelete: [["T-3"]] }, { toDelete: ["Trade"] }));
    expect(() => actionEdits(noOperation, tradeOntology())).toThrow(
      "does not create, modify or delete a single object type",
    );
  });
});

describe("row matchers", () => {
  const rows = [
    { Trade: "T-1", settled: true },
    { Trade: "T-2", settled: true },
  ];

  it("toHaveRows compares rows as a multiset, key order and row order aside", () => {
    expect(rows).toHaveRows([
      { settled: true, Trade: "T-2" },
      { Trade: "T-1", settled: true },
    ]);
    expect(rows).not.toHaveRows([{ Trade: "T-1", settled: true }]);
    expect(rows).not.toHaveRows([...rows, { Trade: "T-1", settled: true }]);
    expect(() => expect(rows).toHaveRows([{ Trade: "T-3", settled: true }])).toThrow(
      /missing:\n.*T-3[\s\S]*unexpected:\n.*T-1/,
    );
  });

  it("toHaveNoRows", () => {
    expect([]).toHaveNoRows();
    expect(rows).not.toHaveNoRows();
    expect(() => expect(rows).toHaveNoRows()).toThrow("expected no rows, got:");
  });
});
