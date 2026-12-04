// Rada map projection: world coordinates -> a position on the radar image.
//
// The arithmetic is the prototype's, kept as-is because it is what was already
// observed to line up against CS2's own radar art; only the failure handling is
// added. A missing calibration file or a zero scale returns null rather than a
// plausible-looking point: on an observation interface, a marker in the wrong
// place is worse than no marker, because it reads as information.

export type MapCalibration = { x: number; y: number; scale: number }

/** Calibration files live at /data/<map>/data.json (see public/data). */
export function calibrationOf(raw: unknown): MapCalibration | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null

  const record = raw as Record<string, unknown>
  const x = Number(record.x)
  const y = Number(record.y)
  const scale = Number(record.scale)

  // A zero or non-finite scale would divide by zero and scatter every marker to
  // the same corner of the map.
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(scale) || scale === 0) return null

  return { x, y, scale }
}

/** Fractional position on the radar image: multiply by 100 for CSS percentages. */
export function radarPositionOf(
  calibration: MapCalibration | null,
  coords: { x: number; y: number } | null | undefined,
): { x: number; y: number } | null {
  if (!calibration || !coords) return null
  if (!Number.isFinite(coords.x) || !Number.isFinite(coords.y)) return null

  const x = (coords.x - calibration.x) / calibration.scale / 1024
  // CS2's radar art is flipped on the Y axis relative to world coordinates, which
  // is why this half of the transform inverts.
  const y = ((coords.y - calibration.y) / calibration.scale * -1.0) / 1024

  if (!Number.isFinite(x) || !Number.isFinite(y)) return null

  return { x, y }
}

/** True when a point is inside the drawn map area; outside points are not plotted. */
export function withinMap(point: { x: number; y: number } | null): boolean {
  if (!point) return false
  return point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1
}

/** Key the bomb uses on the plain board, where there is no entity index. */
export const BOMB_BOARD_KEY = -1

/**
 * Fractional positions on a plain board when no map calibration is known.
 *
 * The board is the bounding box of every observed position, kept square because
 * CS2's world units are the same size on both axes, and padded so markers do
 * not touch its edge. These positions are relative to each other, not to a map:
 * they say who is near whom, and the world coordinates are printed beside the
 * board. A missing or non-finite coordinate leaves that key off the board.
 */
export function relativePositionsOf(
  points: { key: number; coords: { x: number; y: number } | null | undefined }[],
): Map<number, { x: number; y: number }> {
  const positions = new Map<number, { x: number; y: number }>()

  const valid: { key: number; coords: { x: number; y: number } }[] = []
  for (const point of points) {
    const coords = point.coords
    if (!coords || !Number.isFinite(coords.x) || !Number.isFinite(coords.y)) continue
    valid.push({ key: point.key, coords })
  }
  if (valid.length === 0) return positions

  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const { coords } of valid) {
    minX = Math.min(minX, coords.x)
    maxX = Math.max(maxX, coords.x)
    minY = Math.min(minY, coords.y)
    maxY = Math.max(maxY, coords.y)
  }

  const centreX = (minX + maxX) / 2
  const centreY = (minY + maxY) / 2
  // One span for both axes keeps the board's shape; the floor stops a single
  // player (or a stack of players at one spot) from dividing by zero.
  const span = Math.max(maxX - minX, maxY - minY, 1)

  for (const { key, coords } of valid) {
    positions.set(key, {
      x: 0.5 + ((coords.x - centreX) / span) * 0.8,
      y: 0.5 - ((coords.y - centreY) / span) * 0.8,
    })
  }

  return positions
}
