/** A leaf value that differs between expected and actual data. */
export interface FieldMismatch {
  readonly path: string;
  readonly expected: unknown;
  readonly actual: unknown;
}

export interface FieldScore {
  /** Leaf fields in the expected data (nulls included: correctly reporting "absent" counts). */
  readonly total: number;
  readonly matched: number;
  readonly mismatches: readonly FieldMismatch[];
}

const normalizeText = (value: string): string =>
  value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Leaf equality used by the eval: amounts to the cent, text ignoring case and spacing. */
export function sameValue(expected: unknown, actual: unknown): boolean {
  if (typeof expected === 'number' && typeof actual === 'number')
    return Math.abs(expected - actual) < 0.011;
  if (typeof expected === 'string' && typeof actual === 'string')
    return normalizeText(expected) === normalizeText(actual);
  return expected === actual;
}

/** Compares extracted data with the ground truth, field by field. */
export function scoreFields(expected: unknown, actual: unknown): FieldScore {
  const mismatches: FieldMismatch[] = [];
  let total = 0;

  const walk = (exp: unknown, act: unknown, path: string): void => {
    if (Array.isArray(exp)) {
      const items = Array.isArray(act) ? act : [];
      exp.forEach((item, index) =>
        walk(item, items[index], `${path}[${index}]`),
      );
      if (items.length > exp.length) {
        total += 1;
        mismatches.push({
          path: `${path}.length`,
          expected: exp.length,
          actual: items.length,
        });
      }
      return;
    }
    if (isRecord(exp)) {
      const obj = isRecord(act) ? act : {};
      for (const [key, value] of Object.entries(exp))
        walk(value, obj[key], path ? `${path}.${key}` : key);
      return;
    }
    total += 1;
    if (!sameValue(exp, act))
      mismatches.push({ path, expected: exp, actual: act });
  };

  walk(expected, actual, '');
  return { total, matched: total - mismatches.length, mismatches };
}
