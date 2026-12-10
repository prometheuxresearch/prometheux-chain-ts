/**
 * The sync compares the ontology the programs were locked against with a new
 * build: what changed, what that means for each program, and the `@schema`
 * rewrites a declared rename makes safe.
 */
import { describe, expect, it } from "vitest";
import {
  applyRewrites,
  checkOsdkBinds,
  diffOntology,
  impactOn,
  lockOntology,
  type OntologyMetadata,
} from "../src/foundry/index.ts";
import { RID, tradeOntology, UPSERT } from "./fixtures/trade-ontology.ts";

type Change = (metadata: OntologyMetadata) => void;

function changed(...changes: Change[]): OntologyMetadata {
  const metadata = structuredClone(tradeOntology());
  for (const change of changes) change(metadata);
  return metadata;
}

const trade = (m: OntologyMetadata) => m.objectTypes.Trade?.objectType ?? fail("Trade");
const action = (m: OntologyMetadata, name: string) => m.actionTypes[name] ?? fail(name);
function fail(name: string): never {
  throw new Error(`fixture has no ${name}`);
}

const lock = lockOntology(tradeOntology(), [UPSERT]);

describe("lockOntology", () => {
  it("locks only what the programs bind, with sorted keys and type names", () => {
    expect(Object.keys(lock.objectTypes)).toEqual(["Trade"]);
    expect(Object.keys(lock.actionTypes)).toEqual(["create-trade", "edit-trade"]);
    expect(lock.objectTypes.Trade?.properties.qty).toBe("integer");
    expect(Object.keys(lock.objectTypes.Trade?.properties ?? {})).toEqual(
      Object.keys(trade(tradeOntology()).properties).sort(),
    );
    expect(lock.actionTypes["edit-trade"]?.parameters.Trade).toEqual({
      type: "object:Trade",
      required: true,
    });
    expect(JSON.parse(JSON.stringify(lock))).toEqual(lock);
  });

  it("refuses a program that binds something the ontology does not have", () => {
    const program = `@bind("o", "osdk", "${RID}", "Order").`;
    expect(() => lockOntology(tradeOntology(), [program])).toThrow("binds Order");
  });
});

