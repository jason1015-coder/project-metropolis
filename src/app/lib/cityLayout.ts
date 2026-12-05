// Pure geometry for the city: one continuous metropolis grown from a grid of
// lots. Every repository claims an organic patch of lots, its files become the
// buildings standing on them, and the streets run along every lot boundary.
//
// Nothing here is forced into a rectangle: a district is whatever patch of lots
// its file count needed, the city is the union of those patches, and a building
// is a composite of boxes (an L, a T, a courtyard block, a podium and tower)
// rather than one extruded square.

import type { CityFile, RepoSummary } from './cityData'

export interface Rect {
  x: number
  z: number
  w: number
  d: number
}

export interface Point {
  x: number
  z: number
}

/** One straight piece of a district's border, for the glowing floating frame. */
export interface Edge {
  a: Point
  b: Point
}

export interface Plot {
  repo: RepoSummary
  /** The bounding box of the district's lots: labels, picking and the minimap. */
  rect: Rect
  /** The lots this district owns: its actual, non-rectangular footprint. */
  cells: Rect[]
  /** Every exposed lot edge, so the floating boundary follows the real shape. */
  edges: Edge[]
  /** The district's longest border loop, for drawing its shape on the minimap. */
  outline: Point[]
  index: number
}

export type DetailKind = 'setback' | 'spire' | 'tank' | 'crown'

/** The extra mass on a roof that gives a building its silhouette. */
export interface BuildingDetail {
  kind: DetailKind
  w: number
  d: number
  h: number
  dx: number
  dz: number
  /** Height above the building's own roof, so tiers can stack. */
  dy: number
}

/**
 * One box of a building. A building is a handful of these pushed together, so
 * its footprint can be an L, a cross, a courtyard ring or a podium with a tower
 * on top instead of a single rectangle.
 */
export interface BuildingPart {
  dx: number
  dz: number
  w: number
  d: number
  h: number
}

export interface Building {
  file: CityFile
  x: number
  z: number
  /** Bounding box of the whole composite, used for labels and highlighting. */
  w: number
  d: number
  h: number
  color: string
  /** Style seed for this file: the same file always builds the same way. */
  seed: number
  /** Small lightness shift so neighbouring facades are not identical. */
  shade: number
  details: BuildingDetail[]
  /** The boxes that make the building: one to three per tower. */
  parts: BuildingPart[]
}

/**
 * The frame the scene starts at, before a layout arrives. The real extent is
 * measured by `layoutCity` from the lots the districts actually claim.
 */
export const CITY_BOUNDS: Rect = { x: 0, z: 0, w: 34, d: 23 }

/** The city keeps roughly these proportions as districts are added. */
const CITY_ASPECT = 1.42

/** Marking size is scaled by this; one lane is narrower than a full street. */
export const ROAD_WIDTH = 0.42

/** One lot: a building and the strip of street around it. */
const CELL_SIZE = 0.66
/** The share of a lot a building may occupy at its largest. */
const BUILDING_INSET = 0.74
/**
 * Buildings shrink inside their lot by a random factor in [MIN_BUILD, 1]. The
 * streets are sized for the smallest of those, so every gap between two
 * buildings is paved road no matter how the footprints land.
 */
const MIN_BUILD = 0.72
/** Lines of code that reach full height. Bigger files are clamped, not scaled. */
const TALLEST_LINES = 900
/** Tall enough to read as a downtown canyon, low enough to keep roofs chunky. */
const MAX_HEIGHT = 6.8
/**
 * A district keeps its biggest files as buildings. The ceiling is soft: a large
 * repository still grows a much larger district, it just stops short of letting
 * one repository swallow the whole map.
 */
const MAX_BUILDINGS = 640
/** Extra lots left unclaimed, so the city's edge stays ragged instead of square. */
const SPARE_SHARE = 0.08

export interface RoadNode {
  x: number
  z: number
  isIntersection: boolean
}

export interface RoadSegment {
  from: number
  to: number
  /** How wide the street is: the smallest gap two lots leave between them. */
  width: number
  fromNode: RoadNode
  toNode: RoadNode
}

export interface RoadNetwork {
  nodes: RoadNode[]
  segments: RoadSegment[]
}

export interface CityPlan {
  plots: Plot[]
  roadNetwork: RoadNetwork
  /** The measured extent of the city, centred on the origin. */
  bounds: Rect
}

