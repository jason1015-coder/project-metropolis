// The city itself: one continuous model. Every repository is a district, every
// file an instanced building, and all buildings live in one pair of instanced
// meshes over a single paved ground. Districts are marked by glowing floating
// boundaries instead of raised plates, so nothing reads as a separate model.

import * as THREE from 'three'

import {
  CITY_BOUNDS,
  layoutBuildings,
  layoutCity,
  ROAD_WIDTH,
  type Building,
  type Edge,
  type Plot,
  type Rect,
  type RoadNetwork,
} from '../../lib/cityLayout'
import {
  fileUrl,
  type CityFile,
  type CityLayout,
  type DistrictData,
  type RepoSummary,
} from '../../lib/cityData'
import { basename, dirnameOf, extensionOf, resolveImport } from '../../lib/fileLinks'
import { createTamagotchi, type PetMood, type Tamagotchi } from './tamagotchi'
import { makeContactShadow, makeDistrictLabel, makeGlowTexture } from './textures'

const GROUND_Y = 0
/** Building bases sit on the pavement, not on a per-district plinth. */
const BUILDING_BASE = 0.008
/** Where a district boundary floats before its buildings are known. */
const BOUNDARY_Y = 0.9
/** Fog density for the base footprint; thinner as the city grows outward. */
const BASE_FOG_DENSITY = 0.014

const ZOOM_MIN = 16
const ZOOM_MAX = 68

/** District light colours: the glow that maps a district's floating boundary. */
const ACCENTS = ['#63b3ff', '#7fe3c4', '#ffcf7a', '#c9a7ff', '#ff9d7a', '#9fb7ff', '#8ef0dd']

/**
 * The line map: one colour per kind of relationship, so a hovered building's
 * connections to the rest of the metropolis read at a glance.
 */
const RELATIONS: Record<RelationKind, { label: string; color: string }> = {
  uses: { label: 'imports', color: '#7dffb0' },
  usedBy: { label: 'used by', color: '#ff8fb1' },
  type: { label: 'same type', color: '#6ee7ff' },
  name: { label: 'same name', color: '#ffe066' },
  district: { label: 'same district', color: '#b79bff' },
}

export interface FileLink {
  label: string
  meta: string
  url: string
}

/** Files related to the hovered one, each with the colour of its lines in the city. */
export type RelationKind = 'uses' | 'usedBy' | 'type' | 'name' | 'district'

export interface LinkGroup {
  kind: RelationKind
  label: string
  /** The colour this relationship's lines are drawn in. */
  color: string
  /** Files with this relationship: one line is drawn for every one of them. */
  total: number
  links: FileLink[]
}

/** One arm of the line map before it is turned into hover-card links. */
interface RelationGroup {
  kind: RelationKind
  label: string
  color: string
  total: number
  entries: FileEntry[]
}

export interface HoverPayload {
  kind: 'file' | 'repo'
  title: string
  subtitle: string
  lines: number
  bytes: number
  files?: number
  shown?: number
  stars?: number
  language?: string
  color?: string
  /** Account or organisation that owns the repository. */
  owner?: string
  url: string
  hint: string
  links?: LinkGroup[]
}

export interface HoverEvent {
  payload: HoverPayload
  x: number
  y: number
}

export interface CityStats {
  districts: number
  /** Every building the layout plans, whether or not it is currently drawn. */
  buildings: number
  /** Districts currently built and drawn inside the render distance. */
  rendered: number
  lines: number
  bytes: number
  roads: number
}

export interface CityCallbacks {
  onHover: (event: HoverEvent | null) => void
  onStats: (stats: CityStats) => void
  /** First-person travel position, for the minimap. Null once travel ends. */
  onTravel?: (state: TravelState | null) => void
}

/** One district on the travel minimap. */
export interface TravelDistrict {
  name: string
  owner: string
  x: number
  z: number
  w: number
  d: number
  /** The district's real border, so the minimap shows its shape, not a box. */
  outline: { x: number; z: number }[]
  accent: string
}

export interface TravelState {
  x: number
  z: number
  /** Heading in radians: 0 faces +z, PI faces -z. */
  yaw: number
  bounds: Rect
  districts: TravelDistrict[]
  /** owner/name of the district the walker stands in, if any. */
  nearby: string
}

interface FileEntry {
  node: DistrictNode
  file: CityFile
}

interface CityBuilding extends FileEntry {
  building: Building
}

interface DistrictNode {
  repo: RepoSummary
  plot: Plot
  data: DistrictData | null
  files: CityFile[]
  /** Every surveyed file in this district, by path, for resolving imports. */
  byPath: Map<string, CityFile>
  layout: Building[]
  label: THREE.Mesh
  labelTexture: THREE.CanvasTexture
  boundary: THREE.Group
  boundaryMaterial: THREE.MeshBasicMaterial
  edgeMaterial: THREE.MeshBasicMaterial
  /** Height the boundary hovers at: just above the district's own rooftops. */
  boundaryBase: number
  /** 0..1 fade, so a district is only marked while one of its files is hovered. */
  glow: number
  /** Built lazily, the first time the district comes within render distance. */
  buildingMesh: THREE.InstancedMesh | null
  detailMesh: THREE.InstancedMesh | null
  pickList: CityBuilding[]
  built: boolean
  pick: THREE.Mesh
  accent: string
  phase: number
}

export class CityScene {
  private readonly container: HTMLElement
  private readonly callbacks: CityCallbacks
  private readonly renderer: THREE.WebGLRenderer
  private readonly scene = new THREE.Scene()
  private readonly camera: THREE.PerspectiveCamera
  private readonly mapCamera: THREE.OrthographicCamera
  private readonly fog = new THREE.FogExp2(0x0a0c0b, BASE_FOG_DENSITY)
  /** The current footprint: it grows with the district count on every layout. */
  private bounds: Rect = { ...CITY_BOUNDS }
  private keyLight!: THREE.DirectionalLight
  private groundMesh!: THREE.Mesh
  private pavingMesh: THREE.InstancedMesh | null = null
  private glowMesh!: THREE.Mesh
  private petShadow!: THREE.Mesh
  private maxDistance = ZOOM_MAX
  private readonly mapTarget = new THREE.Vector2(0, 0)
  private mapMode = false
  private mapZoom = 1
  private mapHalfW = 20
  private readonly clock = new THREE.Clock()
  private readonly raycaster = new THREE.Raycaster()
  private readonly pointer = new THREE.Vector2(0, 0)
  private readonly pointerPx = { x: 0, y: 0 }
  private readonly nodes = new Map<string, DistrictNode>()
  private readonly roadMeshes: THREE.Mesh[] = []
  private readonly byName = new Map<string, FileEntry[]>()
  private readonly byExtension = new Map<string, FileEntry[]>()
  /** Importers of each file, keyed by `repo:path`: the "used by" half of the map. */
  private readonly byImporter = new Map<string, FileEntry[]>()
  /** Every modelled building, so a relationship can find its exact rooftop. */
  private readonly buildings = new Map<string, CityBuilding>()
  private readonly linkGroup = new THREE.Group()
  private readonly linkLayers: { lines: THREE.LineSegments; points: THREE.Points }[] = []
  private linkFade = 0
  private linkTarget = 0
  private roadMarks: THREE.InstancedMesh | null = null
  private roadCount = 0
  private rise = 1
  /**
   * Render distance, in world units: only districts within this radius of the
   * camera's focus are built and drawn, and districts beyond the unload radius
   * give their meshes back. A growing city therefore stays as cheap to draw as
   * a small one.
   */
  private renderDistance = 70
  private unloadDistance = 112
  private renderedDistricts = 0
  /** First-person walk state. */
  private travelMode = false
  private travelYaw = Math.PI
  private travelPitch = -0.04
  private readonly player = new THREE.Vector3(0, 0, 0)
  private travelEmit = 0
  private readonly markers: TravelDistrict[] = []
  /** Every building footprint, for first-person collision. */
  private readonly colliders: Rect[] = []
  private readonly highlight: THREE.LineSegments
  private readonly pet: Tamagotchi
  private readonly observer: ResizeObserver
  private readonly reducedMotion: boolean
  private raf = 0
  private disposed = false
  private hovered: DistrictNode | null = null
  private hoveredFile: CityFile | null = null
  private hoverKey = ''
  private hoverPinned = false
  private hoverTimer = 0
  private pointerInside = false
  private dragging = false
  private dragDistance = 0
  private lastPointer = { x: 0, y: 0 }
  private lastInput = 0
  private readonly pressed = new Set<string>()
  private yaw = 0.62
  private pitch = 0.42
  private distance = 30
  private readonly target = new THREE.Vector3(0, 1.9, 0)
  private frame = 0

