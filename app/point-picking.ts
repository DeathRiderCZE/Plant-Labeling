export type ProjectedPickPoint = {
  x: number;
  y: number;
  depth: number;
  radius: number;
};

export function cameraDepthSizeScale(depth: number, minimumDepth: number, maximumDepth: number) {
  const range = Math.max(0.000_001, maximumDepth - minimumDepth);
  const ratio = Math.max(0, Math.min(1, (depth - minimumDepth) / range));
  return 0.58 + ratio * 1.12;
}

/**
 * Picks the visible surface when projected layers overlap. Screen distance is
 * still used to find the intended location, while depth breaks near-overlap
 * ties in favor of the point closest to the camera.
 */
export function pickFrontmostProjectedPoint<T extends ProjectedPickPoint>(
  points: T[],
  x: number,
  y: number,
  maximumDistance: number,
): T | null {
  const candidates = points.flatMap((point) => {
    const distance = Math.hypot(point.x - x, point.y - y);
    return distance <= maximumDistance ? [{ point, distance }] : [];
  });
  if (!candidates.length) return null;
  const closestDistance = Math.min(...candidates.map((candidate) => candidate.distance));
  const overlapping = candidates.filter(({ point, distance }) => (
    distance <= closestDistance + Math.max(2, Math.min(6, point.radius * 1.5))
  ));
  overlapping.sort((first, second) => second.point.depth - first.point.depth || first.distance - second.distance);
  return overlapping[0]?.point ?? null;
}
