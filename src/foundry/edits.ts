import type { ActionTypeMetadata, ObjectTypeMetadata, OntologyMetadata } from "./metadata.ts";
import type { ObjectTypeRef, VadalogTestRun } from "./testing.ts";
import { osdkValue } from "./values.ts";

export interface ObjectLocator {
  $apiName: string;
  $primaryKey: unknown;
}

/**
 * An object edit in the shape an OSDK Function returns: what the platform
 * stores after a Function-backed Action, and what a local ontology store
 * applies in an integration test.
 */
export type ObjectEdit =
  | { type: "createObject"; obj: ObjectTypeRef; properties: Record<string, unknown> }
  | { type: "updateObject"; obj: ObjectLocator; properties: Record<string, unknown> }
  | { type: "deleteObject"; obj: ObjectLocator };

/**
 * The edits the actions of a test run would have made, one per row, output
 * by output. An action has to create, modify or delete one object type, its
 * parameters named after that type's properties; the parameter that takes the
 * object names the one to modify or delete. Values are converted to the
 * property's OSDK type (a `long` becomes a string of digits, `"true"` a
 * boolean); a value that does not fit throws, as does any other action: one
 * with other logic needs a hosted test.
 */
export function actionEdits(run: VadalogTestRun, metadata: OntologyMetadata): ObjectEdit[] {
  const writes = (run.result.skippedOutputs ?? []).filter(
    (bind) => bind.datasourceType.toLowerCase() === "osdk" && bind.path === metadata.ontology.rid,
  );
  return writes.flatMap((bind) => {
    const action = metadata.actionTypes[bind.table];
    if (!action) throw new Error(`The ontology has no action ${bind.table}`);
    const toEdit = editFor(action, metadata);
    return run.rows(bind.table).map(toEdit);
  });
}

function editFor(
  action: ActionTypeMetadata,
  metadata: OntologyMetadata,
): (row: Record<string, unknown>) => ObjectEdit {
  const [operation, ...more] = action.operations ?? [];
  const apiName = operation?.objectTypeApiName ?? "";
  const objectType = metadata.objectTypes[apiName]?.objectType;
  if (!operation || more.length > 0 || !objectType) {
    throw new Error(
      `${action.apiName} does not create, modify or delete a single object type, so its edits cannot be derived; test it on a hosted preview`,
    );
  }
  const objectParameter = Object.keys(action.parameters).find((name) => {
    const dataType = action.parameters[name]?.dataType;
    return dataType?.type === "object" && dataType.objectTypeApiName === apiName;
  });
  const locate = (row: Record<string, unknown>): ObjectLocator => {
    if (!objectParameter) {
      throw new Error(`${action.apiName} has no parameter that takes the ${apiName} to change`);
    }
    const primaryKeyType = objectType.properties[objectType.primaryKey]?.dataType.type ?? "string";
    const where = `${action.apiName}, parameter ${objectParameter}`;
    return {
      $apiName: apiName,
      $primaryKey: osdkValue(row[objectParameter], primaryKeyType, where),
    };
  };
  const properties = (row: Record<string, unknown>) =>
    propertiesOf(row, objectParameter, action, objectType);
  switch (operation.type) {
    case "createObject":
      return (row) => ({
        type: "createObject",
        obj: { type: "object", apiName },
        properties: properties(row),
      });
    case "modifyObject":
      return (row) => ({ type: "updateObject", obj: locate(row), properties: properties(row) });
    case "deleteObject":
      return (row) => ({ type: "deleteObject", obj: locate(row) });
    default:
      throw new Error(`${action.apiName} does ${operation.type}, which has no object edit`);
  }
}

function propertiesOf(
  row: Record<string, unknown>,
  objectParameter: string | undefined,
  action: ActionTypeMetadata,
  objectType: ObjectTypeMetadata,
): Record<string, unknown> {
  const entries = Object.entries(row).filter(([name]) => name !== objectParameter);
  const unknown = entries.map(([name]) => name).filter((name) => !(name in objectType.properties));
  if (unknown.length > 0) {
    throw new Error(
      `${action.apiName}: ${unknown.join(", ")} name no property of ${objectType.apiName}, so the edit cannot be derived`,
    );
  }
  return Object.fromEntries(
    entries.map(([name, value]) => [
      name,
      osdkValue(
        value,
        objectType.properties[name]?.dataType.type ?? "",
        `${action.apiName}, parameter ${name}`,
      ),
    ]),
  );
}