describe("diffOntology and impactOn", () => {
  it("finds nothing when nothing changed", () => {
    const diff = diffOntology(lock, tradeOntology());
    expect(diff.changes).toEqual([]);
    expect(impactOn(UPSERT, diff)).toEqual({ rewrites: [], issues: [] });
  });

  it("lets added properties and optional parameters through", () => {
    const diff = diffOntology(
      lock,
      changed(
        (m) => {
          trade(m).properties.desk = { dataType: { type: "string" } };
        },
        (m) => {
          action(m, "create-trade").parameters.desk = {
            required: false,
            dataType: { type: "string" },
          };
        },
      ),
    );
    expect(diff.changes).toEqual([
      { kind: "added", target: "Trade", name: "desk", type: "string" },
      { kind: "added", target: "create-trade", name: "desk", type: "string", required: false },
    ]);
    expect(impactOn(UPSERT, diff)).toEqual({ rewrites: [], issues: [] });
  });

  it("flags a removed column only where a program uses it", () => {
    const diff = diffOntology(
      lock,
      changed(
        (m) => {
          delete trade(m).properties.venue;
        },
        (m) => {
          delete action(m, "create-trade").parameters.venue;
        },
      ),
    );
    const { issues } = impactOn(UPSERT, diff);
    expect(issues.map((i) => [i.code, i.predicate, i.name])).toEqual([
      ["COLUMN_REMOVED", "toCreate", "venue"],
    ]);
    expect(issues[0]?.message).toMatch(/^toCreate \(line \d+\): create-trade\.venue was removed/);
  });

  it("passes a widening and flags any other type change of a used column", () => {
    const diff = diffOntology(
      lock,
      changed(
        (m) => {
          trade(m).properties.tradeId = { dataType: { type: "long" } };
        },
        (m) => {
          action(m, "create-trade").parameters.qty = { required: true, dataType: { type: "long" } };
        },
      ),
    );
    expect(diff.changes).toContainEqual({
      kind: "typeChanged",
      target: "create-trade",
      name: "qty",
      from: "integer",
      to: "long",
      widening: true,
    });
    expect(impactOn(UPSERT, diff).issues.map((i) => [i.code, i.predicate, i.name])).toEqual([
      ["TYPE_CHANGED", "trade", "tradeId"],
    ]);
  });

  it("flags a new required parameter, or one made required, on an action a program writes", () => {
    const base = changed((m) => {
      action(m, "edit-trade").parameters.note = { required: false, dataType: { type: "string" } };
    });
    const diff = diffOntology(
      lockOntology(base, [UPSERT]),
      changed(
        (m) => {
          action(m, "edit-trade").parameters.note = {
            required: true,
            dataType: { type: "string" },
          };
        },
        (m) => {
          action(m, "create-trade").parameters.desk = {
            required: true,
            dataType: { type: "string" },
          };
        },
      ),
    );
    expect(impactOn(UPSERT, diff).issues.map((i) => [i.code, i.predicate, i.name])).toEqual([
      ["REQUIRED_PARAMETER_ADDED", "toCreate", "desk"],
      ["PARAMETER_NOW_REQUIRED", "toEdit", "note"],
    ]);
  });

  it("flags a removed target, and a bind without @schema whose target changed shape", () => {
    const removed = diffOntology(
      lock,
      changed((m) => {
        delete m.actionTypes["edit-trade"];
      }),
    );
    expect(impactOn(UPSERT, removed).issues.map((i) => [i.code, i.predicate])).toEqual([
      ["TARGET_REMOVED", "toEdit"],
    ]);
    const noSchema = `@bind("trade", "osdk", "${RID}", "Trade").\nall(X) <- trade(X).`;
    const grown = diffOntology(
      lockOntology(tradeOntology(), [noSchema]),
      changed((m) => {
        trade(m).properties.desk = { dataType: { type: "string" } };
      }),
    );
    expect(impactOn(noSchema, grown).issues.map((i) => i.code)).toEqual(["MISSING_SCHEMA"]);
  });
});

