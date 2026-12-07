/**
 * An ontology defined in TypeScript with @osdk/maker is checked before it is deployed:
 * metadataFromMaker reads the ontology.json Maker writes into the metadata osdk binds are
 * checked against. The fixture is real Maker 0.94 output for a Trade object type and the
 * create, modify and delete actions Maker's helpers define, trimmed to the fields read here.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkOsdkBinds, metadataFromMaker, osdkBindsFor } from "../src/foundry/index.ts";
import { RID } from "./fixtures/trade-ontology.ts";

const makerJson = JSON.parse(
  readFileSync(new URL("./fixtures/maker-trade-ontology.json", import.meta.url), "utf8"),
);

describe("metadataFromMaker", () => {
  const metadata = metadataFromMaker(makerJson, { ontologyRid: RID });

  it("reads the object type: primary key and property types", () => {
    expect(metadata.ontology).toEqual({ rid: RID });
    expect(metadata.objectTypes.Trade?.objectType).toEqual({
      apiName: "Trade",
      primaryKey: "tradeId",
      properties: {
        tradeId: { dataType: { type: "string" } },
        security: { dataType: { type: "string" } },
        qty: { dataType: { type: "integer" } },
        settled: { dataType: { type: "boolean" } },
        bookedAt: { dataType: { type: "timestamp" } },
      },
    });
  });

  it("reads Maker's action names, parameters with required flags, and operations", () => {
    expect(Object.keys(metadata.actionTypes).sort()).toEqual([
      "create-object-trade",
      "delete-object-trade",
      "modify-object-trade",
    ]);
    const modify = metadata.actionTypes["modify-object-trade"];
    expect(modify?.parameters.objectToModifyParameter).toEqual({
      required: true,
      dataType: { type: "object", objectTypeApiName: "Trade" },
    });
    expect(modify?.operations).toEqual([{ type: "modifyObject", objectTypeApiName: "Trade" }]);
    expect(metadata.actionTypes["create-object-trade"]?.operations).toEqual([
      { type: "createObject", objectTypeApiName: "Trade" },
    ]);
    expect(metadata.actionTypes["delete-object-trade"]).toEqual({
      apiName: "delete-object-trade",
      parameters: {
        objectToDeleteParameter: {
          required: true,
          dataType: { type: "object", objectTypeApiName: "Trade" },
        },
      },
      operations: [{ type: "deleteObject", objectTypeApiName: "Trade" }],
    });
  });

  it("keeps Maker's defaults: a create action's parameters are optional unless configured", () => {
    const create = metadata.actionTypes["create-object-trade"]?.parameters ?? {};
    expect(Object.keys(create)).toHaveLength(5);
    expect(Object.values(create).every((p) => !p.required)).toBe(true);
  });

  it("feeds the bind check and the scaffold", () => {
    const program = [
      `@bind("trade", "osdk", "${RID}", "Trade").`,
      `@schema("trade", "['tradeId','security']").`,
      `@output("toEdit").`,
      `@bind("toEdit", "osdk", "${RID}", "modify-object-trade").`,
      `@schema("toEdit", "['tradeId','settled']").`,
    ].join("\n");
    expect(checkOsdkBinds(program, metadata).map((i) => `${i.code} ${i.name}`)).toEqual([
      "UNKNOWN_PARAMETER tradeId",
      "MISSING_PARAMETER objectToModifyParameter",
    ]);
    const scaffold = osdkBindsFor(metadata, "Trade");
    expect(scaffold.read.columns).toEqual(["tradeId", "security", "qty", "settled", "bookedAt"]);
    expect(scaffold.actions.map((a) => [a.action, a.columns[0]])).toEqual([
      ["create-object-trade", "tradeId"],
      ["modify-object-trade", "objectToModifyParameter"],
      ["delete-object-trade", "objectToDeleteParameter"],
    ]);
  });

  it("refuses a file that is not Maker output", () => {
    expect(() => metadataFromMaker({ objectTypes: {} }, { ontologyRid: RID })).toThrow(
      "Not a Maker ontology.json: ontology.objectTypes is not an object",
    );
  });
});
