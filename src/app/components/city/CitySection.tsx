import { ArrowUpRight } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { CITY_OWNER, LAYOUT_FILE, loadCityLayout, type CityLayout } from '../../lib/cityData'
import { Lines, Reveal } from '../motion'
import { CityScene, type CityStats, type HoverEvent, type TravelState } from './scene'

type Status = 'loading' | 'live' | 'error'

const EMPTY_STATS: CityStats = { districts: 0, buildings: 0, rendered: 0, lines: 0, bytes: 0, roads: 0 }

export function CitySection() {
  const stageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLDivElement>(null)
  const sceneRef = useRef<CityScene | null>(null)
  const layoutRef = useRef<CityLayout | null>(null)

  const [layout, setLayout] = useState<CityLayout | null>(null)
  const [status, setStatus] = useState<Status>('loading')
  const [error, setError] = useState('')
  const [hover, setHover] = useState<HoverEvent | null>(null)
  const [stats, setStats] = useState<CityStats>(EMPTY_STATS)
  const [attempt, setAttempt] = useState(0)
  const [mapMode, setMapMode] = useState(false)
  const [travelMode, setTravelMode] = useState(false)
  const [travel, setTravel] = useState<TravelState | null>(null)

  useEffect(() => {
    const element = canvasRef.current
    if (!element) return
    const scene = new CityScene(element, { onHover: setHover, onStats: setStats, onTravel: setTravel })
    sceneRef.current = scene
    if (layoutRef.current) scene.setLayout(layoutRef.current)
    return () => {
      scene.dispose()
      sceneRef.current = null
    }
  }, [])

  // The survey already happened in CI: read the generated layout once.
  useEffect(() => {
    const controller = new AbortController()
    let active = true
    setStatus('loading')
    setError('')

    loadCityLayout(controller.signal)
      .then((next) => {
        if (!active) return
        layoutRef.current = next
        setLayout(next)
        sceneRef.current?.setLayout(next)
        setStatus('live')
      })
      .catch((caught: unknown) => {
        if (!active) return
        if (caught instanceof DOMException && caught.name === 'AbortError') return
        setStatus('error')
        setError(caught instanceof Error ? caught.message : `${LAYOUT_FILE} could not be read.`)
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [attempt])

  const repos = layout?.repos ?? []
  const districts = layout?.districts ?? []
  const fileCount = useMemo(() => districts.reduce((sum, district) => sum + district.files.length, 0), [districts])
  const surveyed = districts.length

  useEffect(() => {
    const scene = sceneRef.current
    if (!scene) return
    const progress = layout ? 1 : 0
    if (hover) {
      const { payload } = hover
      scene.setPet({
        mood: 'live',
        headline: payload.title,
        detail:
          payload.kind === 'file'
            ? `${payload.lines.toLocaleString('en-GB')} lines · ${payload.language ?? 'file'}`
            : `${payload.shown ?? 0}/${payload.files ?? 0} files · ★ ${payload.stars ?? 0}`,
        progress,
      })
      return
    }
    scene.setPet({
      mood: status === 'error' ? 'error' : status === 'loading' ? 'loading' : 'live',
      headline: status === 'error' ? 'offline' : status === 'loading' ? 'surveying' : `${stats.buildings} buildings`,
      detail:
        status === 'error'
          ? `${LAYOUT_FILE} missing`
          : status === 'loading'
            ? `reading ${LAYOUT_FILE}…`
            : `${stats.lines.toLocaleString('en-GB')} lines · ${surveyed} districts`,
      progress,
    })
  }, [hover, status, stats, surveyed, layout])

  const legend = useMemo(() => {
    const counts = new Map<string, { count: number; color: string }>()
    for (const district of districts) {
      for (const file of district.files) {
        const entry = counts.get(file.language) ?? { count: 0, color: file.color }
        entry.count += 1
        counts.set(file.language, entry)
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 6)
      .map(([label, value]) => ({ label, ...value }))
  }, [districts])

  const statItems = [
    { label: 'districts', value: String(repos.length || '–') },
    { label: 'buildings', value: stats.buildings ? stats.buildings.toLocaleString('en-GB') : '–' },
    { label: 'lines', value: stats.lines ? compact(stats.lines) : '–' },
    { label: 'roads', value: stats.roads ? String(stats.roads) : '–' },
  ]

  return (
    <section id="city" className="relative scroll-mt-20 pt-24 sm:pt-28">
      <div className="mx-auto max-w-[1400px] px-5 sm:px-8">
        <div className="flex items-end justify-between gap-6">
          <Lines as="h2" className="font-display text-[44px] sm:text-[64px]" lines={['Connected City']} />
          <Reveal className="mono hidden pb-2 text-[11.5px] uppercase tracking-[0.14em] text-faint sm:block">
            surveyed from github.com/{CITY_OWNER}
          </Reveal>
        </div>

        <div className="mt-6 flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between">
          <p className="max-w-2xl text-pretty text-[16.5px] leading-relaxed text-muted">
            One continuous city: every repository grows its own district, its biggest files become its buildings, and the streets run between them.
            Height is lines of code, each district claims whatever ground its files need, and the city's ragged outline is simply whatever the
            repositories add up to. A scheduled GitHub Action surveys every repository on the account to write {LAYOUT_FILE}. Districts are mapped by glowing floating boundaries, not by plinths. Drag to
            walk the streets (WASD, Shift to hurry), hold ⌘ or Ctrl and scroll to lean in, and hover a building to light up its
            line map: imports in green, importers in pink, the same type in cyan, the same name in amber, and the rest of its
            district in violet, each one a link to the file on GitHub.
          </p>
        </div>
      </div>

      <div ref={stageRef} className="relative mt-8 w-full overflow-hidden">
        <div
          ref={canvasRef}
          role="img"
          aria-label="One continuous 3D city where each GitHub repository is a district marked by a glowing floating boundary, each file is a building, and streets run between the blocks, with a tamagotchi standing at the edge."
          className="relative h-[clamp(520px,84vh,880px)] w-full touch-none"
        />

        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-bg via-bg/40 to-transparent" />
        <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-bg via-bg/60 to-transparent" />

        <div className="pointer-events-none absolute inset-x-0 top-0 mx-auto flex max-w-[1400px] flex-wrap items-start justify-between gap-3 px-5 py-4 sm:px-8 sm:py-5">
          <p className="mono flex items-center gap-2 text-[10.5px] uppercase tracking-[0.16em] text-faint">
            <span className={`round size-1.5 rounded-full ${status === 'error' ? 'bg-danger' : 'bg-accent'} ${status === 'loading' ? 'animate-pulse' : ''}`} />
            continuous city /{' '}
            {status === 'error'
              ? 'no layout'
              : status === 'loading'
                ? 'loading'
                : `ready · ${stats.rendered}/${stats.districts} in range`}
          </p>
          <div className="flex items-center gap-3">
            <p className="mono hidden shrink-0 whitespace-nowrap text-[10px] uppercase tracking-[0.14em] text-faint sm:block">
              {travelMode
                ? 'WASD to walk · drag to look · dbl-click to reset'
                : mapMode
                  ? 'drag to pan · ⌘/ctrl + scroll'
                  : 'WASD · drag · ⌘/ctrl + scroll'}
            </p>
            <div className="pointer-events-auto flex shrink-0 items-center gap-0.5 rounded-full border border-line-strong/70 bg-bg/70 p-0.5 backdrop-blur">
              {[
                { label: '3D', mode: '3d' as const },
                { label: '2D map', mode: 'map' as const },
                { label: 'Travel', mode: 'travel' as const },
              ].map((item) => {
                const active = travelMode
                  ? item.mode === 'travel'
                  : item.mode === 'map'
                    ? mapMode
                    : !mapMode
                return (
                  <button
                    key={item.label}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      if (item.mode === 'travel') {
                        const next = !travelMode
                        setTravelMode(next)
                        setMapMode(false)
                        sceneRef.current?.setMapMode(false)
                        sceneRef.current?.setTravelMode(next)
                        if (!next) setTravel(null)
                        return
                      }
                      if (travelMode) {
                        setTravelMode(false)
                        setTravel(null)
                        sceneRef.current?.setTravelMode(false)
                      }
                      const next = item.mode === 'map'
                      if (mapMode === next) return
                      setMapMode(next)
                      sceneRef.current?.setMapMode(next)
                    }}
                    className={`mono rounded-full px-2.5 py-1 text-[9.5px] uppercase tracking-[0.14em] transition-colors ${
                      active ? 'bg-accent/15 text-accent' : 'text-faint hover:text-fg'
                    }`}
                  >
                    {item.label}
                  </button>
                )
              })}
            </div>
          </div>
        </div>

        {travelMode && travel && <TravelMinimap travel={travel} />}

        {status === 'loading' && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            <p className="mono animate-pulse text-[11px] uppercase tracking-[0.18em] text-accent">
              laying out the city…
            </p>
          </div>
        )}

        {status === 'error' && (
          <div className="absolute inset-0 grid place-items-center p-6 text-center">
            <div className="max-w-sm rounded-[18px] border border-line bg-bg/85 px-6 py-6 backdrop-blur">
              <p className="mono text-[10.5px] uppercase tracking-[0.18em] text-danger">no city layout</p>
              <p className="mx-auto mt-3 text-[14px] leading-relaxed text-muted">{error}</p>
              <button
                type="button"
                onClick={() => setAttempt((value) => value + 1)}
                className="mono mt-5 rounded-[10px] border border-line-strong px-4 py-2 text-[10.5px] uppercase tracking-[0.14em] text-fg transition-colors hover:border-accent hover:text-accent"
              >
                try again
              </button>
            </div>
          </div>
        )}

      </div>

      {/* Stats and the hover readout sit in the page under the city, not over it. */}
      <div
        onPointerEnter={() => sceneRef.current?.pinHover(true)}
        onPointerLeave={() => sceneRef.current?.pinHover(false)}
      >
      <dl className="mx-auto mt-6 grid max-w-[1400px] grid-cols-2 gap-x-8 gap-y-6 border-t border-line/70 px-5 pt-6 sm:grid-cols-4 sm:px-8">
        {statItems.map((item) => (
          <div key={item.label}>
            <dt className="mono text-[10px] uppercase tracking-[0.14em] text-faint">{item.label}</dt>
            <dd className="font-display mt-2 text-[clamp(28px,3.2vw,40px)] leading-none tabular-nums">{item.value}</dd>
          </div>
        ))}
      </dl>

        <div className="mx-auto max-w-[1400px] px-5 pt-6 sm:px-8">
          <div className="rounded-[14px] border border-line-strong/70 bg-bg/60 p-4 sm:p-5">
            {hover ? (
              <div className="grid gap-x-10 gap-y-5 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
                {hover.payload.kind === 'file' ? (
                  <>
                    <div className="min-w-0">
                      <p className="mono text-[10px] uppercase tracking-[0.14em] text-faint">
                        {hover.payload.owner ? `${hover.payload.owner}/${hover.payload.subtitle}` : hover.payload.subtitle}
                      </p>
                      <p className="mono mt-1.5 break-all text-[13px] leading-snug text-fg">{hover.payload.title}</p>
                      <dl className="mt-3 flex flex-wrap items-start gap-x-8 gap-y-3 border-t border-line pt-3">
                        <div>
                          <dt className="mono text-[9.5px] uppercase tracking-[0.12em] text-faint">lines</dt>
                          <dd className="mt-1 text-[15px] tabular-nums text-fg">{hover.payload.lines.toLocaleString('en-GB')}</dd>
                        </div>
                        <div>
                          <dt className="mono text-[9.5px] uppercase tracking-[0.12em] text-faint">size</dt>
                          <dd className="mt-1 text-[15px] tabular-nums text-fg">{formatBytes(hover.payload.bytes)}</dd>
                        </div>
                        <div>
                          <dt className="mono text-[9.5px] uppercase tracking-[0.12em] text-faint">language</dt>
                          <dd className="mono mt-1 flex items-center gap-2 text-[11px] uppercase tracking-[0.1em] text-muted">
                            <span className="round size-1.5 rounded-full" style={{ background: hover.payload.color }} />
                            {hover.payload.language}
                          </dd>
                        </div>
                      </dl>
                      <a
                        href={hover.payload.url}
                        target="_blank"
                        rel="noreferrer"
                        className="mono mt-3 inline-flex items-center gap-1 text-[9.5px] uppercase tracking-[0.12em] text-accent transition-colors hover:text-[#9fcaff]"
                      >
                        {hover.payload.hint}
                        <ArrowUpRight className="size-3" />
                      </a>
                    </div>
                    <div className="min-w-0">
                      {hover.payload.links && hover.payload.links.length > 0 && (
                        <>
                          <p className="mono text-[9px] uppercase tracking-[0.14em] text-faint">line map</p>
                          <div className="mt-2 grid max-h-[190px] gap-x-8 gap-y-3 overflow-y-auto overscroll-contain pr-1 sm:grid-cols-2">
                            {hover.payload.links.map((group) => (
                              <div key={group.kind} className="min-w-0">
                                <p className="mono flex items-center gap-1.5 text-[9px] uppercase tracking-[0.14em] text-muted">
                                  <span className="round size-1.5 shrink-0 rounded-full" style={{ background: group.color }} />
                                  {group.label}
                                  <span className="text-faint">{group.total}</span>
                                </p>
                                <ul className="mt-1 space-y-0.5">
                                  {group.links.map((link) => (
                                    <li key={link.url}>
                                      <a
                                        href={link.url}
                                        target="_blank"
                                        rel="noreferrer"
                                        title={`${link.label} — ${link.meta}`}
                                        className="flex items-baseline gap-1.5 text-[11.5px] leading-snug text-muted transition-colors hover:text-accent"
                                      >
                                        <span className="truncate">{link.label}</span>
                                        <span className="mono shrink-0 text-[9px] uppercase tracking-[0.1em] text-faint">
                                          {link.meta}
                                        </span>
                                      </a>
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="min-w-0 lg:col-span-2">
                    <p className="mono text-[10px] uppercase tracking-[0.14em] text-faint">district</p>
                    <p className="font-display mt-1 text-[22px] leading-tight">{hover.payload.title}</p>
                    {hover.payload.owner && (
                      <p className="mono mt-1 text-[11px] uppercase tracking-[0.12em] text-accent">
                        {hover.payload.owner}/{hover.payload.title}
                      </p>
                    )}
                    <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-muted">{hover.payload.subtitle}</p>
                    <dl className="mt-3 flex flex-wrap items-start gap-x-8 gap-y-3 border-t border-line pt-3">
                      <div>
                        <dt className="mono text-[9.5px] uppercase tracking-[0.1em] text-faint">files</dt>
                        <dd className="mt-1 text-[14px] tabular-nums text-fg">
                          {hover.payload.shown}/{hover.payload.files}
                        </dd>
                      </div>
                      <div>
                        <dt className="mono text-[9.5px] uppercase tracking-[0.1em] text-faint">lines</dt>
                        <dd className="mt-1 text-[14px] tabular-nums text-fg">{compact(hover.payload.lines)}</dd>
                      </div>
                      <div>
                        <dt className="mono text-[9.5px] uppercase tracking-[0.1em] text-faint">stars</dt>
                        <dd className="mt-1 text-[14px] tabular-nums text-fg">{hover.payload.stars ?? 0}</dd>
                      </div>
                    </dl>
                    <a
                      href={hover.payload.url}
                      target="_blank"
                      rel="noreferrer"
                      className="mono mt-3 inline-flex items-center gap-1 text-[9.5px] uppercase tracking-[0.12em] text-accent transition-colors hover:text-[#9fcaff]"
                    >
                      {hover.payload.hint}
                      <ArrowUpRight className="size-3" />
                    </a>
                  </div>
                )}
              </div>
            ) : (
              <p className="mono text-[10px] uppercase tracking-[0.14em] text-faint">
                hover a building to read it here · its line map links open on github
              </p>
            )}
          </div>
        </div>
      </div>

      <p className="mono mx-auto mt-4 max-w-[1400px] px-5 text-[10px] uppercase leading-relaxed tracking-[0.1em] text-faint sm:px-8">
        {surveyed || '–'} districts · {fileCount ? fileCount.toLocaleString('en-GB') : '–'} files ·{' '}
        {layout ? `surveyed ${formatSurveyed(layout.updatedAt)}` : `waiting for ${LAYOUT_FILE}`} · area = repo size · height = lines
      </p>

      <div className="mono mx-auto mt-4 flex max-w-[1400px] flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 text-[10px] uppercase tracking-[0.13em] text-faint sm:px-8">
        <ul className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {legend.length === 0 && <li>reading languages…</li>}
          {legend.map((item) => (
            <li key={item.label} className="flex items-center gap-1.5">
              <span className="round size-1.5 rounded-full" style={{ background: item.color }} />
              {item.label} <span className="text-fg/40">{item.count}</span>
            </li>
          ))}
        </ul>
        <p className="text-right">
          {LAYOUT_FILE} · surveyed by a scheduled github action · re-run when your repos change
        </p>
      </div>
    </section>
  )
}

function TravelMinimap({ travel }: { travel: TravelState }) {
  const pad = 2
  const x = travel.bounds.x - travel.bounds.w / 2 - pad
  const z = travel.bounds.z - travel.bounds.d / 2 - pad
  const w = travel.bounds.w + pad * 2
  const d = travel.bounds.d + pad * 2
  const hx = Math.sin(travel.yaw)
  const hz = Math.cos(travel.yaw)
  const reach = Math.max(1.8, Math.min(w, d) * 0.06)

  return (
    <div className="pointer-events-none absolute bottom-4 left-4 z-10 w-[212px] rounded-[12px] border border-line-strong/70 bg-bg/80 p-2.5 backdrop-blur">
      <div className="mono flex items-center justify-between text-[9px] uppercase tracking-[0.14em] text-faint">
        <span>minimap</span>
        <span className="text-accent">travel</span>
      </div>
      <svg
        viewBox={`${x} ${z} ${w} ${d}`}
        className="mt-1.5 h-[138px] w-full"
        preserveAspectRatio="xMidYMid meet"
      >
        <rect
          x={x + pad}
          y={z + pad}
          width={w - pad * 2}
          height={d - pad * 2}
          fill="rgba(255,255,255,0.02)"
          stroke="rgba(255,255,255,0.16)"
          strokeWidth={0.2}
        />
        {travel.districts.map((district) => {
          const label = district.owner ? `${district.owner}/${district.name}` : district.name
          const here = label === travel.nearby
          const fill = district.accent
          const fillOpacity = here ? 0.5 : 0.18
          const strokeOpacity = here ? 0.9 : 0.4
          // The minimap draws the district's real, grown outline rather than a
          // box around it, so the map matches the city you are walking.
          if (district.outline.length >= 3) {
            return (
              <polygon
                key={label}
                points={district.outline.map((point) => `${point.x},${point.z}`).join(' ')}
                fill={fill}
                fillOpacity={fillOpacity}
                stroke={fill}
                strokeOpacity={strokeOpacity}
                strokeWidth={0.12}
              />
            )
          }
          return (
            <rect
              key={label}
              x={district.x - district.w / 2}
              y={district.z - district.d / 2}
              width={district.w}
              height={district.d}
              fill={fill}
              fillOpacity={fillOpacity}
              stroke={fill}
              strokeOpacity={strokeOpacity}
              strokeWidth={0.12}
            />
          )
        })}
        <line
          x1={travel.x}
          y1={travel.z}
          x2={travel.x + hx * reach}
          y2={travel.z + hz * reach}
          stroke="#ffe94a"
          strokeWidth={0.28}
          strokeLinecap="round"
        />
        <circle
          cx={travel.x}
          cy={travel.z}
          r={Math.max(0.45, reach * 0.28)}
          fill="#ffe94a"
          stroke="#1a1d1a"
          strokeWidth={0.1}
        />
      </svg>
      <p className="mono mt-1 truncate text-[9px] uppercase tracking-[0.12em] text-muted">
        {travel.nearby || 'between districts'}
      </p>
    </div>
  )
}

function compact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 10_000) return `${Math.round(value / 1000)}k`
  return value.toLocaleString('en-GB')
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

function formatSurveyed(stamp: string): string {
  const date = new Date(stamp)
  if (Number.isNaN(date.getTime())) return 'by github actions'
  return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
}