  constructor(container: HTMLElement, callbacks: CityCallbacks) {
    this.container = container
    this.callbacks = callbacks
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75))
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
    this.renderer.shadowMap.autoUpdate = false
    this.renderer.shadowMap.needsUpdate = true
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.16
    this.renderer.domElement.style.display = 'block'
    this.renderer.domElement.style.width = '100%'
    this.renderer.domElement.style.height = '100%'
    container.appendChild(this.renderer.domElement)

    this.scene.fog = this.fog

    this.camera = new THREE.PerspectiveCamera(40, 1, 0.5, 240)
    this.camera.position.set(17, 20, 18)

    // 2D map mode: straight down, no perspective, so blocks read as a plan.
    this.mapCamera = new THREE.OrthographicCamera(-20, 20, 20, -20, 0.1, 400)
    this.mapCamera.position.set(0, 140, 0.001)
    this.mapCamera.up.set(0, 0, -1)
    this.mapCamera.lookAt(0, 0, 0)

    this.buildGround()
    this.buildLights()

    const highlightGeometry = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1))
    const highlightMaterial = new THREE.LineBasicMaterial({ color: '#ffe94a', transparent: true, opacity: 0.95 })
    this.highlight = new THREE.LineSegments(highlightGeometry, highlightMaterial)
    this.highlight.visible = false
    this.scene.add(this.highlight)

    this.pet = createTamagotchi()
    this.pet.group.scale.setScalar(1.6)
    this.scene.add(this.pet.group)
    this.fitCityExtent()

    // The line map floats over the city, so a hovered building's relationships
    // stay legible even when the arcs pass behind taller towers.
    this.linkGroup.visible = false
    this.scene.add(this.linkGroup)

    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(container)
    this.resize()
    this.attach()
    this.updateCamera()
    this.tick()
  }

  /**
   * Lay the metropolis out: one grid of districts on a shared pavement. The
   * buildings themselves are then built lazily, district by district, as they
   * come within render distance.
   */
  setLayout(layout: CityLayout): void {
    this.clearCity()

    // One plot per project, sized to that district's own files, so the city
    // extends outward whenever a project is added rather than packing the
    // blocks already there tighter into a fixed tray.
    const { plots, roadNetwork, bounds } = layoutCity(layout.repos)
    this.bounds = bounds
    this.fitCityExtent()
    this.maxDistance = Math.max(ZOOM_MAX, this.fitDistance() * 1.6)
    this.distance = this.fitDistance()
    this.target.set(0, 1.9, 0)
    this.fog.density = BASE_FOG_DENSITY * Math.min(1, Math.sqrt(13 / Math.max(1, layout.repos.length)))

    // Render distance follows the city: a compact city shows every district,
    // while a very large one only keeps the districts near the camera built.
    this.renderDistance = Math.min(90, Math.max(45, this.fitDistance() * 0.38))
    this.unloadDistance = this.renderDistance * 1.6
    this.markers.length = 0
    for (const plot of plots) {
      this.markers.push({
        name: plot.repo.name,
        owner: plot.repo.owner ?? '',
        x: plot.rect.x,
        z: plot.rect.z,
        w: plot.rect.w,
        d: plot.rect.d,
        outline: plot.outline,
        accent: accentFor(plot.repo.name),
      })
    }

    for (const plot of plots) this.addNode(plot)
    this.rebuildPaving(plots)
    this.buildRoads(roadNetwork)

    for (const district of layout.districts) this.applyDistrict(district)

    // Collect every building footprint once, so first-person travel can keep
    // the walker out of the buildings without walking the district tree.
    this.colliders.length = 0
    for (const node of this.nodes.values()) {
      for (const building of node.layout) {
        // A building can be several boxes pushed together, so every box is its
        // own collider and the walker follows the real, stepped facade.
        for (const part of building.parts) {
          this.colliders.push({
            x: building.x + part.dx,
            z: building.z + part.dz,
            w: part.w,
            d: part.d,
          })
        }
      }
    }

    this.buildLinkIndex()
    this.rebuildCity()

    if (this.travelMode) {
      // The city changed under the walker: put them back at the south entrance.
      this.placeAtEntrance()
      this.travelYaw = Math.PI
      this.emitTravel(true)
    }

    this.renderer.shadowMap.needsUpdate = true
    this.emitStats()
  }

  setPet(state: { mood: PetMood; headline: string; detail: string; progress: number }): void {
    this.pet.setState(state)
  }

  /** Keep a hovered building alive while the pointer is on the hover card. */
  pinHover(pinned: boolean): void {
    this.hoverPinned = pinned
    if (pinned) {
      window.clearTimeout(this.hoverTimer)
      this.hoverTimer = 0
      return
    }
    this.clearHover()
  }

  /** Swap the walking camera for a flat plan view, and back. */
  setMapMode(on: boolean): void {
    if (on && this.travelMode) {
      this.travelMode = false
      this.callbacks.onTravel?.(null)
    }
    if (this.mapMode === on) return
    this.mapMode = on
    this.scene.fog = on ? null : this.fog
    // Long shadows thrown from the side read as smears on a plan view.
    this.renderer.shadowMap.enabled = !on
    this.renderer.shadowMap.needsUpdate = true
    // The pet is a little standing character; on a plan it is just a blob.
    this.pet.group.visible = !on
    this.pressed.clear()
    this.hoverPinned = false
    this.clearHover()
    this.mapTarget.set(0, 0)
    this.mapZoom = 1
    this.resize()
    this.lastInput = performance.now()
  }

  /** Step the camera down to street level and walk the city in first person. */
  setTravelMode(on: boolean): void {
    if (this.travelMode === on) return

    if (on && this.mapMode) {
      this.mapMode = false
      this.scene.fog = this.fog
      this.renderer.shadowMap.enabled = true
      this.pet.group.visible = true
      this.resize()
    }

    this.travelMode = on
    this.pressed.clear()
    this.hoverPinned = false
    this.clearHover()
    this.lastInput = performance.now()

    if (on) {
      // Arrive at the south edge of the city, facing the skyline.
      this.placeAtEntrance()
      this.travelYaw = Math.PI
      this.travelPitch = -0.04
      this.updateVisibility(true)
    }

    this.renderer.shadowMap.needsUpdate = true
    this.emitTravel(true)
  }

  /** Tell the page where the walker is, for the minimap. */
  private emitTravel(force = false): void {
    const emit = this.callbacks.onTravel
    if (!emit) return
    if (!this.travelMode) {
      if (force) emit(null)
      return
    }
    const now = performance.now()
    if (!force && now - this.travelEmit < 90) return
    this.travelEmit = now

    let nearby = ''
    for (const marker of this.markers) {
      if (
        Math.abs(this.player.x - marker.x) <= marker.w / 2 &&
        Math.abs(this.player.z - marker.z) <= marker.d / 2
      ) {
        nearby = marker.owner ? `${marker.owner}/${marker.name}` : marker.name
        break
      }
    }

    emit({
      x: this.player.x,
      z: this.player.z,
      yaw: this.travelYaw,
      bounds: { ...this.bounds },
      districts: this.markers,
      nearby,
    })
  }

  private get view(): THREE.Camera {
    return this.mapMode ? this.mapCamera : this.camera
  }

  dispose(): void {
    this.disposed = true
    cancelAnimationFrame(this.raf)
    window.clearTimeout(this.hoverTimer)
    this.detach()
    this.observer.disconnect()
    this.pet.dispose()
    this.disposeLinks()
    this.scene.traverse((object) => {
      if (object instanceof THREE.Mesh || object instanceof THREE.LineSegments) {
        object.geometry.dispose()
        const materials = Array.isArray(object.material) ? object.material : [object.material]
        for (const material of materials) {
          const map = (material as THREE.MeshStandardMaterial).map
          if (map) map.dispose()
          material.dispose()
        }
      }
    })
    this.nodes.clear()
    this.renderer.dispose()
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement)
    }
  }

  private buildGround(): void {
    // The pavements are unit planes scaled to the current footprint, so they
    // can follow the city as it grows instead of being cut to a fixed size.

    // The city stands straight on the page background: one ground plane, no tray.
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshStandardMaterial({ color: '#171c21', roughness: 0.96, metalness: 0 }),
    )
    ground.rotation.x = -Math.PI / 2
    ground.position.y = GROUND_Y
    ground.receiveShadow = true
    this.scene.add(ground)
    this.groundMesh = ground

    const glow = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        map: makeGlowTexture(),
        color: '#9fb6d6',
        transparent: true,
        opacity: 0.2,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    )
    glow.rotation.x = -Math.PI / 2
    glow.position.set(0, GROUND_Y + 0.004, 0)
    this.scene.add(glow)
    this.glowMesh = glow

    const petShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(4.2, 3.2),
      new THREE.MeshBasicMaterial({
        map: makeContactShadow(),
        transparent: true,
        depthWrite: false,
        opacity: 0.85,
      }),
    )
    petShadow.rotation.x = -Math.PI / 2
    petShadow.position.set(0, GROUND_Y + 0.008, 0)
    this.scene.add(petShadow)
    this.petShadow = petShadow
  }

  /**
   * Size everything that is not a building to the current footprint: the
   * pavement, the shadow reach, the fog and the pet at the city's edge. Called
   * on construction and again whenever a bigger city arrives.
   */
  private fitCityExtent(): void {
    const { x, z, w, d } = this.bounds

    const groundSpan = Math.max(240, Math.max(w, d) * 3)
    this.groundMesh.scale.set(groundSpan, groundSpan, 1)

    this.glowMesh.scale.set(w * 1.9, d * 2.1, 1)
    this.glowMesh.position.set(x, GROUND_Y + 0.004, z)

    // The pet waits just off the south edge, near the front-left corner.
    this.pet.group.position.set(x - w / 2 + 9, GROUND_Y, z + d / 2 + 2.4)
    this.petShadow.position.set(this.pet.group.position.x, GROUND_Y + 0.008, this.pet.group.position.z)

    // The key light's shadow camera has to cover the whole city, or the outer
    // districts lose their shadows as it grows.
    const reach = Math.max(27, Math.max(w, d) * 0.8 + 6)
    const shadowCamera = this.keyLight.shadow.camera
    shadowCamera.left = -reach
    shadowCamera.right = reach
    shadowCamera.top = reach
    shadowCamera.bottom = -reach
    shadowCamera.far = 90 + reach
    shadowCamera.updateProjectionMatrix()
    this.renderer.shadowMap.needsUpdate = true
  }

  /** The camera distance that frames the whole metropolis. */
  private fitDistance(): number {
    return Math.max(30, Math.hypot(this.bounds.w, this.bounds.d) * 0.73)
  }

  private buildLights(): void {
    // Overcast city light: a cool sky, a white key and no warm cast, so the
    // concrete reads as clay-grey rather than sepia.
    this.scene.add(new THREE.HemisphereLight(0xeaf2ff, 0x39414a, 1.3))

    const key = new THREE.DirectionalLight(0xffffff, 2.3)
    this.keyLight = key
    key.position.set(18, 32, 14)
    key.castShadow = true
    key.shadow.mapSize.set(2048, 2048)
    key.shadow.camera.left = -27
    key.shadow.camera.right = 27
    key.shadow.camera.top = 27
    key.shadow.camera.bottom = -27
    key.shadow.camera.near = 1
    key.shadow.camera.far = 90
    key.shadow.bias = -0.0004
    key.shadow.normalBias = 0.02
    this.scene.add(key)

    const rim = new THREE.DirectionalLight(0xa8c8ff, 0.72)
    rim.position.set(-12, 8, -10)
    this.scene.add(rim)
  }

  private clearCity(): void {
    for (const node of this.nodes.values()) this.removeNode(node)
    this.nodes.clear()
    this.hovered = null
    this.hoveredFile = null
    this.hoverKey = ''
    this.byName.clear()
    this.byExtension.clear()
    this.byImporter.clear()
    this.buildings.clear()
    this.linkTarget = 0
    this.disposeLinks()

    for (const mesh of this.roadMeshes) {
      mesh.geometry.dispose()
      ;(mesh.material as THREE.Material).dispose()
      mesh.removeFromParent()
    }
    this.roadMeshes.length = 0
    if (this.roadMarks) {
      this.roadMarks.geometry.dispose()
      ;(this.roadMarks.material as THREE.Material).dispose()
      this.roadMarks.removeFromParent()
      this.roadMarks = null
    }
    this.roadCount = 0

    this.disposeCityMeshes()
    this.disposePaving()
    this.highlight.visible = false
  }

  private buildRoads(roadNetwork: RoadNetwork): void {
    const roadMaterial = new THREE.MeshStandardMaterial({ color: '#39424d', roughness: 0.94, metalness: 0.02 })
    const roadGeometry = new THREE.PlaneGeometry(1, 1)
    roadGeometry.rotateX(-Math.PI / 2)

    const marks: THREE.Matrix4[] = []
    const dummy = new THREE.Object3D()

    for (const segment of roadNetwork.segments) {
      const from = roadNetwork.nodes[segment.from]
      const to = roadNetwork.nodes[segment.to]
      const dx = to.x - from.x
      const dz = to.z - from.z
      const length = Math.hypot(dx, dz)
      if (length < 0.01) continue

      const angle = Math.atan2(dx, dz)
      // Streets follow the gap the blocks leave between them, so they never
      // run under a building.
      const width = Math.max(0.06, segment.width)
      const mesh = new THREE.Mesh(roadGeometry, roadMaterial)
      // Reach into each junction so the grid reads as one continuous surface.
      mesh.scale.set(width, 1, length + width)
      mesh.position.set((from.x + to.x) / 2, GROUND_Y + 0.02, (from.z + to.z) / 2)
      mesh.rotation.y = angle
      mesh.receiveShadow = true
      this.scene.add(mesh)
      this.roadMeshes.push(mesh)

      for (let travelled = 0.6; travelled < length; travelled += 1.15) {
        const t = travelled / length
        dummy.position.set(from.x + dx * t, GROUND_Y + 0.031, from.z + dz * t)
        dummy.rotation.set(0, angle, 0)
        dummy.scale.setScalar(Math.min(1, width / ROAD_WIDTH))
        dummy.updateMatrix()
        marks.push(dummy.matrix.clone())
      }
    }

    if (marks.length > 0) {
      const markGeometry = new THREE.PlaneGeometry(0.075, 0.5)
      markGeometry.rotateX(-Math.PI / 2)
      const markMaterial = new THREE.MeshBasicMaterial({ color: '#c8cdb6', transparent: true, opacity: 0.42 })
      const markMesh = new THREE.InstancedMesh(markGeometry, markMaterial, marks.length)
      marks.forEach((matrix, index) => markMesh.setMatrixAt(index, matrix))
      markMesh.instanceMatrix.needsUpdate = true
      this.scene.add(markMesh)
      this.roadMarks = markMesh
    }

    this.roadCount = roadNetwork.segments.length
  }

  private addNode(plot: Plot): void {
    const { rect, repo, index } = plot
    const accent = accentFor(repo.name)

    // The district's map: a glowing band of light floating above that district's
    // own rooftops, so the boundary reads as a hovering outline rather than as a
    // plinth the buildings stand on.
    const boundary = new THREE.Group()
    boundary.position.set(0, BOUNDARY_Y, 0)
    // Unmarked until the cursor lands on one of this district's buildings.
    boundary.visible = false

    const boundaryMaterial = new THREE.MeshBasicMaterial({
      color: accent,
      transparent: true,
      opacity: 0.5,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    })
    const edgeMaterial = new THREE.MeshBasicMaterial({
      color: accent,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    })
    // Follow every exposed lot edge, so a district's floating frame traces its
    // real, ragged outline instead of a rectangle around it.
    boundary.add(boundaryFrame(plot.edges, 0.3, boundaryMaterial, edgeMaterial))

    this.scene.add(boundary)

    // An invisible disc over the district, so hovering empty ground still names
    // the repository that owns it.
    const pick = new THREE.Mesh(
      new THREE.PlaneGeometry(Math.max(0.2, rect.w), Math.max(0.2, rect.d)),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }),
    )
    pick.rotation.x = -Math.PI / 2
    pick.position.set(rect.x, GROUND_Y + 0.012, rect.z)
    this.scene.add(pick)

    const labelTexture = makeDistrictLabel(
      repo.name,
      `${repo.language ?? 'repository'} · ${formatKb(repo.sizeKb)}`,
      repo.owner ?? '',
    )
    const labelWidth = Math.min(rect.w * 0.8, 3.2)
    const label = new THREE.Mesh(
      new THREE.PlaneGeometry(labelWidth, labelWidth * (176 / 1024)),
      new THREE.MeshBasicMaterial({ map: labelTexture, transparent: true, depthWrite: false, toneMapped: false }),
    )
    label.rotation.x = -Math.PI / 2
    // The name rides with the glowing boundary, floating over the street that
    // fronts the district, so the dense blocks never cover it.
    label.position.set(rect.x, 0.02, rect.z + rect.d / 2 + 0.5)
    boundary.add(label)

    const node: DistrictNode = {
      repo,
      plot,
      data: null,
      files: [],
      byPath: new Map(),
      layout: [],
      label,
      labelTexture,
      boundary,
      boundaryMaterial,
      edgeMaterial,
      boundaryBase: BOUNDARY_Y,
      glow: 0,
      buildingMesh: null,
      detailMesh: null,
      pickList: [],
      built: false,
      pick,
      accent,
      phase: index * 0.7,
    }
    pick.userData.node = node
    this.nodes.set(repo.url, node)
  }

  private applyDistrict(data: DistrictData): void {
    const node =
      (data.url ? this.nodes.get(data.url) : undefined) ??
      [...this.nodes.values()].find((candidate) => candidate.repo.name === data.repo)
    if (!node) return

    node.data = data
    node.files = data.files
    node.byPath = new Map(data.files.map((file) => [file.path, file]))
    node.layout = layoutBuildings(data.files, node.plot.cells)

    // Float the boundary clear of the tallest tower in this district, so the
    // outline hovers over the city instead of being lost among the rooftops.
    let rooftop = 0
    for (const building of node.layout) rooftop = Math.max(rooftop, building.h)
    node.boundaryBase = Math.max(BOUNDARY_Y + 0.3, rooftop + 1.1)
    node.boundary.position.y = node.boundaryBase

    const labelTexture = makeDistrictLabel(
      node.repo.name,
      `${node.layout.length} buildings · ${data.lines.toLocaleString('en-GB')} lines`,
      node.repo.owner ?? '',
    )
    node.labelTexture.dispose()
    node.labelTexture = labelTexture
    const labelMaterial = node.label.material as THREE.MeshBasicMaterial
    labelMaterial.map = labelTexture
    labelMaterial.needsUpdate = true
  }

  /** Build the nearest districts now; the rest are built as the camera reaches them. */
  private rebuildCity(): void {
    for (const node of this.nodes.values()) this.unbuildNode(node)
    this.buildings.clear()
    this.rise = this.reducedMotion ? 1 : 0
    this.updateVisibility(true)
  }

  /** Lazily add one district's instanced buildings the first time it is in range. */
  private buildNode(node: DistrictNode): void {
    if (node.built || node.layout.length === 0) return
    node.built = true

    const entries: CityBuilding[] = node.layout.map((building) => ({ node, file: building.file, building }))
    for (const entry of entries) this.buildings.set(linkKey(entry.node, entry.file), entry)

    // Each building is one or more boxes, so the instanced pass draws every box
    // and the pick list repeats the building once per box it owns.
    const parts = entries.flatMap((entry) => entry.building.parts.map((part) => ({ entry, part })))
    node.pickList = parts.map(({ entry }) => entry)

    const matrix = new THREE.Matrix4()
    const quaternion = new THREE.Quaternion()
    const position = new THREE.Vector3()
    const scale = new THREE.Vector3()
    const colour = new THREE.Color()

    const geometry = new THREE.BoxGeometry(1, 1, 1)
    geometry.translate(0, 0.5, 0)
    const material = new THREE.MeshStandardMaterial({ roughness: 0.58, metalness: 0.1 })
    const mesh = new THREE.InstancedMesh(geometry, material, parts.length)
    mesh.castShadow = true
    mesh.receiveShadow = true

    parts.forEach(({ entry, part }, index) => {
      const { building } = entry
      position.set(building.x + part.dx, BUILDING_BASE, building.z + part.dz)
      scale.set(part.w, part.h, part.d)
      matrix.compose(position, quaternion, scale)
      mesh.setMatrixAt(index, matrix)
      mesh.setColorAt(index, facadeColour(building, colour))
    })
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    mesh.computeBoundingSphere()
    mesh.scale.y = Math.max(0.001, this.rise)
    node.buildingMesh = mesh
    this.scene.add(mesh)

    // Roof massing per file: stacked setbacks, masts and plant boxes are one
    // more instanced pass, so a city full of varied silhouettes stays cheap.
    const detailed = entries.flatMap((entry) =>
      entry.building.details.map((detail) => ({ entry, detail })),
    )
    if (detailed.length > 0) {
      const detailGeometry = new THREE.BoxGeometry(1, 1, 1)
      detailGeometry.translate(0, 0.5, 0)
      const detailMaterial = new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.16 })
      const detailMesh = new THREE.InstancedMesh(detailGeometry, detailMaterial, detailed.length)
      detailMesh.castShadow = true

      detailed.forEach(({ entry, detail }, index) => {
        const { building } = entry
        position.set(
          building.x + detail.dx,
          BUILDING_BASE + building.h + detail.dy,
          building.z + detail.dz,
        )
        scale.set(detail.w, detail.h, detail.d)
        matrix.compose(position, quaternion, scale)
        detailMesh.setMatrixAt(index, matrix)
        detailMesh.setColorAt(index, facadeColour(building, colour, 0.06))
      })
      detailMesh.instanceMatrix.needsUpdate = true
      if (detailMesh.instanceColor) detailMesh.instanceColor.needsUpdate = true
      detailMesh.computeBoundingSphere()
      detailMesh.scale.y = Math.max(0.001, this.rise)
      node.detailMesh = detailMesh
      this.scene.add(detailMesh)
    }
  }

  /** Drop one district's meshes again when it falls out of range. */
  private unbuildNode(node: DistrictNode): void {
    for (const mesh of [node.buildingMesh, node.detailMesh]) {
      if (!mesh) continue
      mesh.removeFromParent()
      mesh.geometry.dispose()
      ;(mesh.material as THREE.Material).dispose()
    }
    node.buildingMesh = null
    node.detailMesh = null
    node.pickList = []
    node.built = false
    for (const building of node.layout) this.buildings.delete(linkKey(node, building.file))
  }

  /**
   * Render distance: only districts near the camera's focus are built and drawn.
   * A district is built when it comes in range and released once it is far
   * enough behind, so the city can keep growing without the frame cost or the
   * memory following it.
   */
  private updateVisibility(force = false): void {
    const focusX = this.travelMode ? this.player.x : this.target.x
    const focusZ = this.travelMode ? this.player.z : this.target.z
    let rendered = 0
    let changed = force

    for (const node of this.nodes.values()) {
      const rect = node.plot.rect
      const radius = Math.hypot(rect.w, rect.d) / 2
      const distance = Math.hypot(rect.x - focusX, rect.z - focusZ)
      const near = distance <= this.renderDistance + radius

      if (near) {
        if (!node.built && node.layout.length > 0) {
          this.buildNode(node)
          changed = true
        }
        if (node.buildingMesh) node.buildingMesh.visible = true
        if (node.detailMesh) node.detailMesh.visible = true
        node.pick.visible = true
        if (node.built) rendered += 1
      } else {
        if (node.buildingMesh) node.buildingMesh.visible = false
        if (node.detailMesh) node.detailMesh.visible = false
        node.pick.visible = false
        if (node.built && distance > this.unloadDistance + radius) {
          this.unbuildNode(node)
          changed = true
        }
      }
    }

    const dirty = rendered !== this.renderedDistricts
    this.renderedDistricts = rendered
    if (changed || dirty) this.emitStats()
  }

  /** True if the walker would end up inside a building footprint. */
  private collides(x: number, z: number): boolean {
    // Small enough to walk the streets between blocks, large enough that the
    // camera never ends up inside a facade.
    const radius = 0.035
    for (const rect of this.colliders) {
      if (
        Math.abs(x - rect.x) < rect.w / 2 + radius &&
        Math.abs(z - rect.z) < rect.d / 2 + radius
      ) {
        return true
      }
    }
    return false
  }

  /** Move the walker, sliding along a wall instead of passing through it. */
  private movePlayer(dx: number, dz: number): void {
    const x = this.player.x + dx
    const z = this.player.z + dz
    if (!this.collides(x, z)) {
      this.player.x = x
      this.player.z = z
      return
    }
    // Try each axis alone, so walking into a facade slides along it.
    if (!this.collides(x, this.player.z)) this.player.x = x
    else if (!this.collides(this.player.x, z)) this.player.z = z
  }

  /** Stand the walker outside the south edge, clear of every building. */
  private placeAtEntrance(): void {
    this.player.set(this.bounds.x, 0, this.bounds.z + this.bounds.d / 2 + 1.6)
    let z = this.player.z
    for (let step = 0; step < 48 && this.collides(this.player.x, z); step += 1) z += 0.35
    this.player.z = z
    this.travelYaw = Math.PI
    this.travelPitch = -0.04
  }

  /**
   * Pave only the lots the city actually claimed, so its edge stops where the
   * districts do instead of ending on a rectangle of concrete.
   */
  private rebuildPaving(plots: Plot[]): void {
    this.disposePaving()

    const cells: Rect[] = []
    for (const plot of plots) cells.push(...plot.cells)
    if (cells.length === 0) return

    const geometry = new THREE.PlaneGeometry(1, 1)
    geometry.rotateX(-Math.PI / 2)
    const material = new THREE.MeshStandardMaterial({ color: '#2b333c', roughness: 0.94, metalness: 0.03 })
    const mesh = new THREE.InstancedMesh(geometry, material, cells.length)
    mesh.receiveShadow = true

    const matrix = new THREE.Matrix4()
    const quaternion = new THREE.Quaternion()
    const position = new THREE.Vector3()
    const scale = new THREE.Vector3()
    cells.forEach((cell, index) => {
      position.set(cell.x, GROUND_Y + 0.006, cell.z)
      scale.set(cell.w, 1, cell.d)
      matrix.compose(position, quaternion, scale)
      mesh.setMatrixAt(index, matrix)
    })
    mesh.instanceMatrix.needsUpdate = true
    mesh.computeBoundingSphere()

    this.pavingMesh = mesh
    this.scene.add(mesh)
  }

  private disposePaving(): void {
    if (!this.pavingMesh) return
    this.pavingMesh.removeFromParent()
    this.pavingMesh.geometry.dispose()
    ;(this.pavingMesh.material as THREE.Material).dispose()
    this.pavingMesh = null
  }

  private disposeCityMeshes(): void {
    for (const node of this.nodes.values()) this.unbuildNode(node)
    this.buildings.clear()
  }

  /**
   * Index every file by name and by type, and every import by the building it
   * points at, so hovering can map the whole neighbourhood around one file.
   */
  private buildLinkIndex(): void {
    this.byName.clear()
    this.byExtension.clear()
    this.byImporter.clear()
    for (const node of this.nodes.values()) {
      for (const file of node.files) {
        const entry: FileEntry = { node, file }
        push(this.byName, basename(file.path), entry)
        push(this.byExtension, extensionOf(file.path), entry)

        const seen = new Set<string>()
        for (const specifier of file.imports) {
          const target = resolveImport(file.path, specifier, (path) => node.byPath.has(path))
          if (!target || target === file.path) continue
          const key = `${node.repo.url}:${target}`
          if (seen.has(key)) continue
          seen.add(key)
          // `used by` is the same edges read backwards.
          push(this.byImporter, key, entry)
        }
      }
    }
  }

  private removeNode(node: DistrictNode): void {
    this.unbuildNode(node)
    for (const object of [node.label, node.boundary, node.pick]) {
      object.removeFromParent()
      object.traverse((child) => {
        if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments) {
          child.geometry.dispose()
          const materials = Array.isArray(child.material) ? child.material : [child.material]
          for (const material of materials) material.dispose()
        }
      })
    }
    node.labelTexture.dispose()
    this.highlight.visible = false
  }

  private attach(): void {
    const el = this.renderer.domElement
    el.style.touchAction = 'none'
    el.addEventListener('pointerdown', this.onPointerDown)
    el.addEventListener('pointermove', this.onPointerMove)
    el.addEventListener('pointerup', this.onPointerUp)
    el.addEventListener('pointerleave', this.onPointerLeave)
    el.addEventListener('wheel', this.onWheel, { passive: false })
    el.addEventListener('dblclick', this.resetCamera)
    window.addEventListener('keydown', this.onKeyDown)
    window.addEventListener('keyup', this.onKeyUp)
    window.addEventListener('blur', this.onBlur)
  }

  private detach(): void {
    const el = this.renderer.domElement
    el.removeEventListener('pointerdown', this.onPointerDown)
    el.removeEventListener('pointermove', this.onPointerMove)
    el.removeEventListener('pointerup', this.onPointerUp)
    el.removeEventListener('pointerleave', this.onPointerLeave)
    el.removeEventListener('wheel', this.onWheel)
    el.removeEventListener('dblclick', this.resetCamera)
    window.removeEventListener('keydown', this.onKeyDown)
    window.removeEventListener('keyup', this.onKeyUp)
    window.removeEventListener('blur', this.onBlur)
    this.pressed.clear()
  }

  /** WASD walks the city: W/S along the view, A/D across it, Shift doubles the pace. */
  private onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const target = event.target as HTMLElement | null
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
    if (!this.inView()) return

    const key = event.key.toLowerCase()
    if (key !== 'w' && key !== 'a' && key !== 's' && key !== 'd' && key !== 'shift') return
    this.pressed.add(key)
    this.lastInput = performance.now()
    if (key !== 'shift') event.preventDefault()
  }

  private onKeyUp = (event: KeyboardEvent) => {
    this.pressed.delete(event.key.toLowerCase())
  }

  private onBlur = () => {
    this.pressed.clear()
  }

  /** True while the city is on screen, so typing elsewhere never moves the camera. */
  private inView(): boolean {
    const box = this.container.getBoundingClientRect()
    const viewport = window.innerHeight || 0
    return box.bottom > 0 && box.top < viewport
  }

  private moveCamera(delta: number): void {
    const forward = Number(this.pressed.has('w')) - Number(this.pressed.has('s'))
    const strafe = Number(this.pressed.has('d')) - Number(this.pressed.has('a'))
    if (forward === 0 && strafe === 0) return

    if (this.travelMode) {
      // First person: walk along the view direction at street pace, staying
      // inside the city and out of every building.
      // A person on foot, not a tour bus: the slower pace makes the blocks and
      // towers feel their real size overhead.
      const pace = (this.pressed.has('shift') ? 6.2 : 3) * delta
      const sin = Math.sin(this.travelYaw)
      const cos = Math.cos(this.travelYaw)
      const dx = (sin * forward + cos * strafe) * pace
      const dz = (cos * forward - sin * strafe) * pace
      const x = THREE.MathUtils.clamp(
        this.player.x + dx,
        this.bounds.x - this.bounds.w / 2 - 3,
        this.bounds.x + this.bounds.w / 2 + 3,
      )
      const z = THREE.MathUtils.clamp(
        this.player.z + dz,
        this.bounds.z - this.bounds.d / 2 - 3,
        this.bounds.z + this.bounds.d / 2 + 3,
      )
      this.movePlayer(x - this.player.x, z - this.player.z)
      this.lastInput = performance.now()
      this.emitTravel()
      this.updateVisibility()
      return
    }

    if (this.mapMode) {
      const pace = this.mapHalfW * 0.9 * (this.pressed.has('shift') ? 2 : 1) * delta
      this.mapTarget.x = THREE.MathUtils.clamp(this.mapTarget.x + strafe * pace, -this.bounds.w / 2 - 4, this.bounds.w / 2 + 4)
      this.mapTarget.y = THREE.MathUtils.clamp(this.mapTarget.y - forward * pace, -this.bounds.d / 2 - 4, this.bounds.d / 2 + 4)
      this.lastInput = performance.now()
      return
    }

    const pace = this.distance * 0.45 * (this.pressed.has('shift') ? 2.2 : 1) * delta
    const sin = Math.sin(this.yaw)
    const cos = Math.cos(this.yaw)

    // The camera sits along (sin, cos) from the target, so forward is the
    // opposite way and right is the perpendicular of that.
    this.target.x += (-sin * forward + cos * strafe) * pace
    this.target.z += (-cos * forward - sin * strafe) * pace

    const limitX = this.bounds.w / 2 + 4
    const limitZ = this.bounds.d / 2 + 4
    this.target.x = THREE.MathUtils.clamp(this.target.x, -limitX, limitX)
    this.target.z = THREE.MathUtils.clamp(this.target.z, -limitZ, limitZ)

    this.lastInput = performance.now()
  }

  private onPointerDown = (event: PointerEvent) => {
    this.dragging = true
    this.dragDistance = 0
    this.lastPointer = { x: event.clientX, y: event.clientY }
    this.lastInput = performance.now()
    this.renderer.domElement.setPointerCapture(event.pointerId)
  }

  private onPointerMove = (event: PointerEvent) => {
    const rect = this.renderer.domElement.getBoundingClientRect()
    this.pointerPx.x = event.clientX - rect.left
    this.pointerPx.y = event.clientY - rect.top
    this.pointer.x = (this.pointerPx.x / rect.width) * 2 - 1
    this.pointer.y = -(this.pointerPx.y / rect.height) * 2 + 1
    this.pointerInside = true
    this.lastInput = performance.now()

    if (this.dragging) {
      const dx = event.clientX - this.lastPointer.x
      const dy = event.clientY - this.lastPointer.y
      this.lastPointer = { x: event.clientX, y: event.clientY }
      this.dragDistance += Math.abs(dx) + Math.abs(dy)
      if (this.travelMode) {
        this.travelYaw -= dx * 0.005
        this.travelPitch = THREE.MathUtils.clamp(this.travelPitch - dy * 0.004, -0.9, 1.1)
        this.emitTravel()
        return
      }
      if (this.mapMode) {
        const scale = (this.mapHalfW * 2) / Math.max(1, rect.width)
        this.mapTarget.x = THREE.MathUtils.clamp(this.mapTarget.x - dx * scale, -this.bounds.w / 2 - 4, this.bounds.w / 2 + 4)
        this.mapTarget.y = THREE.MathUtils.clamp(this.mapTarget.y - dy * scale, -this.bounds.d / 2 - 4, this.bounds.d / 2 + 4)
        return
      }
      this.yaw -= dx * 0.005
      this.pitch = THREE.MathUtils.clamp(this.pitch + dy * 0.004, 0.18, 1.35)
    }
  }

  private onPointerUp = (event: PointerEvent) => {
    this.dragging = false
    this.lastInput = performance.now()
    if (this.renderer.domElement.hasPointerCapture(event.pointerId)) {
      this.renderer.domElement.releasePointerCapture(event.pointerId)
    }
    if (this.dragDistance < 7 && this.hoveredFile && this.hovered) {
      window.open(fileUrl(this.hovered.repo, this.hoveredFile.path), '_blank', 'noopener')
    } else if (this.dragDistance < 7 && this.hovered) {
      window.open(this.hovered.repo.url, '_blank', 'noopener')
    }
  }

  private onPointerLeave = () => {
    this.pointerInside = false
    this.dragging = false
    if (this.hoverPinned) return
    // The hover card sits over the canvas and offers links, so give the pointer
    // a moment to reach it before the selection is dropped.
    window.clearTimeout(this.hoverTimer)
    this.hoverTimer = window.setTimeout(() => {
      if (!this.hoverPinned) this.clearHover()
    }, 320)
  }

  private onWheel = (event: WheelEvent) => {
    if (this.mapMode) {
      // Same rule as the walk-around view: a modifier, or the wheel stays
      // with the page.
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      this.mapZoom = THREE.MathUtils.clamp(this.mapZoom * Math.exp(-event.deltaY * 0.0013), 0.7, 6)
      this.resize()
      this.lastInput = performance.now()
      return
    }

    // The city fills most of the viewport, so a plain wheel has to keep
    // scrolling the page. Zoom only when asked for with a modifier, or while a
    // gesture is already pinned at a zoom limit, so it cannot leak into the page
    // halfway through.
    const pinned =
      (event.deltaY > 0 && this.distance >= this.maxDistance - 0.01) ||
      (event.deltaY < 0 && this.distance <= ZOOM_MIN + 0.01)
    if (!event.ctrlKey && !event.metaKey && !pinned) return

    event.preventDefault()
    this.distance = THREE.MathUtils.clamp(
      this.distance * Math.exp(event.deltaY * 0.0011),
      ZOOM_MIN,
      this.maxDistance,
    )
    this.lastInput = performance.now()
  }

  private resetCamera = () => {
    if (this.travelMode) {
      this.placeAtEntrance()
      this.travelYaw = Math.PI
      this.travelPitch = -0.04
      this.emitTravel(true)
      return
    }
    if (this.mapMode) {
      this.mapTarget.set(0, 0)
      this.mapZoom = 1
      this.resize()
      return
    }
    this.yaw = 0.62
    this.pitch = 0.42
    this.distance = this.fitDistance()
    this.target.set(0, 1.9, 0)
    this.pressed.clear()
  }

  private clearHover(): void {
    this.highlight.visible = false
    this.clearLinks()
    this.hovered = null
    this.hoveredFile = null
    if (this.hoverKey !== '') {
      this.hoverKey = ''
      this.callbacks.onHover(null)
    }
  }

  private pick(): void {
    if (!this.pointerInside) return
    this.raycaster.setFromCamera(this.pointer, this.view)

    // Every built district has its own instanced mesh; take the nearest hit.
    let closest: { distance: number; entry: CityBuilding } | null = null
    for (const node of this.nodes.values()) {
      if (!node.buildingMesh) continue
      const hits = this.raycaster.intersectObject(node.buildingMesh, false)
      const hit = hits[0]
      if (!hit || hit.instanceId === undefined) continue
      const entry = node.pickList[hit.instanceId]
      if (!entry) continue
      if (!closest || hit.distance < closest.distance) closest = { distance: hit.distance, entry }
    }
    if (closest) {
      const { entry } = closest
      this.setHover(entry.node, entry.file, entry.building, `${entry.node.repo.url}:${entry.file.path}`)
      return
    }

    const picks: THREE.Mesh[] = []
    for (const node of this.nodes.values()) if (node.pick.visible) picks.push(node.pick)
    const hits = this.raycaster.intersectObjects(picks, false)
    if (hits.length > 0) {
      const node = hits[0].object.userData.node as DistrictNode | undefined
      if (node) {
        this.setHover(node, null, null, `repo:${node.repo.url}`)
        return
      }
    }

    // Nothing under the pointer: keep the last pick instead of dropping it, so
    // the readout below the canvas survives the walk down to read or click it.
  }

  private setHover(node: DistrictNode, file: CityFile | null, building: Building | null, key: string): void {
    this.hovered = node
    this.hoveredFile = file

    if (building) {
      const rise = node.buildingMesh?.scale.y ?? 1
      this.highlight.visible = true
      this.highlight.position.set(building.x, BUILDING_BASE + (building.h * rise) / 2, building.z)
      this.highlight.scale.set(building.w * 1.16, building.h * rise + 0.02, building.d * 1.16)
    } else {
      this.highlight.visible = false
    }

    if (key === this.hoverKey) return
    this.hoverKey = key

    const relations = file ? this.fileRelations(node, file) : []
    if (file) this.drawLinks(node, file, relations)
    else this.clearLinks()

    this.callbacks.onHover({
      payload: file ? this.filePayload(node, file, relations) : this.repoPayload(node),
      x: this.pointerPx.x,
      y: this.pointerPx.y,
    })
  }

  private filePayload(node: DistrictNode, file: CityFile, relations: RelationGroup[]): HoverPayload {
    return {
      kind: 'file',
      title: file.path,
      subtitle: node.repo.name,
      owner: node.repo.owner,
      lines: file.lines,
      bytes: file.bytes,
      language: file.language,
      color: file.color,
      url: fileUrl(node.repo, file.path),
      hint: 'open the file on github',
      links: this.relationLinks(node, relations),
    }
  }

  /**
   * Everything the line map can say about one file: what it imports, what
   * imports it, other files of the same type, files with the same name, and the
   * rest of its own district. Each group keeps its full size for the hover card,
   * while the map itself draws a capped set so the city stays readable.
   */
  private fileRelations(node: DistrictNode, file: CityFile): RelationGroup[] {
    const groups: RelationGroup[] = []
    const self = linkKey(node, file)

    const add = (kind: RelationKind, entries: FileEntry[]) => {
      const seen = new Set<string>([self])
      const unique: FileEntry[] = []
      for (const entry of entries) {
        const key = linkKey(entry.node, entry.file)
        // Only files the city actually built can carry a line, so the card counts
        // exactly the relationships the map draws.
        if (seen.has(key) || !this.buildings.has(key)) continue
        seen.add(key)
        unique.push(entry)
      }
      if (unique.length === 0) return
      const style = RELATIONS[kind]
      groups.push({
        kind,
        label: style.label,
        color: style.color,
        total: unique.length,
        entries: unique,
      })
    }

    const imported: FileEntry[] = []
    for (const specifier of file.imports) {
      const target = resolveImport(file.path, specifier, (path) => node.byPath.has(path))
      if (!target) continue
      const targetFile = node.byPath.get(target)
      if (targetFile && targetFile.path !== file.path) imported.push({ node, file: targetFile })
    }

    add('uses', imported)
    add('usedBy', this.byImporter.get(self) ?? [])
    add('type', elsewhereFirst(node, this.byExtension.get(extensionOf(file.path)) ?? []))
    add('name', elsewhereFirst(node, this.byName.get(basename(file.path)) ?? []))
    add('district', siblings(node, file))

    return groups
  }

  /** The first few links of each arm, so the hover card can list them. */
  private relationLinks(node: DistrictNode, groups: RelationGroup[]): LinkGroup[] {
    return groups.map((group) => ({
      kind: group.kind,
      label: group.label,
      color: group.color,
      total: group.total,
      links: group.entries.slice(0, 3).map((entry) => ({
        label: entry.file.path,
        meta: entry.node === node ? dirnameOf(entry.file.path) || '.' : entry.node.repo.name,
        url: fileUrl(entry.node.repo, entry.file.path),
      })),
    }))
  }

  /**
   * Draw one arc from the hovered rooftop to every building it relates to, one
   * colour per kind of relationship. Every relationship gets a line: distance is
   * spent on brightness, not on dropping links, so the far reach fades into the
   * fog while the near neighbours stay bright.
   */
  private drawLinks(node: DistrictNode, file: CityFile, groups: RelationGroup[]): void {
    const source = this.buildings.get(linkKey(node, file))
    if (!source || groups.length === 0) {
      this.linkTarget = 0
      return
    }

    this.disposeLinks()
    const rise = node.buildingMesh?.scale.y ?? 1
    const from = new THREE.Vector3(
      source.building.x,
      BUILDING_BASE + source.building.h * rise + 0.04,
      source.building.z,
    )
    const colour = new THREE.Color()
    const shade = new THREE.Color()

    for (const group of groups) {
      const targets: { to: THREE.Vector3; distance: number; variation: number }[] = []
      for (const entry of group.entries) {
        const target = this.buildings.get(linkKey(entry.node, entry.file))
        if (!target) continue
        const to = new THREE.Vector3(
          target.building.x,
          BUILDING_BASE + target.building.h * rise + 0.04,
          target.building.z,
        )
        targets.push({
          to,
          distance: Math.hypot(to.x - from.x, to.z - from.z),
          variation: (hashString(linkKey(entry.node, entry.file)) % 1024) / 1024,
        })
      }
      if (targets.length === 0) continue

      let near = Number.POSITIVE_INFINITY
      let far = 0
      for (const target of targets) {
        near = Math.min(near, target.distance)
        far = Math.max(far, target.distance)
      }
      const spread = Math.max(0.001, far - near)
      // A busy arm is drawn a little dimmer overall, so five colours sweeping the
      // city at once stay distinguishable instead of stacking into white.
      const density = Math.max(
        0.45,
        1 / (1 + Math.log2(Math.max(1, targets.length / 24)) * 0.45),
      )
      colour.set(group.color)

      const arcs: number[] = []
      const arcColours: number[] = []
      const markers: number[] = []
      const markerColours: number[] = []

      for (const target of targets) {
        const brightness = density * (1 - 0.8 * ((target.distance - near) / spread))
        shade.copy(colour).multiplyScalar(brightness)
        arcInto(from, target.to, arcs, target.variation)
        const vertices = arcs.length / 3 - arcColours.length / 3
        for (let index = 0; index < vertices; index += 1) arcColours.push(shade.r, shade.g, shade.b)
        markers.push(target.to.x, target.to.y, target.to.z)
        markerColours.push(shade.r, shade.g, shade.b)
      }

      const lineGeometry = new THREE.BufferGeometry()
      lineGeometry.setAttribute('position', new THREE.Float32BufferAttribute(arcs, 3))
      lineGeometry.setAttribute('color', new THREE.Float32BufferAttribute(arcColours, 3))
      const lines = new THREE.LineSegments(
        lineGeometry,
        new THREE.LineBasicMaterial({
          vertexColors: true,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          depthTest: false,
          toneMapped: false,
        }),
      )
      lines.renderOrder = 4
      lines.frustumCulled = false

      const markerGeometry = new THREE.BufferGeometry()
      markerGeometry.setAttribute('position', new THREE.Float32BufferAttribute(markers, 3))
      markerGeometry.setAttribute('color', new THREE.Float32BufferAttribute(markerColours, 3))
      const points = new THREE.Points(
        markerGeometry,
        new THREE.PointsMaterial({
          vertexColors: true,
          size: 0.2,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          depthTest: false,
          sizeAttenuation: true,
          toneMapped: false,
        }),
      )
      points.renderOrder = 5

      this.linkGroup.add(lines, points)
      this.linkLayers.push({ lines, points })
    }

    this.linkTarget = this.linkLayers.length > 0 ? 1 : 0
  }

  /** Fade the line map out; the arcs stay until the fade has finished. */
  private clearLinks(): void {
    this.linkTarget = 0
  }

  private disposeLinks(): void {
    for (const layer of this.linkLayers) {
      layer.lines.removeFromParent()
      layer.lines.geometry.dispose()
      ;(layer.lines.material as THREE.Material).dispose()
      layer.points.removeFromParent()
      layer.points.geometry.dispose()
      ;(layer.points.material as THREE.Material).dispose()
    }
    this.linkLayers.length = 0
    this.linkGroup.visible = false
  }

  private repoPayload(node: DistrictNode): HoverPayload {
    const data = node.data
    return {
      kind: 'repo',
      title: node.repo.name,
      subtitle: node.repo.description || 'A repository with no description yet.',
      owner: node.repo.owner,
      lines: data?.lines ?? 0,
      bytes: data?.bytes ?? 0,
      files: data?.totalFiles ?? 0,
      shown: node.layout.length,
      stars: node.repo.stars,
      language: node.repo.language ?? undefined,
      url: node.repo.url,
      hint: 'open the repository',
    }
  }

  private emitStats(): void {
    let lines = 0
    let bytes = 0
    let buildings = 0
    for (const node of this.nodes.values()) {
      lines += node.data?.lines ?? 0
      bytes += node.data?.bytes ?? 0
      buildings += node.layout.length
    }
    this.callbacks.onStats({
      districts: this.nodes.size,
      buildings,
      rendered: this.renderedDistricts,
      lines,
      bytes,
      roads: this.roadCount,
    })
  }

  private resize(): void {
    const width = this.container.clientWidth || 1
    const height = this.container.clientHeight || 1
    this.renderer.setSize(width, height, false)

    const aspect = width / height
    this.camera.aspect = aspect
    this.camera.updateProjectionMatrix()

    // Fit the whole footprint, then apply the map zoom.
    const halfDepth = this.bounds.d / 2 + 3
    const halfWidth = this.bounds.w / 2 + 3
    const halfHeight = Math.max(halfDepth, halfWidth / Math.max(0.2, aspect)) / this.mapZoom
    this.mapHalfW = halfHeight * aspect
    this.mapCamera.left = -this.mapHalfW
    this.mapCamera.right = this.mapHalfW
    this.mapCamera.top = halfHeight
    this.mapCamera.bottom = -halfHeight
    this.mapCamera.updateProjectionMatrix()
  }

  private updateCamera(): void {
    // A street-level camera needs a much closer near plane than the orbit view,
    // or a wall you stand next to is clipped away. A narrower lens on foot
    // compresses the perspective, so the towers loom over a walker who is only
    // a fraction of their height.
    const near = this.travelMode ? 0.06 : 0.5
    const fov = this.travelMode ? 34 : 40
    if (this.camera.near !== near || this.camera.fov !== fov) {
      this.camera.near = near
      this.camera.fov = fov
      this.camera.updateProjectionMatrix()
    }
    if (this.travelMode) {
      // Street level: a small eye just above the pavement looks along the
      // heading, so the city is experienced from inside the blocks and the
      // buildings read many times taller than the person walking them.
      const eye = GROUND_Y + 0.55
      const level = Math.cos(this.travelPitch)
      this.camera.position.set(this.player.x, eye, this.player.z)
      this.camera.lookAt(
        this.player.x + Math.sin(this.travelYaw) * level,
        eye + Math.sin(this.travelPitch),
        this.player.z + Math.cos(this.travelYaw) * level,
      )
      return
    }
    if (this.mapMode) {
      this.mapCamera.position.set(this.mapTarget.x, 140, this.mapTarget.y + 0.001)
      this.mapCamera.lookAt(this.mapTarget.x, 0, this.mapTarget.y)
      return
    }

    const fit = this.camera.aspect < 1.5 ? 1.5 / Math.max(0.6, this.camera.aspect) : 1
    const distance = THREE.MathUtils.clamp(this.distance * fit, 16, this.maxDistance * 1.24)
    const horizontal = Math.cos(this.pitch) * distance
    this.camera.position.set(
      this.target.x + horizontal * Math.sin(this.yaw),
      this.target.y + Math.sin(this.pitch) * distance,
      this.target.z + horizontal * Math.cos(this.yaw),
    )
    this.camera.lookAt(this.target)
  }

  private tick = () => {
    if (this.disposed) return
    this.raf = requestAnimationFrame(this.tick)
    const delta = Math.min(this.clock.getDelta(), 0.05)
    const elapsed = this.clock.elapsedTime
    const now = performance.now()

    if (!this.mapMode && !this.travelMode && !this.dragging && !this.hovered && !this.reducedMotion && now - this.lastInput > 3500) {
      this.yaw += delta * 0.032
    }
    this.moveCamera(delta)
    this.updateCamera()

    // Keep the minimap current, and load or release districts as the walker or
    // the orbiting camera moves.
    if (this.travelMode) {
      this.emitTravel()
      if (this.frame % 4 === 0) this.updateVisibility()
    } else if (this.frame % 8 === 0) {
      this.updateVisibility()
    }

    if (this.rise < 1) {
      this.rise = Math.min(1, this.rise + delta * 1.5)
      const eased = 1 - Math.pow(1 - this.rise, 3)
      for (const node of this.nodes.values()) {
        if (node.buildingMesh) node.buildingMesh.scale.y = Math.max(0.001, eased)
        if (node.detailMesh) node.detailMesh.scale.y = Math.max(0.001, eased)
      }
      this.renderer.shadowMap.needsUpdate = true
    }

    // A district stays unmarked until the cursor lands on one of its buildings:
    // then its boundary, and the name riding it, fade in.
    for (const node of this.nodes.values()) {
      const wanted = node === this.hovered && this.hoveredFile ? 1 : 0
      node.glow += (wanted - node.glow) * Math.min(1, delta * 9)

      if (node.glow < 0.02) {
        node.glow = wanted === 0 ? 0 : node.glow
        node.boundary.visible = false
        continue
      }

      node.boundary.visible = true
      const pulse = this.reducedMotion ? 0.5 : Math.sin(elapsed * 1.15 + node.phase) * 0.5 + 0.5
      node.boundaryMaterial.opacity = node.glow * (0.6 + pulse * 0.12)
      node.edgeMaterial.opacity = node.glow * (0.95 + pulse * 0.05)
      node.boundary.position.y =
        node.boundaryBase + (this.reducedMotion ? 0 : Math.sin(elapsed * 0.7 + node.phase) * 0.04)
    }

    // The line map fades with the highlight: in on hover, out when the pointer
    // leaves the building or moves on to the street.
    this.linkFade += (this.linkTarget - this.linkFade) * Math.min(1, delta * 9)
    if (this.linkLayers.length > 0) {
      this.linkGroup.visible = this.linkFade > 0.01
      for (const layer of this.linkLayers) {
        ;(layer.lines.material as THREE.LineBasicMaterial).opacity = 0.72 * this.linkFade
        ;(layer.points.material as THREE.PointsMaterial).opacity = Math.min(1, this.linkFade * 1.2)
      }
      if (this.linkFade < 0.01 && this.linkTarget === 0) this.disposeLinks()
    }

    this.pet.update(elapsed, this.view)

    this.frame += 1
    if (this.frame % 3 === 0) this.pick()

    this.renderer.render(this.scene, this.view)
  }
}