interface BlockPlan {
  repo: RepoSummary
  count: number
}

interface Region {
  /** Lots this district still needs. */
  quota: number
  cells: number[]
  frontier: number[]
  head: number
}

/**
 * Lay the repositories out as one continuous city. Every district grows from a
 * seed lot until it has claimed the ground its files need, so an organic,
 * non-rectangular patch of lots is formed; the city is the union of those
 * patches, and its size and shape follow the building and district counts.
 */
export function layoutCity(repos: RepoSummary[]): CityPlan {
  if (repos.length === 0) {
    return {
      plots: [],
      roadNetwork: { nodes: [], segments: [] },
      bounds: { ...CITY_BOUNDS },
    }
  }

  const blocks: BlockPlan[] = repos.map((repo) => ({
    repo,
    count: Math.max(1, Math.min(repo.fileCount ?? 1, MAX_BUILDINGS)),
  }))

  const total = blocks.reduce((sum, block) => sum + block.count, 0)
  // The more districts and buildings, the more room the city takes; the spare
  // lots are what give the outer edge its ragged, grown-together shape.
  const capacity = Math.ceil(total * (1 + SPARE_SHARE + Math.min(0.2, blocks.length * 0.006)))
  const cols = Math.max(3, Math.ceil(Math.sqrt(capacity * CITY_ASPECT)))
  const rows = Math.max(3, Math.ceil(capacity / cols))

  const owner = new Int32Array(cols * rows).fill(-1)
  const regions: Region[] = blocks.map((block) => ({
    quota: block.count,
    cells: [],
    frontier: [],
    head: 0,
  }))

  // Seeds on a sunflower spiral: big districts start near the middle and the
  // small ones ring them, so the metropolis grows into a round, irregular mass
  // rather than a spreadsheet.
  const centerCol = (cols - 1) / 2
  const centerRow = (rows - 1) / 2
  const seen = new Set<number>()
  for (let index = 0; index < regions.length; index += 1) {
    const fraction = (index + 0.5) / regions.length
    const radius = Math.sqrt(fraction)
    const angle = index * 2.399963229728653
    let col = Math.round(centerCol + Math.cos(angle) * radius * cols * 0.36)
    let row = Math.round(centerRow + Math.sin(angle) * radius * rows * 0.36)
    col = Math.min(cols - 1, Math.max(0, col))
    row = Math.min(rows - 1, Math.max(0, row))
    // Two seeds may round to the same lot; take the nearest free one.
    if (owner[row * cols + col] !== -1 || seen.has(row * cols + col)) {
      let best = -1
      let bestDistance = Number.POSITIVE_INFINITY
      for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < cols; c += 1) {
          const idx = r * cols + c
          if (owner[idx] !== -1) continue
          const distance = (c - col) ** 2 + (r - row) ** 2
          if (distance < bestDistance) {
            bestDistance = distance
            best = idx
          }
        }
      }
      if (best >= 0) {
        col = best % cols
        row = (best - col) / cols
      }
    }
    const seed = row * cols + col
    seen.add(seed)
    owner[seed] = index
    regions[index].cells.push(seed)
    growNeighbours(regions[index], seed, cols, rows, owner)
  }

  // Grow the patches a ring at a time, each district taking one lot per pass.
  // Round-robin growth keeps the districts compact and the borders jagged where
  // the fronts meet, the way real neighbourhoods butt up against each other.
  let remaining = total - regions.length
  let guard = 0
  while (remaining > 0 && guard < capacity * 2) {
    let grown = 0
    for (let index = 0; index < regions.length; index += 1) {
      const region = regions[index]
      if (region.cells.length >= region.quota) continue
      const next = takeLot(region, owner)
      if (next < 0) continue
      owner[next] = index
      region.cells.push(next)
      growNeighbours(region, next, cols, rows, owner)
      remaining -= 1
      grown += 1
      if (remaining === 0) break
    }
    if (grown === 0) break
    guard += 1
  }

  // A district can be boxed in by its neighbours before it has its full quota.
  // Give it the nearest free lot anywhere, so no district loses buildings.
  if (remaining > 0) {
    for (let index = 0; index < regions.length; index += 1) {
      const region = regions[index]
      while (region.cells.length < region.quota) {
        const next = nearestFreeLot(region, owner, cols)
        if (next < 0) break
        owner[next] = index
        region.cells.push(next)
        remaining -= 1
      }
    }
  }

  // Centre the city on the origin and measure what was actually built.
  let minCol = cols
  let maxCol = -1
  let minRow = rows
  let maxRow = -1
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      if (owner[row * cols + col] === -1) continue
      minCol = Math.min(minCol, col)
      maxCol = Math.max(maxCol, col)
      minRow = Math.min(minRow, row)
      maxRow = Math.max(maxRow, row)
    }
  }
  if (maxCol < 0) {
    return { plots: [], roadNetwork: { nodes: [], segments: [] }, bounds: { ...CITY_BOUNDS } }
  }

  const offsetX = -((minCol + maxCol + 1) / 2 - cols / 2) * CELL_SIZE
  const offsetZ = -((minRow + maxRow + 1) / 2 - rows / 2) * CELL_SIZE
  const cellX = (col: number) => (col + 0.5 - cols / 2) * CELL_SIZE + offsetX
  const cellZ = (row: number) => (row + 0.5 - rows / 2) * CELL_SIZE + offsetZ
  const edgeX = (col: number) => (col - cols / 2) * CELL_SIZE + offsetX
  const edgeZ = (row: number) => (row - rows / 2) * CELL_SIZE + offsetZ

  const bounds: Rect = {
    x: 0,
    z: 0,
    w: (maxCol - minCol + 1) * CELL_SIZE,
    d: (maxRow - minRow + 1) * CELL_SIZE,
  }

  const plots: Plot[] = blocks.map((block, index) => {
    const region = regions[index]
    const cells: Rect[] = []
    let nMinX = Number.POSITIVE_INFINITY
    let nMaxX = Number.NEGATIVE_INFINITY
    let nMinZ = Number.POSITIVE_INFINITY
    let nMaxZ = Number.NEGATIVE_INFINITY

    for (const idx of region.cells) {
      const col = idx % cols
      const row = (idx - col) / cols
      const x = cellX(col)
      const z = cellZ(row)
      cells.push({ x, z, w: CELL_SIZE, d: CELL_SIZE })
      nMinX = Math.min(nMinX, x)
      nMaxX = Math.max(nMaxX, x)
      nMinZ = Math.min(nMinZ, z)
      nMaxZ = Math.max(nMaxZ, z)
    }

    const edges = boundaryEdges(owner, cols, rows, index, edgeX, edgeZ)
    return {
      repo: block.repo,
      rect: {
        x: (nMinX + nMaxX) / 2,
        z: (nMinZ + nMaxZ) / 2,
        w: nMaxX - nMinX + CELL_SIZE,
        d: nMaxZ - nMinZ + CELL_SIZE,
      },
      cells,
      edges,
      outline: longestLoop(edges),
      index,
    }
  })

  return { plots, roadNetwork: streetsBetween(owner, cols, rows, edgeX, edgeZ), bounds }
}

