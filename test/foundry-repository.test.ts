/**
 * What a repository's build does with its ontology: read the metadata
 * `foundry generate-osdk` writes, regenerate one module per object type, and
 * bring the committed programs in step with the lock.
 */
import { describe, expect, it } from "vitest";
import {
  lockOntology,
  metadataFromOsdkOutput,
  type OntologyMetadata,
  syncPrograms,
  vadalogModules,
} from "../src/foundry/index.ts";
import { RID, tradeOntology, UPSERT } from "./fixtures/trade-ontology.ts";

/** The trade ontology in the shape generate-osdk writes: actions wrapped, a placeholder RID. */
function generated(metadata: OntologyMetadata = tradeOntology()) {
  return {
    ontology: { apiName: "ontology", rid: "ri.ontology.main.ontology.0" },
    objectTypes: metadata.objectTypes,
    actionTypes: Object.fromEntries(
      Object.entries(metadata.actionTypes).map(([name, actionType]) => [
        name,
        { actionType: { ...actionType, rid: "ri.temp", status: "ACTIVE" } },
      ]),
    ),
    queryTypes: {},
  };
}

describe("metadataFromOsdkOutput", () => {
  it("unwraps action types and takes the RID the programs bind", () => {
    const metadata = metadataFromOsdkOutput(generated(), { ontologyRid: RID });
    const expected = tradeOntology();
    expect(metadata.ontology).toEqual({ rid: RID });
    expect(metadata.objectTypes).toEqual(expected.objectTypes);
    expect(metadata.actionTypes["edit-trade"]?.parameters.Trade).toEqual({
      required: true,
      dataType: { type: "object", objectTypeApiName: "Trade" },
    });
    expect(metadata.actionTypes["create-trade"]?.parameters).toEqual(
      expected.actionTypes["create-trade"]?.parameters,
    );
    expect(metadata.actionTypes["delete-trade"]?.operations).toEqual([]);
  });

  it("keeps the build's RID when none is given, and refuses another shape", () => {
    expect(metadataFromOsdkOutput(generated()).ontology.rid).toBe("ri.ontology.main.ontology.0");
    expect(() => metadataFromOsdkOutput(tradeOntology())).toThrow("actionType.apiName");
  });
});

describe("vadalogModules", () => {
  it("writes only the read bind, with every property as a column", () => {
    const [trade] = vadalogModules(tradeOntology());
    expect(trade?.file).toBe("Trade.vada");
    expect(trade?.text).toContain(`@bind("trade", "osdk", "${RID}", "Trade").`);
    expect(trade?.text).toContain(`@schema("trade", "['tradeId',`);
    expect(trade?.text).not.toContain("@output");
    expect(trade?.text).not.toContain("edit-trade");
  });

  it("names files after the last API name segment, unless two collide", () => {
    const metadata = tradeOntology();
    const type = (apiName: string) => ({
      objectType: {
        apiName,
        primaryKey: "id",
        properties: { id: { dataType: { type: "string" } } },
      },
    });
    metadata.objectTypes = {
      "com.acme.lot": type("com.acme.lot"),
      "com.acme.a.order": type("com.acme.a.order"),
      "com.acme.b.order": type("com.acme.b.order"),
    };
    metadata.actionTypes = {};
    expect(vadalogModules(metadata).map((module) => module.file)).toEqual([
      "com.acme.a.order.vada",
      "com.acme.b.order.vada",
      "lot.vada",
    ]);
  });
});

