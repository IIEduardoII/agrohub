import { describe, expect, it } from "vitest";
import { CsvDecimal, escapeCsvCell, serializeCsvRows } from "./csv";

describe("CSV export escaping", () => {
  it("marks spreadsheet formulas as text even when whitespace or controls precede them", () => {
    expect(escapeCsvCell("=HYPERLINK(\"https://example.test\")")).toBe("\"'=HYPERLINK(\"\"https://example.test\"\")\"");
    expect(escapeCsvCell("  +SUM(A1:A2)")).toBe("\"'  +SUM(A1:A2)\"");
    expect(escapeCsvCell("\t-1+1")).toBe("\"'\t-1+1\"");
    expect(escapeCsvCell("\n@SUM(A1:A2)")).toBe("\"'\n@SUM(A1:A2)\"");
  });

  it("quotes separators without converting numeric values to text", () => {
    expect(serializeCsvRows([["Talhão, norte", -12.5, 'texto "citado"']]))
      .toBe('"Talhão, norte","-12.5","texto ""citado"""');
    expect(escapeCsvCell(-12)).toBe("\"-12\"");
    expect(escapeCsvCell("-12")).toBe("\"'-12\"");
    expect(escapeCsvCell(" -12.5")).toBe("\"' -12.5\"");
  });

  it("only allows numeric literals in explicit decimal cells", () => {
    expect(escapeCsvCell(new CsvDecimal("-12.50"))).toBe("-12.50");
    expect(escapeCsvCell(new CsvDecimal("1e-9"))).toBe("1e-9");
    expect(() => new CsvDecimal("-1+1")).toThrow(TypeError);
    expect(() => new CsvDecimal("12\n")).toThrow(TypeError);
    expect(() => new CsvDecimal("12,50")).toThrow(TypeError);
  });
});