/** Queue the free lots around one lot, in a per-lot rotated order. */
function growNeighbours(region: Region, idx: number, cols: number, rows: number, owner: Int32Array): void {
  const col = idx % cols
  const row = (idx - col) / cols
  const dirs: [number, number][] = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ]
  // Rotating the direction order per lot keeps the growth front from growing
  // long straight edges, which is what makes the districts look hand-drawn.
  const offset = idx % dirs.length
  for (let step = 0; step < dirs.length; step += 1) {
    const [dc, dr] = dirs[(step + offset) % dirs.length]
    const c = col + dc
    const r = row + dr
    if (c < 0 || c >= cols || r < 0 || r >= rows) continue
    const next = r * cols + c
    if (owner[next] !== -1) continue
    region.frontier.push(next)
  }
}

/** The next frontier lot that is still free, or -1 when the front is blocked. */
function takeLot(region: Region, owner: Int32Array): number {
  while (region.head < region.frontier.length) {
    const idx = region.frontier[region.head]
    region.head += 1
    if (owner[idx] === -1) return idx
  }
  return -1
}

/** The free lot nearest a district's centre, used only when its growth is boxed in. */
function nearestFreeLot(region: Region, owner: Int32Array, cols: number): number {
  let sumCol = 0
  let sumRow = 0
  for (const idx of region.cells) {
    const col = idx % cols
    sumCol += col
    sumRow += (idx - col) / cols
  }
  const centreCol = sumCol / region.cells.length
  const centreRow = sumRow / region.cells.length
  let best = -1
  let bestDistance = Number.POSITIVE_INFINITY
  for (let idx = 0; idx < owner.length; idx += 1) {
    if (owner[idx] !== -1) continue
    const col = idx % cols
    const row = (idx - col) / cols
    const distance = (col - centreCol) ** 2 + (row - centreRow) ** 2
    if (distance < bestDistance) {
      bestDistance = distance
      best = idx
    }
  }
  return best
}

