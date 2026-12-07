/**
 * osdk binds are checked against the ontology by name, so a program is flagged
 * when the object type or action it binds changes under it, and nowhere else.
 */
import { describe, expect, it } from "vitest";
import {
  checkOsdkBinds,
  type OntologyMetadata,
  osdkBindFor,
  osdkBindsFor,
  readOsdkBinds,
} from "../src/foundry/index.ts";
import { RID, tradeOntology, UPSERT } from "./fixtures/trade-ontology.ts";

function codes(program: string, ontology: OntologyMetadata = tradeOntology()): string[] {
  return checkOsdkBinds(program, ontology).map((i) => `${i.code} ${i.predicate} ${i.name ?? ""}`);
}

function bind(predicate: string, target: string, schema?: string, output = false): string {
  return [
    output ? `@output("${predicate}").` : "",
    `@bind("${predicate}", "osdk", "${RID}", "${target}").`,
    schema === undefined ? "" : `@schema("${predicate}", "${schema}").`,
  ].join("\n");
}

describe("readOsdkBinds", () => {
  it("reads each osdk bind with its schema columns, output flag and line", () => {
    expect(readOsdkBinds(UPSERT)).toEqual([
      {
        predicate: "trade",
        ontologyRid: RID,
        target: "Trade",
        columns: ["tradeId"],
        output: false,
        line: 6,
      },
      {
        predicate: "toCreate",
        ontologyRid: RID,
        target: "create-trade",
        columns: [
          "tradeId",
          "security",
          "side",
          "qty",
          "notional",
          "price",
          "settled",
          "tradeDate",
          "bookedAt",
          "venue",
        ],
        output: true,
        line: 12,
      },
      {
        predicate: "toEdit",
        ontologyRid: RID,
        target: "edit-trade",
        columns: [
          "Trade",
          "security",
          "side",
          "qty",
          "notional",
          "price",
          "settled",
          "tradeDate",
          "bookedAt",
          "venue",
        ],
        output: true,
        line: 17,
      },
    ]);
  });

  it("skips commented-out binds and binds of other types, and keeps % inside strings", () => {
    const program = [
      `% @bind("old", "osdk", "${RID}", "Trade"). @schema("old", "[tradeId]").`,
      `@bind("csv", "csv", "disk/data", "trades.csv").`,
      `note("50% done"). @bind("t", "osdk", "${RID}", "Trade"). @schema("t", "[tradeId, venue]").`,
    ].join("\n");
    expect(readOsdkBinds(program)).toEqual([
      {
        predicate: "t",
        ontologyRid: RID,
        target: "Trade",
        columns: ["tradeId", "venue"],
        output: false,
        line: 3,
      },
    ]);
  });
});

describe("checkOsdkBinds", () => {
  it("passes a program that fits the ontology", () => {
    expect(checkOsdkBinds(UPSERT, tradeOntology())).toEqual([]);
  });

  it("flags an edit that names the primary key instead of the object parameter", () => {
    const program = UPSERT.replace("\"['Trade',", "\"['tradeId',");
    expect(codes(program)).toEqual([
      "UNKNOWN_PARAMETER toEdit tradeId",
      "MISSING_PARAMETER toEdit Trade",
    ]);
  });

  it("flags every bind a renamed property breaks, and only those", () => {
    const renamed = tradeOntology();
    const props = renamed.objectTypes.Trade?.objectType.properties ?? {};
    props.instrument = { dataType: { type: "string" } };
    delete props.security;
    for (const name of ["create-trade", "edit-trade"]) {
      const params = renamed.actionTypes[name]?.parameters ?? {};
      params.instrument = { required: true, dataType: { type: "string" } };
      delete params.security;
    }
    expect(codes(UPSERT, renamed)).toEqual([
      "UNKNOWN_PARAMETER toCreate security",
      "MISSING_PARAMETER toCreate instrument",
      "UNKNOWN_PARAMETER toEdit security",
      "MISSING_PARAMETER toEdit instrument",
    ]);
  });

  it("does not flag a new optional parameter or property", () => {
    const grown = tradeOntology();
    const create = grown.actionTypes["create-trade"];
    if (create) create.parameters.comment = { required: false, dataType: { type: "string" } };
    const type = grown.objectTypes.Trade?.objectType;
    if (type) type.properties.comment = { dataType: { type: "string" } };
    expect(checkOsdkBinds(UPSERT, grown)).toEqual([]);
  });

  it("suggests the API name when a column uses the property id", () => {
    const [issue] = checkOsdkBinds(bind("t", "Trade", "['trade_id']"), tradeOntology());
    expect(issue).toMatchObject({ code: "UNKNOWN_PROPERTY", name: "trade_id", line: 2 });
    expect(issue?.message).toBe(
      "t (line 2): Trade has no property trade_id (did you mean tradeId?)",
    );
  });

  it("flags binds it cannot check", () => {
    const program = [
      bind("noSchema", "Trade"),
      bind("nothing", "Order", "[orderId]"),
      `@bind("other", "osdk", "ri.ontology.main.ontology.other", "Trade").`,
    ].join("\n");
    expect(codes(program)).toEqual([
      "MISSING_SCHEMA noSchema ",
      "UNKNOWN_TARGET nothing ",
      "UNKNOWN_ONTOLOGY other ",
    ]);
  });

  it("checks binds to several ontologies at once", () => {
    const other = { ...tradeOntology(), ontology: { rid: "ri.ontology.main.ontology.other" } };
    const program = `@bind("other", "osdk", "ri.ontology.main.ontology.other", "Trade"). @schema("other", "[tradeId]").`;
    expect(checkOsdkBinds(program, [tradeOntology(), other])).toEqual([]);
  });

  it("flags an action that is not an output and a column listed twice", () => {
    expect(codes(bind("del", "delete-trade", "['Trade','Trade']"))).toEqual([
      "DUPLICATE_COLUMN del Trade",
      "ACTION_NOT_OUTPUT del ",
    ]);
  });
});