/**
 * A glowing floating frame that follows every exposed edge of a district: a soft
 * flat ribbon with a raised light bar along it, so a ragged border reads from
 * above and from the side without being squared off.
 */
function boundaryFrame(
  edges: Edge[],
  band: number,
  bandMaterial: THREE.Material,
  barMaterial: THREE.Material,
): THREE.Group {
  const group = new THREE.Group()
  const positions: number[] = []
  const matrices: THREE.Matrix4[] = []
  const dummy = new THREE.Object3D()
  const half = band / 2

  for (const edge of edges) {
    const { a, b } = edge
    const dx = b.x - a.x
    const dz = b.z - a.z
    const length = Math.hypot(dx, dz)
    if (length < 0.001) continue

    const nx = (-dz / length) * half
    const nz = (dx / length) * half
    positions.push(
      a.x + nx, 0, a.z + nz,
      b.x + nx, 0, b.z + nz,
      b.x - nx, 0, b.z - nz,
      a.x + nx, 0, a.z + nz,
      b.x - nx, 0, b.z - nz,
      a.x - nx, 0, a.z - nz,
    )

    dummy.position.set((a.x + b.x) / 2, 0, (a.z + b.z) / 2)
    dummy.rotation.set(0, -Math.atan2(dz, dx), 0)
    dummy.scale.set(length, 0.09, 0.1)
    dummy.updateMatrix()
    matrices.push(dummy.matrix.clone())
  }

  if (positions.length > 0) {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    const ribbon = new THREE.Mesh(geometry, bandMaterial)
    group.add(ribbon)
  }

  if (matrices.length > 0) {
    const barGeometry = new THREE.BoxGeometry(1, 1, 1)
    const bars = new THREE.InstancedMesh(barGeometry, barMaterial, matrices.length)
    matrices.forEach((matrix, index) => bars.setMatrixAt(index, matrix))
    bars.instanceMatrix.needsUpdate = true
    group.add(bars)
  }

  return group
}