/**
 * Every lot side that fronts another district or the open edge. Both walls are
 * kept as directed segments so the border can be traced into a closed loop.
 */
function boundaryEdges(
  owner: Int32Array,
  cols: number,
  rows: number,
  district: number,
  edgeX: (col: number) => number,
  edgeZ: (row: number) => number,
): Edge[] {
  const edges: Edge[] = []
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const idx = row * cols + col
      if (owner[idx] !== district) continue
      const left = edgeX(col)
      const right = edgeX(col + 1)
      const top = edgeZ(row)
      const bottom = edgeZ(row + 1)

      const up = row > 0 ? owner[(row - 1) * cols + col] : -1
      const down = row < rows - 1 ? owner[(row + 1) * cols + col] : -1
      const west = col > 0 ? owner[row * cols + col - 1] : -1
      const east = col < cols - 1 ? owner[row * cols + col + 1] : -1

      if (up !== district) edges.push({ a: { x: left, z: top }, b: { x: right, z: top } })
      if (east !== district) edges.push({ a: { x: right, z: top }, b: { x: right, z: bottom } })
      if (down !== district) edges.push({ a: { x: right, z: bottom }, b: { x: left, z: bottom } })
      if (west !== district) edges.push({ a: { x: left, z: bottom }, b: { x: left, z: top } })
    }
  }
  return edges
}

/** Trace the longest closed border loop and drop its collinear points. */
function longestLoop(edges: Edge[]): Point[] {
  if (edges.length === 0) return []
  const key = (point: Point) => `${Math.round(point.x * 1000)}:${Math.round(point.z * 1000)}`
  const byStart = new Map<string, Edge[]>()
  for (const edge of edges) {
    const list = byStart.get(key(edge.a))
    if (list) list.push(edge)
    else byStart.set(key(edge.a), [edge])
  }

  const used = new Set<Edge>()
  let longest: Point[] = []
  for (const edge of edges) {
    if (used.has(edge)) continue
    used.add(edge)
    const loop: Point[] = [edge.a, edge.b]
    let cursor = edge.b
    while (key(cursor) !== key(loop[0])) {
      const next = (byStart.get(key(cursor)) ?? []).find((candidate) => !used.has(candidate))
      if (!next) break
      used.add(next)
      loop.push(next.b)
      cursor = next.b
    }
    if (loop.length >= 4) {
      const simplified = simplifyLoop(loop)
      if (simplified.length > longest.length) longest = simplified
    }
  }
  return longest
}

/** Remove points that sit in the middle of a straight run. */
function simplifyLoop(points: Point[]): Point[] {
  if (points.length < 4) return points
  const out: Point[] = []
  for (let index = 0; index < points.length; index += 1) {
    const previous = points[(index - 1 + points.length) % points.length]
    const current = points[index]
    const next = points[(index + 1) % points.length]
    const straight =
      (previous.x === current.x && current.x === next.x) ||
      (previous.z === current.z && current.z === next.z)
    if (!straight) out.push(current)
  }
  return out.length >= 3 ? out : points
}

/**
 * Streets along every lot boundary that touches the city, merged into runs so
 * one road sweeps a whole row of buildings instead of stopping at each lot.
 */
