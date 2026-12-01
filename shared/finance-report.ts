export type FinanceReportEntry = {
  kind: "revenue" | "expense";
  amountCents: number;
  occurredAt: string;
  fieldId: string | null;
  seasonId?: string | null;
  voidedAt?: string | null;
};

export type FinanceReportField = { id: string; name: string; areaHectares: number };
export type FinanceReportSeason = { id: string; fieldId: string; name: string; crop: string };
export type FinanceAllocationMode = "exclude" | "area";
export type FinanceReportRow = {
  key: string;
  fieldId: string;
  fieldName: string;
  scopeLabel: string;
  areaHectares: number;
  revenueCents: number;
  revenueCentsPerHectare: number | null;
  directExpenseCents: number;
  allocatedExpenseCents: number;
  expenseCents: number;
  expenseCentsPerHectare: number | null;
  balanceCents: number;
  balanceCentsPerHectare: number | null;
};
export type FinanceReport = {
  rows: FinanceReportRow[];
  allocationMode: FinanceAllocationMode;
  unlinkedCount: number;
  allocatedExpenseCount: number;
  allocatedExpenseCents: number;
  unallocatedExpenseCount: number;
  unallocatedExpenseCents: number;
  invalidAmountCount: number;
  invalidDateCount: number;
  mismatchedSeasonCount: number;
  invalidRange: boolean;
};

export function reportDayKey(value: string | null | undefined): string {
  if (!value) return "";
  const datePart = value.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(datePart)) {
    const calendarDate = new Date(`${datePart}T00:00:00.000Z`);
    if (Number.isNaN(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== datePart) return "";
  } else return "";
  if (value.length === 10) return datePart;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function isReportRangeValid(from: string, to: string): boolean {
  return !(from && to && from > to);
}

export function isWithinReportPeriod(value: string | null | undefined, from: string, to: string): boolean {
  if (!isReportRangeValid(from, to)) return false;
  const day = reportDayKey(value);
  return Boolean(day) && (!from || day >= from) && (!to || day <= to);
}

function centsPerHectare(cents: number, areaHectares: number): number | null {
  if (!Number.isFinite(areaHectares) || areaHectares <= 0) return null;
  const value = cents / areaHectares;
  return Number.isFinite(value) ? value : null;
}

function decimalWeight(value: number, scale: number): bigint | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  const match = value.toString().toLowerCase().match(/^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/);
  if (!match) return null;
  const fraction = match[2] ?? "";
  const decimalPlaces = fraction.length - Number(match[3] ?? 0);
  if (decimalPlaces > scale) return null;
  return BigInt(`${match[1]}${fraction}`) * 10n ** BigInt(scale - decimalPlaces);
}

function allocateCentsByArea(amountCents: number, fields: readonly FinanceReportField[]): Map<string, number> | null {
  if (!fields.length || fields.some(field => decimalWeight(field.areaHectares, 12) === null)) return null;
  const weights = fields.map(field => ({ field, weight: decimalWeight(field.areaHectares, 12)! }));
  const totalWeight = weights.reduce((sum, item) => sum + item.weight, 0n);
  if (totalWeight <= 0n) return null;
  const amount = BigInt(amountCents);
  const shares = weights.map(({ field, weight }) => {
    const numerator = amount * weight;
    return { field, cents: numerator / totalWeight, remainder: numerator % totalWeight };
  });
  const distributed = shares.reduce((sum, share) => sum + share.cents, 0n);
  const remaining = Number(amount - distributed);
  shares.sort((a, b) => a.remainder === b.remainder
    ? a.field.id.localeCompare(b.field.id)
    : a.remainder > b.remainder ? -1 : 1);
  for (let i = 0; i < remaining; i += 1) shares[i].cents += 1n;
  return new Map(shares.map(share => [share.field.id, Number(share.cents)]));
}

