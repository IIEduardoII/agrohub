const FORMULA_PREFIX = /^[\s\u0000-\u001f\u007f\uFEFF\u00A0]*[=+\-@]/u;
const DECIMAL_LITERAL = /^-?[0-9]+(?:\.[0-9]+)?(?:e[+-]?[0-9]+)?$/iu;

/** Preserves an already formatted numeric value without treating ordinary strings as numbers. */
export class CsvDecimal {
  constructor(readonly literal: string) {
    if (!DECIMAL_LITERAL.test(literal)) throw new TypeError("Invalid CSV decimal");
  }

  toString(): string {
    return this.literal;
  }
}

export function escapeCsvCell(value: unknown): string {
  if (value instanceof CsvDecimal) return value.literal;
  const text = value === null || value === undefined ? "" : String(value);
  const safe = typeof value === "string" && FORMULA_PREFIX.test(value) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function serializeCsvRows(rows: readonly (readonly unknown[])[]): string {
  return rows.map(row => row.map(escapeCsvCell).join(",")).join("\n");
}