function streetsBetween(
  owner: Int32Array,
  cols: number,
  rows: number,
  edgeX: (col: number) => number,
  edgeZ: (row: number) => number,
): RoadNetwork {
  const nodes: RoadNode[] = []
  const segments: RoadSegment[] = []
  // The smallest gap between two buildings: paving this wide guarantees a road
  // in every gap, with the extra width tucked under the larger footprints.
  const lane = CELL_SIZE * (1 - MIN_BUILD * BUILDING_INSET)
  const occupied = (col: number, row: number) =>
    col >= 0 && col < cols && row >= 0 && row < rows && owner[row * cols + col] !== -1

  const node = (x: number, z: number): RoadNode => {
    const created = { x, z, isIntersection: true }
    nodes.push(created)
    return created
  }

  const add = (x1: number, z1: number, x2: number, z2: number) => {
    if (Math.hypot(x2 - x1, z2 - z1) < 0.08) return
    const from = node(x1, z1)
    const to = node(x2, z2)
    segments.push({ from: nodes.indexOf(from), to: nodes.indexOf(to), width: lane, fromNode: from, toNode: to })
  }

  // Vertical lanes: a run for every stretch of rows where either side is built.
  for (let col = 0; col <= cols; col += 1) {
    let start = -1
    for (let row = 0; row <= rows; row += 1) {
      const streets = row < rows && (occupied(col - 1, row) || occupied(col, row))
      if (streets && start < 0) start = row
      if (!streets && start >= 0) {
        add(edgeX(col), edgeZ(start), edgeX(col), edgeZ(row))
        start = -1
      }
    }
  }

  // Horizontal lanes: the same idea across the columns.
  for (let row = 0; row <= rows; row += 1) {
    let start = -1
    for (let col = 0; col <= cols; col += 1) {
      const streets = col < cols && (occupied(col, row - 1) || occupied(col, row))
      if (streets && start < 0) start = col
      if (!streets && start >= 0) {
        add(edgeX(start), edgeZ(row), edgeX(col), edgeZ(row))
        start = -1
      }
    }
  }

  return { nodes, segments }
}

/**
 * The buildings of one district. Each file gets one lot; its footprint and its
 * composite of boxes are hashed from the file path, so the same file always
 * builds the same tower and the district is a mix of shapes rather than a tray
 * of identical cubes.
 */
export function layoutBuildings(files: CityFile[], cells: Rect[]): Building[] {
  const ordered = [...files].sort((a, b) => b.lines - a.lines || b.bytes - a.bytes)
  const count = Math.min(ordered.length, cells.length)

  return ordered.slice(0, count).map((file, index) => {
    const cell = cells[index]
    const seed = hashPath(file.path)
    const height = Math.min(heightFor(file.lines) * (0.6 + unit(seed, 1) * 1.35), MAX_HEIGHT * 1.18)

    // Each building draws its own footprint from its lot, so the city reads as
    // a field of differently shaped towers instead of one repeated cube.
    const spread = 1 - MIN_BUILD
    const w = cell.w * BUILDING_INSET * (MIN_BUILD + unit(seed, 12) * spread)
    const d = cell.d * BUILDING_INSET * (MIN_BUILD + unit(seed, 13) * spread)
    const parts = shapeFor(seed, w, d, height)
    // Roof massing sits on the tallest box, so a courtyard block still has one
    // clear tower wearing the silhouette.
    let tower = parts[0]
    for (const part of parts) if (part.h > tower.h) tower = part
    const details = detailFor(seed, tower.w, tower.d, tower.h).map((detail) => ({
      ...detail,
      dx: detail.dx + tower.dx,
      dz: detail.dz + tower.dz,
    }))

    return {
      file,
      x: cell.x,
      z: cell.z,
      w,
      d,
      h: tower.h,
      color: file.color,
      seed,
      shade: -0.1 + unit(seed, 5) * 0.2,
      details,
      parts,
    }
  })
}

/**
 * Turn one lot into a composite footprint. The mix is deliberately uneven: a
 * plain slab, an L, a T, a three-sided courtyard, a cross, a podium with a
 * tower, and a pair of towers of different heights. Every box stays inside the
 * lot's bounding box, so the buildings never leak into the street.
 */