/** Reports linked totals and can optionally distribute farm-level expenses by cadastral area. */
export function calculateFinanceReport(
  entries: readonly FinanceReportEntry[],
  fields: readonly FinanceReportField[],
  seasons: readonly FinanceReportSeason[],
  from: string,
  to: string,
  allocationMode: FinanceAllocationMode = "exclude",
): FinanceReport {
  const invalidRange = !isReportRangeValid(from, to);
  const rows = new Map<string, FinanceReportRow>();
  let unlinkedCount = 0;
  let allocatedExpenseCount = 0;
  let allocatedExpenseCents = 0;
  let unallocatedExpenseCount = 0;
  let unallocatedExpenseCents = 0;
  let invalidAmountCount = 0;
  let invalidDateCount = 0;
  let mismatchedSeasonCount = 0;
  const unlinkedExpenses: FinanceReportEntry[] = [];
  const emptyResult = (): FinanceReport => ({
    rows: [], allocationMode, unlinkedCount, allocatedExpenseCount, allocatedExpenseCents,
    unallocatedExpenseCount, unallocatedExpenseCents, invalidAmountCount, invalidDateCount,
    mismatchedSeasonCount, invalidRange,
  });
  if (invalidRange) return emptyResult();

  const getRow = (field: FinanceReportField, season?: FinanceReportSeason): FinanceReportRow => {
    const key = season ? `season:${season.id}` : `field:${field.id}`;
    const row = rows.get(key) ?? {
      key, fieldId: field.id, fieldName: field.name,
      scopeLabel: season ? `${season.name} · ${season.crop}` : "Sem safra vinculada",
      areaHectares: field.areaHectares, revenueCents: 0, revenueCentsPerHectare: null, directExpenseCents: 0,
      allocatedExpenseCents: 0, expenseCents: 0, expenseCentsPerHectare: null,
      balanceCents: 0, balanceCentsPerHectare: null,
    };
    rows.set(key, row);
    return row;
  };

  for (const entry of entries) {
    if (entry.voidedAt) continue;
    const day = reportDayKey(entry.occurredAt);
    if (!day) { invalidDateCount += 1; continue; }
    if ((from && day < from) || (to && day > to)) continue;
    if (!Number.isSafeInteger(entry.amountCents) || entry.amountCents < 1) { invalidAmountCount += 1; continue; }
    const field = entry.fieldId ? fields.find(item => item.id === entry.fieldId) : undefined;
    if (!field) {
      unlinkedCount += 1;
      if (entry.kind === "expense") unlinkedExpenses.push(entry);
      continue;
    }
    const linkedSeason = entry.seasonId ? seasons.find(item => item.id === entry.seasonId) : undefined;
    const season = linkedSeason?.fieldId === field.id ? linkedSeason : undefined;
    if (entry.seasonId && !season) mismatchedSeasonCount += 1;
    const row = getRow(field, season);
    const revenueCents = row.revenueCents + (entry.kind === "revenue" ? entry.amountCents : 0);
    const directExpenseCents = row.directExpenseCents + (entry.kind === "expense" ? entry.amountCents : 0);
    if (!Number.isSafeInteger(revenueCents) || !Number.isSafeInteger(directExpenseCents)) { invalidAmountCount += 1; continue; }
    row.revenueCents = revenueCents;
    row.directExpenseCents = directExpenseCents;
    row.expenseCents = row.directExpenseCents + row.allocatedExpenseCents;
    row.balanceCents = row.revenueCents - row.expenseCents;
  }

  const canAllocate = allocationMode === "area" && fields.length > 0
    && fields.every(field => decimalWeight(field.areaHectares, 12) !== null);
  for (const entry of unlinkedExpenses) {
    const shares = canAllocate && entry.fieldId === null ? allocateCentsByArea(entry.amountCents, fields) : null;
    if (!shares) {
      unallocatedExpenseCount += 1;
      if (Number.isSafeInteger(unallocatedExpenseCents + entry.amountCents)) unallocatedExpenseCents += entry.amountCents;
      else invalidAmountCount += 1;
      continue;
    }

    const nextAllocatedExpenseCents = allocatedExpenseCents + entry.amountCents;
    const fitsEveryRow = Number.isSafeInteger(nextAllocatedExpenseCents) && fields.every(field => {
      const cents = shares.get(field.id) ?? 0;
      if (!cents) return true;
      const row = rows.get(`field:${field.id}`);
      const allocatedCents = (row?.allocatedExpenseCents ?? 0) + cents;
      const totalExpenseCents = (row?.directExpenseCents ?? 0) + allocatedCents;
      return Number.isSafeInteger(allocatedCents) && Number.isSafeInteger(totalExpenseCents);
    });
    if (!fitsEveryRow) {
      invalidAmountCount += 1;
      unallocatedExpenseCount += 1;
      if (Number.isSafeInteger(unallocatedExpenseCents + entry.amountCents)) unallocatedExpenseCents += entry.amountCents;
      else invalidAmountCount += 1;
      continue;
    }

    allocatedExpenseCount += 1;
    allocatedExpenseCents = nextAllocatedExpenseCents;
    for (const field of fields) {
      const cents = shares.get(field.id) ?? 0;
      if (!cents) continue;
      const row = getRow(field);
      row.allocatedExpenseCents += cents;
      row.expenseCents = row.directExpenseCents + row.allocatedExpenseCents;
      row.balanceCents = row.revenueCents - row.expenseCents;
    }
  }

  for (const row of rows.values()) {
    row.revenueCentsPerHectare = centsPerHectare(row.revenueCents, row.areaHectares);
    if (!Number.isSafeInteger(row.expenseCents)) {
      invalidAmountCount += 1;
      continue;
    }
    row.expenseCentsPerHectare = centsPerHectare(row.expenseCents, row.areaHectares);
    row.balanceCentsPerHectare = centsPerHectare(row.balanceCents, row.areaHectares);
  }
  return {
    ...emptyResult(),
    rows: [...rows.values()].sort((a, b) => a.fieldName.localeCompare(b.fieldName) || a.scopeLabel.localeCompare(b.scopeLabel)),
  };
}
