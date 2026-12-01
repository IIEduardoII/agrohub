export type FinanceKind = "revenue" | "expense";

export type FinanceAmount = {
  kind: FinanceKind;
  amountCents: number;
  settledAt: string | null;
  voidedAt?: string | null;
};

export type FinanceSummary = {
  revenueCents: number;
  expenseCents: number;
  netCents: number;
  receivablesCents: number;
  payablesCents: number;
};

/** Totals use integer cents to avoid floating-point currency arithmetic. */
export function calculateFinanceSummary(entries: readonly FinanceAmount[]): FinanceSummary {
  return entries.reduce<FinanceSummary>((summary, entry) => {
    if (!Number.isSafeInteger(entry.amountCents) || entry.amountCents < 1) {
      throw new RangeError("O valor financeiro deve ser um inteiro positivo em centavos.");
    }
    if (entry.voidedAt) return summary;
    if (entry.kind === "revenue") {
      summary.revenueCents += entry.amountCents;
      if (entry.settledAt === null) summary.receivablesCents += entry.amountCents;
    } else {
      summary.expenseCents += entry.amountCents;
      if (entry.settledAt === null) summary.payablesCents += entry.amountCents;
    }
    summary.netCents = summary.revenueCents - summary.expenseCents;
    return summary;
  }, { revenueCents: 0, expenseCents: 0, netCents: 0, receivablesCents: 0, payablesCents: 0 });
}
