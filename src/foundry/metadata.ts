/**
 * The part of a Foundry ontology's metadata that osdk binds depend on.
 *
 * It is a subset of what the Ontologies API v2 returns for an object type's
 * `fullMetadata` and for its action types, so those can be passed as is. The
 * `ontology.json` a `@osdk/maker` build writes has another shape: convert it
 * with {@link metadataFromMaker}.
 */
export interface OntologyMetadata {
  ontology: { rid: string; apiName?: string };
  objectTypes: Record<string, { objectType: ObjectTypeMetadata }>;
  actionTypes: Record<string, ActionTypeMetadata>;
}

export interface ObjectTypeMetadata {
  apiName: string;
  primaryKey: string;
  properties: Record<string, { dataType: DataType }>;
}

export interface ActionTypeMetadata {
  apiName: string;
  parameters: Record<string, ActionParameterMetadata>;
  /** What the action does to which object types, e.g. `{ type: "createObject", objectTypeApiName }`. */
  operations?: ActionOperation[];
}

export interface ActionParameterMetadata {
  required: boolean;
  /** `{ type: "object", objectTypeApiName }` for a parameter that names the object to change. */
  dataType: DataType;
}

export interface DataType {
  type: string;
  objectTypeApiName?: string;
}

export interface ActionOperation {
  type: string;
  objectTypeApiName?: string;
}