describe("syncPrograms", () => {
  it("checks programs and locks them when there is no lock yet", () => {
    const result = syncPrograms({ metadata: tradeOntology(), programs: { "upsert.vada": UPSERT } });
    expect(result.diff).toBeUndefined();
    expect(result.programs["upsert.vada"]).toEqual({ text: UPSERT, rewrites: [], issues: [] });
    expect(result.lock).toEqual(lockOntology(tradeOntology(), [UPSERT]));
  });

  it("rewrites a declared rename and locks the renamed program", () => {
    const lock = lockOntology(tradeOntology(), [UPSERT]);
    const metadata = renamed(tradeOntology(), "security", "instrument");
    const result = syncPrograms({
      metadata,
      lock,
      programs: { "upsert.vada": UPSERT },
      renames: {
        "create-trade.security": "instrument",
        "edit-trade.security": "instrument",
      },
    });
    const program = result.programs["upsert.vada"];
    expect(program?.rewrites.map((r) => `${r.predicate}:${r.from}->${r.to}`)).toEqual([
      "toCreate:security->instrument",
      "toEdit:security->instrument",
    ]);
    expect(program?.issues).toEqual([]);
    expect(program?.text).toContain("['tradeId','instrument',");
    expect(result.lock?.actionTypes["create-trade"]?.parameters.instrument).toBeDefined();
  });

  it("matches renames to API names that contain dots", () => {
    const ns = "com.acme.trading.";
    const qualify = (name: string) => (name === "create-trade" ? ns + name : name);
    const namespaced = (metadata: OntologyMetadata): OntologyMetadata => ({
      ...metadata,
      actionTypes: Object.fromEntries(
        Object.entries(metadata.actionTypes).map(([name, action]) => [
          qualify(name),
          { ...action, apiName: qualify(name) },
        ]),
      ),
    });
    const program = UPSERT.replaceAll('"create-trade"', `"${ns}create-trade"`);
    const lock = lockOntology(namespaced(tradeOntology()), [program]);
    const result = syncPrograms({
      metadata: namespaced(renamed(tradeOntology(), "security", "instrument")),
      lock,
      programs: { "upsert.vada": program },
      renames: {
        [`${ns}create-trade.security`]: "instrument",
        "edit-trade.security": "instrument",
      },
    });
    expect(result.programs["upsert.vada"]?.issues).toEqual([]);
    expect(result.programs["upsert.vada"]?.rewrites).toHaveLength(2);
  });

  it("reports a change that needs a decision once and withholds the lock", () => {
    const lock = lockOntology(tradeOntology(), [UPSERT]);
    const metadata = structuredClone(tradeOntology());
    delete metadata.actionTypes["create-trade"]?.parameters.venue;
    const result = syncPrograms({ metadata, lock, programs: { "upsert.vada": UPSERT } });
    const codes = result.programs["upsert.vada"]?.issues.map((i) => `${i.code}:${i.predicate}`);
    expect(codes).toEqual(["COLUMN_REMOVED:toCreate"]);
    expect(result.lock).toBeUndefined();
  });

  it("applies an inferred rename like a declared one, and locks the result", () => {
    const lock = lockOntology(tradeOntology(), [UPSERT]);
    const metadata = renamed(tradeOntology(), "security", "instrument");
    const result = syncPrograms({ metadata, lock, programs: { "upsert.vada": UPSERT } });
    const program = result.programs["upsert.vada"];
    expect(program?.issues).toEqual([]);
    expect(program?.rewrites.map((r) => r.predicate)).toEqual(["toCreate", "toEdit"]);
    expect(program?.text).not.toContain("'security'");
    expect(result.lock?.actionTypes["create-trade"]?.parameters.instrument).toBeDefined();
  });

  it("checks binds a program added since the lock", () => {
    const lock = lockOntology(tradeOntology(), [UPSERT]);
    const added = `@bind("t", "osdk", "${RID}", "Trade").\n@schema("t", "['tradeId','desk']").\n`;
    const result = syncPrograms({
      metadata: tradeOntology(),
      lock,
      programs: { "upsert.vada": UPSERT, "desks.vada": added },
    });
    expect(result.programs["desks.vada"]?.issues.map((i) => i.code)).toEqual(["UNKNOWN_PROPERTY"]);
    expect(result.lock).toBeUndefined();
  });
});

/** Renames a parameter of the create and edit actions, as an API name change in Maker would. */
function renamed(metadata: OntologyMetadata, from: string, to: string): OntologyMetadata {
  for (const name of ["create-trade", "edit-trade"]) {
    const action = metadata.actionTypes[name];
    if (!action) throw new Error(`fixture has no ${name}`);
    const { [from]: parameter, ...rest } = action.parameters;
    if (!parameter) throw new Error(`${name} has no ${from}`);
    action.parameters = { ...rest, [to]: parameter };
  }
  return metadata;
}
