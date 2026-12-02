export interface ProposalTarget {
  simania_id: number;
  hardcover_id: number;
}

export interface DuplicateTarget {
  simania_id: number;
  hardcover_ids: number[];
}

/** Simania editions claimed by more than one Hardcover work in one run. */
export function duplicateTargets(targets: ProposalTarget[]): DuplicateTarget[] {
  const byTarget = new Map<number, Set<number>>();
  for (const { simania_id, hardcover_id } of targets) {
    const ids = byTarget.get(simania_id) ?? new Set<number>();
    ids.add(hardcover_id);
    byTarget.set(simania_id, ids);
  }
  return [...byTarget]
    .map(([simania_id, ids]) => ({
      simania_id,
      hardcover_ids: [...ids].sort((a, b) => a - b),
    }))
    .filter(({ hardcover_ids }) => hardcover_ids.length >= 2)
    .sort((a, b) => a.simania_id - b.simania_id);
}

export function duplicateSimaniaIds(
  targets: ProposalTarget[],
): Set<number> {
  return new Set(duplicateTargets(targets).map((group) => group.simania_id));
}