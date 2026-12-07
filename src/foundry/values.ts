/**
 * Values crossing between Vadalog and OSDK. OSDK carries a `long` as a string
 * of digits (it may not fit a JavaScript number) and a boolean as a boolean;
 * the engine works with numbers and whatever literals the program wrote.
 */

const INTEGER = /^-?\d+$/;
const NUMBER = /^-?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

/** A Vadalog literal for a value read from OSDK, typed by its property's type when known. */
export function vadalogLiteral(value: unknown, type: string | undefined, where: string): string {
  if (type === "long" && typeof value === "string" && INTEGER.test(value)) return value;
  if (typeof value === "string") return `"${value.replaceAll('"', '""')}"`;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "boolean") return value ? "#T" : "#F";
  if (value instanceof Date) return `"${value.toISOString()}"`;
  const what = value === undefined || value === null ? "no value" : `a ${typeof value}`;
  throw new TypeError(`${where}: ${what}, which a Vadalog fact cannot hold`);
}

/**
 * A value the engine derived, as OSDK expects it for a property of `type`.
 * Throws when it does not fit: that is what an integration test is for.
 */
export function osdkValue(value: unknown, type: string, where: string): unknown {
  const fits = convert(value, type);
  if (fits === MISMATCH) {
    throw new TypeError(`${where}: ${JSON.stringify(value)} does not fit ${type}`);
  }
  return fits;
}

const MISMATCH = Symbol("mismatch");

function convert(value: unknown, type: string): unknown {
  const text = typeof value === "number" || typeof value === "bigint" ? String(value) : value;
  switch (type) {
    case "long":
      return typeof text === "string" && INTEGER.test(text) ? text : MISMATCH;
    case "integer":
    case "short":
    case "byte":
      return typeof text === "string" && INTEGER.test(text) ? Number(text) : MISMATCH;
    case "double":
    case "float":
      return typeof text === "string" && NUMBER.test(text) ? Number(text) : MISMATCH;
    case "boolean":
      return toBoolean(value);
    case "string":
    case "date":
    case "timestamp":
      return typeof value === "string" ? value : MISMATCH;
    default:
      return value;
  }
}

function toBoolean(value: unknown): boolean | typeof MISMATCH {
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "false") return value === "true";
  return MISMATCH;
}