describe("osdkBindFor", () => {
  it("reads an object type like osdkBindsFor", () => {
    const bind = osdkBindFor(tradeOntology(), "Trade");
    expect(bind.kind).toBe("objectType");
    expect(bind.text).toBe(osdkBindsFor(tradeOntology(), "Trade").read.text);
  });

  it("writes any action by name: object parameters, then required, then optional", () => {
    const metadata = tradeOntology();
    const archive = metadata.actionTypes["archive-order"];
    if (!archive) throw new Error("fixture has no archive-order");
    archive.parameters.reason = { required: false, dataType: { type: "string" } };
    archive.parameters.Order = {
      required: true,
      dataType: { type: "object", objectTypeApiName: "Order" },
    };
    const bind = osdkBindFor(metadata, "archive-order");
    expect(bind.kind).toBe("action");
    expect(bind.columns).toEqual(["Order", "orderId", "reason"]);
    expect(bind.text).toBe(
      `@output("archiveOrder").\n` +
        `@bind("archiveOrder", "osdk", "${RID}", "archive-order").\n` +
        `@schema("archiveOrder", "['Order','orderId','reason']").`,
    );
  });

  it("refuses a name the ontology does not have", () => {
    expect(() => osdkBindFor(tradeOntology(), "Order-typo")).toThrow(
      "no object type or action Order-typo",
    );
  });
});

describe("osdkBindsFor", () => {
  it("reads every property, primary key first", () => {
    const { read } = osdkBindsFor(tradeOntology(), "Trade");
    expect(read.predicate).toBe("trade");
    expect(read.columns[0]).toBe("tradeId");
    expect(read.columns).toHaveLength(10);
    expect(read.text).toBe(
      `@bind("trade", "osdk", "${RID}", "Trade").\n` +
        `@schema("trade", "['tradeId','venue','security','side','notional','price','settled','qty','bookedAt','tradeDate']").`,
    );
  });

  it("writes the actions that change the object, object parameter then primary key first", () => {
    const { actions } = osdkBindsFor(tradeOntology(), "Trade");
    expect(actions.map((a) => [a.action, a.predicate, a.columns.slice(0, 2)])).toEqual([
      ["create-trade", "createTrade", ["tradeId", "security"]],
      ["edit-trade", "editTrade", ["Trade", "security"]],
      ["delete-trade", "deleteTrade", ["Trade"]],
    ]);
    expect(actions[2]?.text).toBe(
      `@output("deleteTrade").\n` +
        `@bind("deleteTrade", "osdk", "${RID}", "delete-trade").\n` +
        `@schema("deleteTrade", "['Trade']").`,
    );
  });

  it("writes binds that pass the check", () => {
    const { read, actions } = osdkBindsFor(tradeOntology(), "Trade");
    const program = [read, ...actions].map((b) => b.text).join("\n");
    expect(checkOsdkBinds(program, tradeOntology())).toEqual([]);
  });

  it("names predicates after namespaced action API names", () => {
    const ontology = tradeOntology();
    ontology.actionTypes["com.example.trades.close-trade"] = {
      apiName: "com.example.trades.close-trade",
      parameters: {
        Trade: { required: true, dataType: { type: "object", objectTypeApiName: "Trade" } },
      },
    };
    const { actions } = osdkBindsFor(ontology, "Trade");
    expect(actions.at(-1)?.predicate).toBe("closeTrade");
  });

  it("refuses an object type the ontology does not have", () => {
    expect(() => osdkBindsFor(tradeOntology(), "Order")).toThrow(
      "The ontology has no object type Order",
    );
  });
});