function accentFor(name: string): string {
  let hash = 0
  for (let index = 0; index < name.length; index += 1) {
    hash = (Math.imul(hash, 31) + name.charCodeAt(index)) >>> 0
  }
  return ACCENTS[hash % ACCENTS.length]
}

function push(map: Map<string, FileEntry[]>, key: string, entry: FileEntry): void {
  const bucket = map.get(key)
  if (bucket) bucket.push(entry)
  else map.set(key, [entry])
}

function linkKey(node: DistrictNode, file: CityFile): string {
  return `${node.repo.url}:${file.path}`
}

/** Files of other districts first: the far reach is what makes the map a map. */
function elsewhereFirst(node: DistrictNode, entries: FileEntry[]): FileEntry[] {
  return [...entries].sort(
    (a, b) =>
      Number(a.node === node) - Number(b.node === node) || a.file.path.localeCompare(b.file.path),
  )
}

/** Small stable hash, used to give every link its own arc height. */
function hashString(value: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/**
 * One relationship as a raised curve: a quadratic arc over the rooftops, sampled
 * into line segments so a whole group of relationships is a single draw call.
 * Each link's own variation gives it a slightly different height, so a fan of
 * hundreds reads as separate strands rather than one thick beam.
 */
function arcInto(from: THREE.Vector3, to: THREE.Vector3, out: number[], variation: number): void {
  const span = Math.hypot(to.x - from.x, to.z - from.z)
  const controlX = (from.x + to.x) / 2
  const controlY = Math.max(from.y, to.y) + (0.5 + Math.min(6, span * 0.16)) * (0.85 + variation * 0.6)
  const controlZ = (from.z + to.z) / 2
  const steps = Math.max(8, Math.min(26, Math.round(6 + span * 1.4)))

  let previousX = from.x
  let previousY = from.y
  let previousZ = from.z
  for (let index = 1; index <= steps; index += 1) {
    const t = index / steps
    const u = 1 - t
    const x = u * u * from.x + 2 * u * t * controlX + t * t * to.x
    const y = u * u * from.y + 2 * u * t * controlY + t * t * to.y
    const z = u * u * from.z + 2 * u * t * controlZ + t * t * to.z
    out.push(previousX, previousY, previousZ, x, y, z)
    previousX = x
    previousY = y
    previousZ = z
  }
}

/** Files of the same district, nearest in the tree first. */
function siblings(node: DistrictNode, file: CityFile): FileEntry[] {
  const target = file.path.split('/')
  return node.files
    .filter((candidate) => candidate.path !== file.path)
    .map((candidate) => {
      const parts = candidate.path.split('/')
      let shared = 0
      while (shared < parts.length - 1 && shared < target.length - 1 && parts[shared] === target[shared]) {
        shared += 1
      }
      return { file: candidate, shared }
    })
    .sort((a, b) => b.shared - a.shared || a.file.path.localeCompare(b.file.path))
    .map((entry) => ({ node, file: entry.file }))
}

const CONCRETE = new THREE.Color('#dde2e7')

/**
 * Every building wears its file's language, eased a little toward concrete so a
 * full palette still reads as masonry under the city's hard light.
 */
function facadeColour(building: Building, out: THREE.Color, lift = 0): THREE.Color {
  return out
    .set(building.color)
    .offsetHSL(0, 0.08, building.shade + lift)
    .lerp(CONCRETE, 0.08)
}

function formatKb(sizeKb: number): string {
  if (sizeKb >= 1024) return `${(sizeKb / 1024).toFixed(1)} MB`
  return `${Math.max(1, Math.round(sizeKb))} KB`
}
