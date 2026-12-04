interface FilterVisibilityRecalculation {
  getFilteredOutRows(): ReadonlySet<number>
  recalculate(): void
  withoutFormulaTrigger(operation: () => void): void
  onVisibilityChanged(): void
}

/** Refresh derived filter state without feeding unchanged results back into formulas. */
export function recalculateFilterVisibility(options: FilterVisibilityRecalculation): void {
  const previousRows = new Set(options.getFilteredOutRows())
  options.withoutFormulaTrigger(() => options.recalculate())
  const currentRows = options.getFilteredOutRows()

  if (
    previousRows.size !== currentRows.size ||
    [...previousRows].some(row => !currentRows.has(row))
  ) {
    // SUBTOTAL and other visibility-sensitive formulas still need invalidation
    // when the filter actually hides or reveals a row.
    options.onVisibilityChanged()
  }
}