function shapeFor(seed: number, w: number, d: number, h: number): BuildingPart[] {
  const pick = unit(seed, 21)

  if (pick < 0.24) {
    return [{ dx: 0, dz: 0, w, d, h }]
  }

  if (pick < 0.4) {
    // L: a tall leg with a low wing folded across the front.
    return [
      { dx: -w * 0.18, dz: 0, w: w * 0.64, d: d * 0.94, h },
      { dx: w * 0.32, dz: d * 0.25, w: w * 0.36, d: d * 0.45, h: h * 0.45 },
    ]
  }

  if (pick < 0.52) {
    // T: a full-height stem with a lower crossbar at the street.
    return [
      { dx: 0, dz: d * 0.28, w: w * 0.94, d: d * 0.4, h: h * 0.72 },
      { dx: 0, dz: -d * 0.2, w: w * 0.44, d: d * 0.6, h },
    ]
  }

  if (pick < 0.64) {
    // U: two wings around an open courtyard, closed at the back.
    return [
      { dx: -w * 0.33, dz: -d * 0.02, w: w * 0.3, d: d * 0.9, h },
      { dx: w * 0.33, dz: -d * 0.02, w: w * 0.3, d: d * 0.9, h: h * 0.9 },
      { dx: 0, dz: d * 0.34, w: w * 0.66, d: d * 0.28, h: h * 0.8 },
    ]
  }

  if (pick < 0.74) {
    // Cross: two slabs intersecting, leaving four open corners.
    return [
      { dx: 0, dz: 0, w: w * 0.42, d: d * 0.96, h: h * 0.8 },
      { dx: 0, dz: 0, w: w * 0.94, d: d * 0.4, h: h * 0.55 },
    ]
  }

  if (pick < 0.87) {
    // Podium and tower: a wide base with a slimmer shaft pushed off centre.
    const shift = (unit(seed, 22) * 2 - 1) * 0.12
    return [
      { dx: 0, dz: 0, w, d, h: h * 0.24 },
      { dx: w * shift, dz: d * shift, w: w * 0.52, d: d * 0.52, h },
    ]
  }

  // Twins: two slim towers of different heights, like a pair of offices.
  return [
    { dx: -w * 0.26, dz: 0, w: w * 0.44, d: d * 0.9, h },
    {
      dx: w * 0.26,
      dz: 0,
      w: w * 0.44,
      d: d * 0.9,
      h: h * (0.55 + unit(seed, 23) * 0.35),
    },
  ]
}

/**
 * Roof massing: one to three stacked boxes, each hashed from the file path, so
 * every tower gets its own silhouette. A spire ends the stack; the others step
 * inward and can sit slightly off-centre like real plant rooms and setbacks.
 */
function detailFor(seed: number, w: number, d: number, h: number): BuildingDetail[] {
  const pick = unit(seed, 6)
  if (pick < 0.16) return []

  const tiers = pick < 0.5 ? 1 : pick < 0.82 ? 2 : 3
  const kinds: DetailKind[] = ['setback', 'crown', 'tank', 'spire']
  const details: BuildingDetail[] = []
  let top = 0
  let baseW = w
  let baseD = d

  for (let index = 0; index < tiers; index += 1) {
    const kind = kinds[Math.floor(unit(seed, 40 + index) * kinds.length) % kinds.length]
    const tierW = Math.max(0.05, baseW * (0.4 + unit(seed, 50 + index) * 0.4))
    const tierD = Math.max(0.05, baseD * (0.4 + unit(seed, 60 + index) * 0.4))
    const tierH = Math.max(0.1, h * (0.06 + unit(seed, 70 + index) * 0.14))
    const dx = (baseW - tierW) * (unit(seed, 80 + index) * 2 - 1) * 0.35
    const dz = (baseD - tierD) * (unit(seed, 90 + index) * 2 - 1) * 0.35

    if (kind === 'spire') {
      // A thin mast breaks the skyline; nothing stacks on top of a mast.
      details.push({
        kind,
        w: Math.max(0.05, Math.min(tierW, baseW) * 0.28),
        d: Math.max(0.05, Math.min(tierD, baseD) * 0.28),
        h: Math.max(0.35, h * (0.26 + unit(seed, 100 + index) * 0.32)),
        dx: 0,
        dz: 0,
        dy: top,
      })
      break
    }

    details.push({ kind, w: tierW, d: tierD, h: tierH, dx, dz, dy: top })
    top += tierH
    baseW = tierW
    baseD = tierD
  }

  return details
}

/** Stable FNV-1a hash: the same file path always yields the same style. */
function hashPath(path: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < path.length; index += 1) {
    hash ^= path.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** Deterministic 0..1 value for one (file, salt) pair. */
function unit(seed: number, salt: number): number {
  let value = (seed ^ Math.imul(salt + 1, 0x9e3779b1)) >>> 0
  value ^= value >>> 15
  value = Math.imul(value, 0x2c1b3c6d) >>> 0
  value ^= value >>> 12
  value = Math.imul(value, 0x297a2d39) >>> 0
  value ^= value >>> 15
  return (value >>> 0) / 4294967296
}

export function heightFor(lines: number): number {
  const normalised = Math.min(1, Math.log1p(Math.max(0, lines)) / Math.log1p(TALLEST_LINES))
  // A steep curve keeps the average block mid-rise and lets the big files tower.
  return 0.4 + Math.pow(normalised, 2.8) * MAX_HEIGHT
}