describe("renames", () => {
  const renamedSecurity = changed((m) => {
    for (const fields of [
      trade(m).properties,
      action(m, "create-trade").parameters,
      action(m, "edit-trade").parameters,
    ] as Record<string, unknown>[]) {
      fields.instrument = fields.security;
      delete fields.security;
    }
  });
  const renames = {
    "Trade.security": "instrument",
    "create-trade.security": "instrument",
    "edit-trade.security": "instrument",
  };

  it("infers a rename that is the target's only removal and addition of that type", () => {
    const diff = diffOntology(lock, renamedSecurity);
    expect(diff.changes).toContainEqual({
      kind: "renamed",
      target: "create-trade",
      name: "security",
      to: "instrument",
      inferred: true,
    });
    const impact = impactOn(UPSERT, diff);
    expect(impact.issues).toEqual([]);
    expect(impact.rewrites.map((r) => [r.predicate, r.from, r.to])).toEqual([
      ["toCreate", "security", "instrument"],
      ["toEdit", "security", "instrument"],
    ]);
  });

  it("infers nothing when two additions of the removed column's type could be its new name", () => {
    const ambiguous = changed(
      (m) => {
        const fields = action(m, "create-trade").parameters;
        fields.instrument = fields.security as (typeof fields)[string];
        delete fields.security;
      },
      (m) => {
        action(m, "create-trade").parameters.desk = {
          required: true,
          dataType: { type: "string" },
        };
      },
    );
    const { issues } = impactOn(UPSERT, diffOntology(lock, ambiguous));
    expect(issues.map((i) => [i.code, i.predicate, i.name])).toEqual([
      ["COLUMN_REMOVED", "toCreate", "security"],
      ["REQUIRED_PARAMETER_ADDED", "toCreate", "instrument"],
      ["REQUIRED_PARAMETER_ADDED", "toCreate", "desk"],
    ]);
    const declared = diffOntology(lock, ambiguous, { "create-trade.security": "instrument" });
    expect(impactOn(UPSERT, declared).issues.map((i) => [i.code, i.name])).toEqual([
      ["REQUIRED_PARAMETER_ADDED", "desk"],
    ]);
  });

  it("infers nothing across types: a removed string and an added double stay apart", () => {
    const retyped = changed((m) => {
      const fields = action(m, "create-trade").parameters;
      delete fields.security;
      fields.fee = { required: true, dataType: { type: "double" } };
    });
    expect(
      impactOn(UPSERT, diffOntology(lock, retyped)).issues.map((i) => [i.code, i.name]),
    ).toEqual([
      ["COLUMN_REMOVED", "security"],
      ["REQUIRED_PARAMETER_ADDED", "fee"],
    ]);
  });

  it("with a declared removal, keeps an unrelated addition of the same type apart", () => {
    const replaced = changed((m) => {
      const fields = action(m, "create-trade").parameters;
      fields.desk = fields.security as (typeof fields)[string];
      delete fields.security;
    });
    expect(impactOn(UPSERT, diffOntology(lock, replaced)).rewrites).toHaveLength(1);
    const declared = diffOntology(lock, replaced, { "create-trade.security": null });
    expect(declared.changes).not.toContainEqual(expect.objectContaining({ kind: "renamed" }));
    const impact = impactOn(UPSERT, declared);
    expect(impact.rewrites).toEqual([]);
    expect(impact.issues.map((i) => [i.code, i.predicate, i.name])).toEqual([
      ["COLUMN_REMOVED", "toCreate", "security"],
      ["REQUIRED_PARAMETER_ADDED", "toCreate", "desk"],
    ]);
  });

  it("with one, rewrites the @schema of every program that uses the column", () => {
    const diff = diffOntology(lock, renamedSecurity, renames);
    expect(diff.changes).toContainEqual({
      kind: "renamed",
      target: "Trade",
      name: "security",
      to: "instrument",
    });
    const impact = impactOn(UPSERT, diff);
    expect(impact.issues).toEqual([]);
    expect(impact.rewrites.map((r) => [r.predicate, r.from, r.to])).toEqual([
      ["toCreate", "security", "instrument"],
      ["toEdit", "security", "instrument"],
    ]);
    const program = applyRewrites(UPSERT, impact.rewrites);
    expect(checkOsdkBinds(UPSERT, renamedSecurity).map((i) => i.code)).toContain(
      "MISSING_PARAMETER",
    );
    expect(checkOsdkBinds(program, renamedSecurity)).toEqual([]);
    expect(program).toContain(`@schema("toEdit", "['Trade','instrument','side',`);
    expect(program.split("\n").length).toBe(UPSERT.split("\n").length);
    const relocked = lockOntology(renamedSecurity, [program]);
    expect(diffOntology(relocked, renamedSecurity).changes).toEqual([]);
  });

  it("keeps an unquoted, spaced @schema list as written", () => {
    const program = `@bind("t", "osdk", "${RID}", "Trade").\n@schema("t", "[tradeId, security]").`;
    const rewrites = impactOn(
      program,
      diffOntology(lockOntology(tradeOntology(), [program]), renamedSecurity, {
        "Trade.security": "instrument",
      }),
    ).rewrites;
    expect(applyRewrites(program, rewrites)).toContain(`@schema("t", "[tradeId, instrument]").`);
  });

  it("refuses a declaration that does not match the lock and the metadata", () => {
    expect(() => diffOntology(lock, renamedSecurity, { "Trade.secruity": "instrument" })).toThrow(
      "Rename Trade.secruity to instrument does not match",
    );
    expect(() => diffOntology(lock, tradeOntology(), { "Trade.security": "instrument" })).toThrow(
      "does not match",
    );
    expect(() => diffOntology(lock, tradeOntology(), { "Trade.security": null })).toThrow(
      "Removal of Trade.security does not match",
    );
    expect(() => diffOntology(lock, renamedSecurity, { "Order.id": "key" })).toThrow(
      "the lock does not hold: Order.id",
    );
    const other = changed((m) => {
      m.ontology.rid = "ri.other";
    });
    expect(() => diffOntology(lock, other)).toThrow("not ri.other");
  });
});
