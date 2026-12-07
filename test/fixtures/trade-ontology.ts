import type { OntologyMetadata } from "../../src/foundry/index.ts";

export const RID = "ri.ontology.main.ontology.00000000-0000-0000-0000-000000000000";

const string = { dataType: { type: "string" } };
const trade = { type: "object", objectApiName: "Trade", objectTypeApiName: "Trade" };

/**
 * A trades object type with its create, edit and delete actions, in the shape
 * of the Ontologies API v2 fullMetadata. Properties and parameters are listed
 * out of order on purpose: Foundry does not keep them in form order.
 */
export function tradeOntology(): OntologyMetadata {
  return {
    ontology: { rid: RID, apiName: "test-ontology" },
    objectTypes: {
      Trade: {
        objectType: {
          apiName: "Trade",
          primaryKey: "tradeId",
          properties: {
            venue: string,
            security: string,
            side: string,
            notional: { dataType: { type: "long" } },
            tradeId: string,
            price: { dataType: { type: "double" } },
            settled: { dataType: { type: "boolean" } },
            qty: { dataType: { type: "integer" } },
            bookedAt: { dataType: { type: "timestamp" } },
            tradeDate: { dataType: { type: "date" } },
          },
        },
      },
    },
    actionTypes: {
      "create-trade": {
        apiName: "create-trade",
        operations: [{ type: "createObject", objectTypeApiName: "Trade" }],
        parameters: {
          security: { required: true, ...string },
          side: { required: true, ...string },
          qty: { required: true, dataType: { type: "integer" } },
          notional: { required: true, dataType: { type: "long" } },
          price: { required: true, dataType: { type: "double" } },
          settled: { required: true, dataType: { type: "boolean" } },
          tradeDate: { required: true, dataType: { type: "date" } },
          bookedAt: { required: true, dataType: { type: "timestamp" } },
          venue: { required: true, ...string },
          tradeId: { required: true, ...string },
        },
      },
      "edit-trade": {
        apiName: "edit-trade",
        operations: [{ type: "modifyObject", objectTypeApiName: "Trade" }],
        parameters: {
          security: { required: true, ...string },
          price: { required: true, dataType: { type: "double" } },
          side: { required: true, ...string },
          venue: { required: true, ...string },
          notional: { required: true, dataType: { type: "long" } },
          settled: { required: true, dataType: { type: "boolean" } },
          Trade: { required: true, dataType: trade },
          tradeDate: { required: true, dataType: { type: "date" } },
          qty: { required: true, dataType: { type: "integer" } },
          bookedAt: { required: true, dataType: { type: "timestamp" } },
        },
      },
      "delete-trade": {
        apiName: "delete-trade",
        parameters: { Trade: { required: true, dataType: trade } },
      },
      "archive-order": {
        apiName: "archive-order",
        operations: [{ type: "modifyObject", objectTypeApiName: "Order" }],
        parameters: { orderId: { required: true, ...string } },
      },
    },
  };
}

const COLUMNS =
  "'security','side','qty','notional','price','settled','tradeDate','bookedAt','venue'";

/** Creates the trades that are missing and edits the ones already there. */
export const UPSERT = `
% --- the trades to load
wanted("T-001", "ACME", "buy", 500, 113925, 227.85, "false", "2026-11-30", "2026-11-30T14:35:12Z", "XNAS").

% --- keys already in the ontology
@bind("trade", "osdk", "${RID}", "Trade").
@schema("trade", "['tradeId']").
existing(TradeId) <- trade(TradeId).

toCreate(TradeId, Security, Side, Qty, Notional, Price, Settled, TradeDate, BookedAt, Venue) <- wanted(TradeId, Security, Side, Qty, Notional, Price, Settled, TradeDate, BookedAt, Venue), not existing(TradeId).
@output("toCreate").
@bind("toCreate", "osdk", "${RID}", "create-trade").
@schema("toCreate", "['tradeId',${COLUMNS}]").

toEdit(TradeId, Security, Side, Qty, Notional, Price, Settled, TradeDate, BookedAt, Venue) <- wanted(TradeId, Security, Side, Qty, Notional, Price, Settled, TradeDate, BookedAt, Venue), existing(TradeId).
@output("toEdit").
@bind("toEdit", "osdk", "${RID}", "edit-trade").
@schema("toEdit", "['Trade',${COLUMNS}]").
`;
