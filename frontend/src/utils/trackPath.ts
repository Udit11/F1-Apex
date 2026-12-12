export interface NumericExtent {
  min: number;
  max: number;
}

export function pathExtent(values: readonly number[]): NumericExtent {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return Number.isFinite(min) ? { min, max } : { min: 0, max: 0 };
}

function lowerBound(values: readonly number[], target: number): number {
  let left = 0;
  let right = values.length;
  while (left < right) {
    const middle = left + Math.floor((right - left) / 2);
    if (values[middle]! < target) left = middle + 1;
    else right = middle;
  }
  return left;
}

export function pathRangeIndexes(
  distances: readonly number[],
  start: number,
  end: number,
  maxPoints = 32,
): number[] {
  const limit = Math.floor(maxPoints);
  if (distances.length === 0 || end < start || limit < 1) return [];
  const first = lowerBound(distances, start);
  const endIndex = lowerBound(distances, end);
  const afterLast = endIndex < distances.length && distances[endIndex] === end
    ? endIndex + 1
    : endIndex;
  const count = afterLast - first;
  if (count <= 0) return [];
  if (count <= limit) return Array.from({ length: count }, (_value, index) => first + index);
  if (limit === 1) return [first + Math.floor((count - 1) / 2)];
  return Array.from(
    { length: limit },
    (_value, index) => first + Math.round(index * (count - 1) / (limit - 1)),
  );
}

export function nearestDistanceIndex(distances: readonly number[], target: number): number {
  if (distances.length === 0) return -1;
  const right = lowerBound(distances, target);
  if (right === 0) return 0;
  if (right >= distances.length) return distances.length - 1;
  return target - distances[right - 1]! <= distances[right]! - target ? right - 1 : right;
}
