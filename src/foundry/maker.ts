import type {
  ActionOperation,
  ActionTypeMetadata,
  DataType,
  ObjectTypeMetadata,
  OntologyMetadata,
} from "./metadata.ts";

/**
 * The `ontology.json` a `@osdk/maker` build writes (`maker -i ontology.ts -o ontology.json`), as
 * {@link OntologyMetadata}: what the ontology defined in TypeScript will look like once deployed,
 * read before it is. Maker does not know the RID of the ontology it will be installed in, so the
 * caller passes it.
 *
 * Read: object types (api name, primary key, property types), action types (api name, parameters
 * with their type and whether they are required, and what their rules create, modify or delete).
 * Throws when the file does not have Maker's shape.
 */
export function metadataFromMaker(
  ontologyJson: unknown,
  options: { ontologyRid: string },
): OntologyMetadata {
  const ontology = field(ontologyJson, "ontology");
  const objectTypes = Object.values(
    record(field(ontology, "objectTypes"), "ontology.objectTypes"),
  ).map((entry) => objectTypeFrom(field(entry, "objectType")));
  const actionTypes = Object.values(
    record(field(ontology, "actionTypes"), "ontology.actionTypes"),
  ).map((entry) => actionTypeFrom(field(entry, "actionType")));
  return {
    ontology: { rid: options.ontologyRid },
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
  const [primaryKey] = list(field(objectType, "primaryKeys"), `${apiName}.primaryKeys`);
  const properties = Object.values(
    record(field(objectType, "propertyTypes"), `${apiName}.propertyTypes`),
  ).map(
    (property) =>
      [
        text(field(property, "apiName"), `${apiName} property`),
        { dataType: dataTypeFrom(field(property, "type")) },
      ] as const,
  );
  return {
    apiName,
    primaryKey: text(primaryKey, `${apiName}.primaryKeys[0]`),
    properties: Object.fromEntries(properties),
  };
}

function actionTypeFrom(actionType: unknown): ActionTypeMetadata {
  const metadata = field(actionType, "metadata");
  const apiName = text(field(metadata, "apiName"), "actionType.metadata.apiName");
  const logic = field(actionType, "actionTypeLogic");
  const validations = record(
    field(field(logic, "validation"), "parameterValidations") ?? {},
    `${apiName} validations`,
  );
  const parameters = Object.entries(
    record(field(metadata, "parameters"), `${apiName}.parameters`),
  ).map(
    ([id, parameter]) =>
      [
        id,
        {
          required: requiredOf(validations[id]),
          dataType: dataTypeFrom(field(parameter, "type")),
        },
      ] as const,
  );
  const parameterTypes = Object.fromEntries(parameters.map(([id, p]) => [id, p.dataType]));
  const rules = list(field(field(logic, "logic"), "rules") ?? [], `${apiName} rules`);
  return {
    apiName,
    parameters: Object.fromEntries(parameters),
    operations: rules.map((rule) => operationFrom(rule, parameterTypes)),
  };
}

/** Maker's property and parameter types, named the way the Ontologies API names them. */
function dataTypeFrom(type: unknown): DataType {
  const name = text(field(type, "type"), "type");
  if (name === "objectReference") {
    return {
      type: "object",
      objectTypeApiName: text(field(field(type, name), "objectTypeId"), "objectTypeId"),
    };
  }
  if (name.endsWith("List")) return { type: "array" };
  return { type: name };
}

function requiredOf(validation: unknown): boolean {
  const required = field(field(field(validation, "defaultValidation"), "validation"), "required");
  return field(required, "type") === "required";
}

const RULES: Record<string, { operation: string; parameter?: string; objectType?: string }> = {
  addObjectRule: { operation: "createObject", objectType: "objectTypeId" },
  modifyObjectRule: { operation: "modifyObject", parameter: "objectToModify" },
  addOrModifyObjectRuleV2: { operation: "createOrModifyObject", parameter: "objectToModify" },
  deleteObjectRule: { operation: "deleteObject", parameter: "objectToDelete" },
};

function operationFrom(rule: unknown, parameterTypes: Record<string, DataType>): ActionOperation {
  const kind = text(field(rule, "type"), "rule.type");
  const known = RULES[kind];
  if (!known) return { type: kind };
  const body = field(rule, kind);
  const objectTypeApiName = known.objectType
    ? (field(body, known.objectType) as string | undefined)
    : parameterTypes[field(body, known.parameter as string) as string]?.objectTypeApiName;
  return objectTypeApiName
    ? { type: known.operation, objectTypeApiName }
    : { type: known.operation };
}

function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function record(value: unknown, where: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`Not a Maker ontology.json: ${where} is not an object`);
  }
  return value as Record<string, unknown>;
}

function list(value: unknown, where: string): unknown[] {
  if (!Array.isArray(value))
    throw new TypeError(`Not a Maker ontology.json: ${where} is not a list`);
  return value;
}

function text(value: unknown, where: string): string {
  if (typeof value !== "string")
    throw new TypeError(`Not a Maker ontology.json: ${where} is not a string`);
  return value;
}
