import type {
  ActionOperation,
  ActionTypeMetadata,
  DataType,
  ObjectTypeMetadata,
  OntologyMetadata,
} from "./metadata.ts";

/**
 * The `ontology-metadata.json` that `foundry generate-osdk` writes next to the SDK it generates
 * from a Maker ontology, as {@link OntologyMetadata}. Object types already have the Ontologies API
 * shape; each action type is wrapped in `actionType`.
 *
 * A local build does not know the RID of the ontology it will be deployed to (it writes a
 * placeholder), so pass the RID the repository's programs bind, e.g. `{{ONTOLOGY}}` when the RID
 * is filled in at run time. Throws when the file does not have that shape.
 */
export function metadataFromOsdkOutput(
  json: unknown,
  options: { ontologyRid?: string } = {},
): OntologyMetadata {
  const rid = options.ontologyRid ?? text(field(field(json, "ontology"), "rid"), "ontology.rid");
  const objectTypes = Object.values(record(field(json, "objectTypes"), "objectTypes")).map(
    (entry) => objectTypeFrom(field(entry, "objectType")),
  );
  const actionTypes = Object.values(record(field(json, "actionTypes"), "actionTypes")).map(
    (entry) => actionTypeFrom(field(entry, "actionType")),
  );
  return {
    ontology: { rid },
    objectTypes: Object.fromEntries(
      objectTypes.map((objectType) => [objectType.apiName, { objectType }]),
    ),
    actionTypes: Object.fromEntries(
      actionTypes.map((actionType) => [actionType.apiName, actionType]),
    ),
  };
}

function objectTypeFrom(objectType: unknown): ObjectTypeMetadata {
  const apiName = text(field(objectType, "apiName"), "objectType.apiName");
  const properties = Object.entries(
    record(field(objectType, "properties"), `${apiName}.properties`),
  ).map(([name, property]) => [name, { dataType: dataTypeFrom(field(property, "dataType")) }]);
  return {
    apiName,
    primaryKey: text(field(objectType, "primaryKey"), `${apiName}.primaryKey`),
    properties: Object.fromEntries(properties),
  };
}

function actionTypeFrom(actionType: unknown): ActionTypeMetadata {
  const apiName = text(field(actionType, "apiName"), "actionType.apiName");
  const parameters = Object.entries(
    record(field(actionType, "parameters"), `${apiName}.parameters`),
  ).map(([name, parameter]) => [
    name,
    {
      required: field(parameter, "required") === true,
      dataType: dataTypeFrom(field(parameter, "dataType")),
    },
  ]);
  const operations = list(field(actionType, "operations") ?? [], `${apiName}.operations`).map(
    operationFrom,
  );
  return { apiName, parameters: Object.fromEntries(parameters), operations };
}

function dataTypeFrom(dataType: unknown): DataType {
  const type = text(field(dataType, "type"), "dataType.type");
  const objectTypeApiName = field(dataType, "objectTypeApiName");
  return typeof objectTypeApiName === "string" ? { type, objectTypeApiName } : { type };
}

function operationFrom(operation: unknown): ActionOperation {
  const type = text(field(operation, "type"), "operation.type");
  const objectTypeApiName = field(operation, "objectTypeApiName");
  return typeof objectTypeApiName === "string" ? { type, objectTypeApiName } : { type };
}

function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function record(value: unknown, where: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`Not a generate-osdk ontology-metadata.json: ${where} is not an object`);
  }
  return value as Record<string, unknown>;
}

function list(value: unknown, where: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`Not a generate-osdk ontology-metadata.json: ${where} is not a list`);
  }
  return value;
}

function text(value: unknown, where: string): string {
  if (typeof value !== "string") {
    throw new TypeError(`Not a generate-osdk ontology-metadata.json: ${where} is not a string`);
  }
  return value;
}
