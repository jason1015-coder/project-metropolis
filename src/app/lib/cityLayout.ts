// Pure geometry for the city: one continuous metropolis made of city blocks.
// Each repository owns a block, its files become buildings on that block, and
// the streets run between the blocks along a shared grid.

import type { CityFile, RepoSummary } from './cityData'

export interface Rect {
  x: number
  z: number
  w: number
  d: number
}

export interface Plot {
  repo: RepoSummary
  rect: Rect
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

export interface Building {
  file: CityFile
  x: number
  z: number
  w: number
  d: number
  h: number
  color: string
  /** Style seed for this file: the same file always builds the same way. */
  seed: number
  /** Small lightness shift so neighbouring facades are not identical. */
  shade: number
  details: BuildingDetail[]
}

/**
 * The frame the scene starts at, before a layout arrives. The real extent is
 * measured by `layoutCity` from the blocks it places.
 */
export const CITY_BOUNDS: Rect = { x: 0, z: 0, w: 34, d: 23 }

/** The city keeps roughly these proportions as districts are added. */
const CITY_ASPECT = CITY_BOUNDS.w / CITY_BOUNDS.d

/** The widest a street between two blocks gets; the paving is padded by it. */
export const ROAD_WIDTH = 0.9

/**
 * Every building stands on exactly the same base area. A block's lots stretch
 * with its shape instead of staying square, so a district still fills its whole
 * plot and the city stays one connected street wall like the first version.
 */
const CELL_SIZE = 0.62
/** The share of a block left standing after the street allowance is taken. */
const BLOCK_SCALE = 0.88
/** The share of each lot a building covers, leaving the little lanes. */
const BUILDING_INSET = 0.72
/**
 * Buildings shrink inside their lot by a random factor in [MIN_BUILD, 1]. The
 * street grid is sized for the smallest of those, so every gap between two
 * buildings is paved road no matter how the footprints land.
 */
const MIN_BUILD = 0.78
/** The base every file stands on: identical across the whole map. */
export const BASE_AREA = CELL_SIZE * BUILDING_INSET * (CELL_SIZE * BUILDING_INSET)
const CELL_AREA = CELL_SIZE * CELL_SIZE
/** Lines of code that reach full height. Bigger files are clamped, not scaled. */
const TALLEST_LINES = 900
/** Tall enough to read as a downtown canyon, low enough to keep roofs chunky. */
const MAX_HEIGHT = 6.8
/**
 * A district keeps its biggest files as buildings. Without a ceiling the largest
 * repositories would make one district many times the size of the rest.
 */
const MAX_BUILDINGS = 300

export interface RoadNode {
  x: number
  z: number
  isIntersection: boolean
}

export interface RoadSegment {
  from: number
  to: number
  /** How wide the street is: the gap the two blocks leave between them. */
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
  /** The measured extent of the placed blocks, centred on the origin. */
  bounds: Rect
}

/** One district block, sized to the lots its files need. */
interface BlockPlan {
  repo: RepoSummary
  /** Files that become buildings, after the district ceiling. */
  count: number
  cols: number
  rows: number
  /** Ground the block and its streets take, in world area. */
  area: number
}

/**
 * Lay the repositories out as blocks of one continuous city. Blocks are packed
 * by the ground their files need, so every block touches its neighbours and the
 * city reads as one model instead of a tray of separate models.
 */
export function layoutCity(repos: RepoSummary[]): CityPlan {
  if (repos.length === 0) {
    return { plots: [], roadNetwork: { nodes: [], segments: [] }, bounds: { ...CITY_BOUNDS } }
  }

  const blocks: BlockPlan[] = repos
    .map((repo) => {
      const count = Math.max(1, Math.min(repo.fileCount ?? 1, MAX_BUILDINGS))
      const { cols, rows } = gridShape(count)
      return {
        repo,
        count,
        cols,
        rows,
        area: (cols * rows * CELL_AREA) / (BLOCK_SCALE * BLOCK_SCALE),
      }
    })
    .sort((a, b) => b.area - a.area || a.repo.name.localeCompare(b.repo.name))

  const total = blocks.reduce((sum, block) => sum + block.area, 0)
  const width = Math.sqrt(total * CITY_ASPECT)
  const bounds: Rect = { x: 0, z: 0, w: width, d: total / width }

  // The blocks tile the city: the treemap leaves no lot empty and no block
  // floating in a plaza, so the streets stay continuous from edge to edge.
  const placed = treemap(
    blocks.map((block) => block.area),
    bounds,
  )

  const plots = blocks.map((block, index) => ({
    repo: block.repo,
    rect: {
      x: placed[index].x,
      z: placed[index].z,
      w: placed[index].w * BLOCK_SCALE,
      d: placed[index].d * BLOCK_SCALE,
    },
    index,
  }))

  return { plots, roadNetwork: streetsBetween(plots), bounds }
}

/**
 * The columns and rows a district's files need. The pair closest to square
 * wins, but a shape that divides the files exactly is worth more: an empty lot
 * inside a block would read as a hole in the city.
 */
function gridShape(count: number): { cols: number; rows: number } {
  let best = { cols: Math.max(1, Math.ceil(Math.sqrt(count))), rows: 0, score: Infinity }
  const target = Math.sqrt(count)

  for (let cols = 1; cols <= count; cols += 1) {
    const rows = Math.ceil(count / cols)
    const aspect = Math.max(cols / rows, rows / cols)
    if (aspect > 2.4) continue
    const empty = cols * rows - count
    const score = empty * 4 + Math.abs(cols - target) / target
    if (score < best.score) best = { cols, rows, score }
  }

  return { cols: best.cols, rows: Math.max(1, best.rows) }
}

/**
 * Lay areas out inside a rectangle with the squarified treemap method: every
 * block gets the ground its files need and the rectangles stay as close to
 * square as their counts allow, so no area is left over between blocks.
 */
function treemap(areas: number[], rect: Rect): Rect[] {
  const placed: Rect[] = []
  let x = rect.x - rect.w / 2
  let z = rect.z - rect.d / 2
  let w = rect.w
  let d = rect.d
  let index = 0

  while (index < areas.length) {
    const vertical = w >= d
    const side = vertical ? d : w
    const row: number[] = []
    let rowArea = 0

    // Grow the row while it keeps the blocks squarer than adding one more.
    while (index + row.length < areas.length) {
      const area = areas[index + row.length]
      if (row.length === 0) {
        row.push(area)
        rowArea += area
        continue
      }
      if (worst(row, side) < worst([...row, area], side)) break
      row.push(area)
      rowArea += area
    }

    const thickness = rowArea / side
    if (vertical) {
      let cursor = z
      for (const area of row) {
        const depth = area / thickness
        placed.push({ x: x + thickness / 2, z: cursor + depth / 2, w: thickness, d: depth })
        cursor += depth
      }
      x += thickness
      w -= thickness
    } else {
      let cursor = x
      for (const area of row) {
        const width = area / thickness
        placed.push({ x: cursor + width / 2, z: z + thickness / 2, w: width, d: thickness })
        cursor += width
      }
      z += thickness
      d -= thickness
    }

    index += row.length
  }

  return placed
}

/** Squarified treemap's aspect-ratio score: lower is better. */
function worst(row: number[], side: number): number {
  let sum = 0
  let largest = 0
  let smallest = Infinity
  for (const area of row) {
    sum += area
    largest = Math.max(largest, area)
    smallest = Math.min(smallest, area)
  }
  if (sum <= 0 || side <= 0) return Infinity
  return Math.max((side * side * largest) / (sum * sum), (sum * sum) / (side * side * smallest))
}

/**
 * The streets between the blocks: wherever two plots face each other, the gap
 * between them becomes a road. Because the blocks tile the city, every street
 * is a real gap, wide around the big districts and narrow between the small.
 */
function streetsBetween(plots: Plot[]): RoadNetwork {
  const nodes: RoadNode[] = []
  const segments: RoadSegment[] = []
  // Only blocks that actually face each other across the street allowance are
  // joined; blocks on opposite sides of the city are not one long road.
  const MAX_STREET = 2

  const node = (x: number, z: number): RoadNode => {
    const created = { x, z, isIntersection: true }
    nodes.push(created)
    return created
  }

  const add = (i: number, j: number, fromNode: RoadNode, toNode: RoadNode, width: number, corridor: Rect) => {
    if (width <= 0.02) return
    // A street may not cut through a third block: if another plot sits in the
    // corridor between these two, they are not neighbours after all.
    for (let k = 0; k < plots.length; k += 1) {
      if (k === i || k === j) continue
      const other = plots[k].rect
      const overlapX = Math.min(corridor.x + corridor.w / 2, other.x + other.w / 2) - Math.max(corridor.x - corridor.w / 2, other.x - other.w / 2)
      const overlapZ = Math.min(corridor.z + corridor.d / 2, other.z + other.d / 2) - Math.max(corridor.z - corridor.d / 2, other.z - other.d / 2)
      if (overlapX > 0.01 && overlapZ > 0.01) return
    }
    segments.push({ from: nodes.indexOf(fromNode), to: nodes.indexOf(toNode), width, fromNode, toNode })
  }

  for (let i = 0; i < plots.length; i += 1) {
    for (let j = i + 1; j < plots.length; j += 1) {
      const a = plots[i].rect
      const b = plots[j].rect

      const overlapZ = Math.min(a.z + a.d / 2, b.z + b.d / 2) - Math.max(a.z - a.d / 2, b.z - b.d / 2)
      const overlapX = Math.min(a.x + a.w / 2, b.x + b.w / 2) - Math.max(a.x - a.w / 2, b.x - b.w / 2)

      if (overlapZ > 0.02) {
        const left = a.x <= b.x ? a : b
        const right = a.x <= b.x ? b : a
        const gap = right.x - right.w / 2 - (left.x + left.w / 2)
        if (gap > 0.02 && gap < MAX_STREET) {
          const x = (left.x + left.w / 2 + (right.x - right.w / 2)) / 2
          const from = Math.max(a.z - a.d / 2, b.z - b.d / 2)
          const to = Math.min(a.z + a.d / 2, b.z + b.d / 2)
          add(i, j, node(x, from), node(x, to), gap, { x, z: (from + to) / 2, w: gap, d: to - from })
        }
      }

      if (overlapX > 0.02) {
        const near = a.z <= b.z ? a : b
        const far = a.z <= b.z ? b : a
        const gap = far.z - far.d / 2 - (near.z + near.d / 2)
        if (gap > 0.02 && gap < MAX_STREET) {
          const z = (near.z + near.d / 2 + (far.z - far.d / 2)) / 2
          const from = Math.max(a.x - a.w / 2, b.x - b.w / 2)
          const to = Math.min(a.x + a.w / 2, b.x + b.w / 2)
          add(i, j, node(from, z), node(to, z), gap, { x: (from + to) / 2, z, w: to - from, d: gap })
        }
      }
    }
  }

  return { nodes, segments }
}

interface DistrictGrid {
  cols: number
  rows: number
  x: number
  z: number
  /** One lot: the block divided by its columns and rows. */
  cellW: number
  cellD: number
}

/** The lot grid of one district, filling the block it was given. */
function districtGrid(files: CityFile[], district: Rect): DistrictGrid | null {
  const count = Math.min(files.length, MAX_BUILDINGS)
  if (count === 0) return null
  const { cols, rows } = gridShape(count)
  return {
    cols,
    rows,
    x: district.x,
    z: district.z,
    cellW: district.w / cols,
    cellD: district.d / rows,
  }
}

/**
 * The little roads inside one district: a lane in every gap between two lots,
 * so each file's building is separated from its neighbours by street.
 */
export function layoutLanes(files: CityFile[], district: Rect): Rect[] {
  const grid = districtGrid(files, district)
  if (!grid) return []

  const lanes: Rect[] = []
  // The lane reaches all the way to the smallest possible building edge, so a
  // road runs between every pair of buildings (the overlap with larger
  // buildings is hidden underneath them).
  const laneW = grid.cellW * (1 - MIN_BUILD * BUILDING_INSET)
  const laneD = grid.cellD * (1 - MIN_BUILD * BUILDING_INSET)
  const left = grid.x - district.w / 2
  const top = grid.z - district.d / 2

  // Include the perimeter, so the outermost buildings have a street on their
  // outside edge too and neighbouring districts meet across pavement.
  for (let col = 0; col <= grid.cols; col += 1) {
    lanes.push({ x: left + grid.cellW * col, z: grid.z, w: laneW, d: district.d })
  }
  for (let row = 0; row <= grid.rows; row += 1) {
    lanes.push({ x: grid.x, z: top + grid.cellD * row, w: district.w, d: laneD })
  }
  return lanes
}

export function layoutBuildings(files: CityFile[], district: Rect): Building[] {
  const grid = districtGrid(files, district)
  if (!grid) return []

  const left = grid.x - district.w / 2
  const top = grid.z - district.d / 2

  // A district's lots fill whole rows; the last row holds the remainder, so a
  // block never leaves an empty hole in its middle. Street frontage first: a
  // block lines its own roads before the middle is filled in.
  const count = Math.min(files.length, MAX_BUILDINGS)
  const filledRows = Math.floor(count / grid.cols)
  const lastRowCells = count - filledRows * grid.cols
  const cells: { x: number; z: number; edge: number }[] = []

  for (let row = 0; row < grid.rows; row += 1) {
    const rowCells = row < filledRows ? grid.cols : row === filledRows ? lastRowCells : 0
    for (let col = 0; col < rowCells; col += 1) {
      cells.push({
        x: left + grid.cellW * (col + 0.5),
        z: top + grid.cellD * (row + 0.5),
        edge: Math.min(col, grid.cols - 1 - col, row, grid.rows - 1 - row),
      })
    }
  }
  cells.sort((a, b) => a.edge - b.edge)

  const ordered = [...files].sort((a, b) => b.lines - a.lines || b.bytes - a.bytes)

  return ordered.slice(0, Math.min(ordered.length, cells.length)).map((file, index) => {
    const lot = cells[index]
    // Style is hashed from the file path, so it survives reloads and deploys.
    const seed = hashPath(file.path)
    // Most of the block is mid-rise and a handful of files break the skyline,
    // the way a downtown does.
    const height = Math.min(heightFor(file.lines) * (0.6 + unit(seed, 1) * 1.35), MAX_HEIGHT * 1.18)

    // Each building draws its own footprint from its lot, so the city reads as
    // a field of differently shaped towers instead of one repeated cube.
    const spread = 1 - MIN_BUILD
    const footprintW = grid.cellW * BUILDING_INSET * (MIN_BUILD + unit(seed, 12) * spread)
    const footprintD = grid.cellD * BUILDING_INSET * (MIN_BUILD + unit(seed, 13) * spread)

    return {
      file,
      x: lot.x,
      z: lot.z,
      w: footprintW,
      d: footprintD,
      h: height,
      color: file.color,
      seed,
      shade: -0.1 + unit(seed, 5) * 0.2,
      details: detailFor(seed, footprintW, footprintD, height),
    }
  })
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
