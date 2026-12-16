import { useId, type ReactNode } from 'react'
import { Icon, type IconName } from '@/components/Icon/Icon'
import { IconTile, type IconTileTone } from '@/components/IconTile/IconTile'
import {
  formatAge,
  formatBytes,
  type FleetContainer,
  type FleetHost,
  type HostStatus,
} from '@/lib/fleetApi'
import styles from '@/pages/Fleet/HostCard.module.scss'

type HostCardProps = {
  readonly host: FleetHost
  /** The series class binding this host to its CPU-chart colour; the card
      border and header band wear it so card and line read as the same host at
      a glance. */
  readonly className?: string
}

/* Every card carries a status word, so a missing pill never has to be read as
   a verdict. A warn host says only that it needs attention: which reading
   crossed the line is the monitor's call, and the disk and load figures below
   are where it shows.

   The tile restates the word beside it. Never collected is an absence, not a
   health, so it wears the muted tone: a green tile on it would let a reader's
   eye file the card as fine before the word said otherwise. */
const STATUS: Record<HostStatus, { label: string; icon: IconName; tone: IconTileTone }> = {
  ok: { label: 'Healthy', icon: 'check', tone: 'ok' },
  warn: { label: 'Needs attention', icon: 'warn', tone: 'warn' },
  unknown: { label: 'Not collected', icon: 'help', tone: 'muted' },
}

/* The status word is computed from disk and load, and disk is a slow-tier
   metric: on a host whose slow probe died it is as frozen as the numbers under
   it. Say so in the word itself, so the most prominent text on the card cannot
   assert the present tense while the note below scopes only the readings. */
const STALE_STATUS_SUFFIX = ' as of the last reading'

/* The monitor names the family that fell silent in its own metric namespace.
   These are the same words a reader already sees on the card, so the note
   reads as English rather than as a key out of the database. */
const FAMILY_LABEL: Record<string, string> = {
  container: 'container state',
  cpu: 'CPU',
  disk: 'disk',
  gpu: 'GPU',
  inotify: 'inotify',
  load: 'load',
  mem: 'memory',
  net: 'network',
  procs: 'process counts',
  temp: 'temperature',
  uptime: 'uptime',
}

/** What to call the silent family. Unmapped families print their raw name:
    the monitor gains metrics faster than this map does, and "cpu2" is still a
    truthful answer to what stopped reporting. */
const familyLabel = (family: string): string => FAMILY_LABEL[family] ?? family

/** A container's state in words.
 *
 * A container with no healthcheck gets a bare "Up" and no health claim either
 * way: "Up, healthy" would assert a check passed that was never run, and "Up,
 * unhealthy" would assert one failed. Most containers on this fleet declare no
 * healthcheck at all, so this is the common case, not the edge one.
 */
const containerLabel = (container: FleetContainer): string => {
  if (!container.up) return 'Down'
  if (!container.has_healthcheck) return 'Up'
  return container.healthy ? 'Up, healthy' : 'Up, unhealthy'
}

/** Whether a container runs the newest image its tag points at, as an
    emoji with a spoken name. Nothing when that could not be checked. */
const FRESHNESS = {
  current: { emoji: '✅', label: 'up to date' },
  behind: { emoji: '❌', label: 'update available' },
} as const

/** A container's short version and its freshness mark, either of which may be unknown. */
const ContainerRelease = ({ container }: { container: FleetContainer }) => {
  const { version, up_to_date: upToDate } = container
  if (version === null && upToDate === null) return null
  const freshness = upToDate === null ? null : FRESHNESS[upToDate ? 'current' : 'behind']
  return (
    <span className={styles.containerVersion}>
      {version !== null && (
        <>
          <span className={styles.srOnly}>version </span>
          {version}
        </>
      )}
      {freshness !== null && (
        <span role="img" aria-label={freshness.label} title={freshness.label}>
          {freshness.emoji}
        </span>
      )}
    </span>
  )
}

/** What the collapsed roster says about itself.
 *
 * An absent roster is not an empty one: a Docker endpoint that is not
 * reporting is missing data, and printing "0 up" over it would read as a host
 * deliberately running nothing. Down containers are counted into the summary
 * so shutting the section hides the names, never the problem.
 */
const containerTally = (containers: readonly FleetContainer[]): string => {
  if (containers.length === 0) return 'not collected'
  const down = containers.filter((container) => !container.up).length
  return down > 0 ? `${containers.length}, ${down} down` : `${containers.length} up`
}

/** One reading, split into the figure a reader scans for and the qualifier
 *  that scopes it.
 *
 * The two used to be one string ("22% of 31.3 GB"), which set the number and
 * its denominator at the same size and left neither one scannable. They are
 * separate nodes so the figure can carry the weight and the qualifier can step
 * back out of the way.
 */
type Reading = {
  readonly value: string
  /** Empty when the reading needs no scoping; the line is then not rendered. */
  readonly context: string
  /** A finding on the context line, set ahead of the scope in body colour
      where the scope alone renders muted: the disk row's "2.5 TB free". */
  readonly finding?: string
  /** A machine name opening the scope, set in mono like every other
      machine-reported name on the card: the disk row's mount. */
  readonly scopeName?: string
}

/** A usage reading, with its absolute size where the collector recorded one.
    An absent percentage takes no qualifier: "of 83.7 TB" under a dash would
    describe a disk whose fullness is exactly what is missing. */
const usageReading = ({
  percent,
  total,
}: {
  percent: number | null
  total: number | null
}): Reading => {
  if (percent === null) return { value: '--', context: '' }
  return { value: `${percent}%`, context: total === null ? '' : `of ${formatBytes(total)}` }
}

/** The disk reading: the memory reading plus the finding the fleet is actually
    watched for. The percentage stays the figure, but "how much room is left"
    is what an operator does arithmetic for, so the free space is printed
    rather than left as an exercise, named to the volume it describes. Absent
    free space is absent: a figure derived from the rounded percentage would
    claim a precision the monitor never reported. */
const diskReading = ({
  percent,
  total,
  available,
  mount,
}: {
  percent: number | null
  total: number | null
  available: number | null
  mount: string
}): Reading => {
  const base = usageReading({ percent, total })
  return {
    ...base,
    /* the mount names which volume the total describes, so it goes wherever
       the total does */
    ...(base.context.length > 0 && { scopeName: mount }),
    ...(percent !== null && available !== null && { finding: `${formatBytes(available)} free` }),
  }
}

/** How far along its track the bar is drawn. Clamped, so a reading outside the
    scale stays inside the track instead of overflowing it. */
const barWidth = (percent: number): string => `${Math.max(0, Math.min(percent, 100))}%`

/** A qualification beside the readings, led by a warning mark.
 *
 * The mark is decoration: the sentence is the warning, and it opens with the
 * word that names the problem, so a reader who never sees the triangle loses
 * nothing.
 */
const Note = ({ children }: { readonly children: ReactNode }) => (
  <p className={styles.note}>
    <Icon name="warn" className={styles.noteMark} />
    <span>{children}</span>
  </p>
)

type StatProps = {
  readonly label: string
  /** The glyph on the tile beside the label, in the host's colour. */
  readonly icon: IconName
  readonly reading: Reading
  /** The share the meter fills, or null for a reading with no meter. Only the
      two capacity readings carry one: a bar under a load average would need a
      ceiling this card has no business inventing, and a bar under 100% uptime
      would be full on every card in the fleet. */
  readonly meterPercent: number | null
}

/** One reading as one row: the tile and label name it, the figure answers it
    hard right on the same line, and the meter and qualifier hang under the
    figure across the row's full width. The label and the qualifier recede so
    the figure can be the thing the eye lands on; the tile ahead of them is a
    faster handle on the label, not a fourth tier. */
const Stat = ({ label, icon, reading, meterPercent }: StatProps) => (
  <div className={styles.stat}>
    <IconTile name={icon} tone="series" size="lg" className={styles.statTile} />
    <dt className={styles.statLabel}>{label}</dt>
    {/* display: contents, so the figure can share the label's grid row while
      the meter and context line span the columns beneath them */}
    <dd className={styles.statValue}>
      <span className={styles.figure}>{reading.value}</span>
      {/* The meter restates the percentage printed beside it, so it is a second
        reading of one fact rather than the only one, and it is hidden from the
        accessibility tree instead of repeating that number there. It carries
        no judgment of its own either: how full is too full is the monitor's
        call, not this card's. */}
      {meterPercent !== null && (
        <span className={styles.meter} aria-hidden="true">
          <span className={styles.meterFill} style={{ width: barWidth(meterPercent) }} />
        </span>
      )}
      {(!!reading.finding || reading.context.length > 0) && (
        <span className={styles.contextRow}>
          {!!reading.finding && <span className={styles.finding}>{reading.finding}</span>}
          {reading.context.length > 0 && (
            <span className={styles.qualifier}>
              {!!reading.scopeName && (
                <>
                  <span className={styles.scopeName}>{reading.scopeName}</span>
                  {' · '}
                </>
              )}
              {reading.context}
            </span>
          )}
        </span>
      )}
    </dd>
  </div>
)

export const HostCard = ({ host, className }: HostCardProps) => {
  /* A never-collected host is already unqualified-proof: its label is the
     absence itself. Only a collected host can carry a stale present tense. */
  const staleStatus = host.status !== 'unknown' && host.metrics_stale
  const status = STATUS[host.status]
  /* One text node, not a word plus a decorative span: the qualification has to
     be part of the status itself, not something a reader can visually skip. */
  const statusText = `${status.label}${staleStatus ? STALE_STATUS_SUFFIX : ''}`
  /* The core count is observed, not assumed, so it is worth showing: it is
     what the load figure above it was divided by. */
  const coreContext =
    host.cores === null ? '' : `${host.cores} ${host.cores === 1 ? 'core' : 'cores'}`
  const hasFooter = host.has_gpu || host.has_docker
  const consoleHintId = useId()

  return (
    <article
      className={className ? `${styles.card} ${className}` : styles.card}
      data-status={host.status}
    >
      <header className={styles.header}>
        <h3 className={styles.name}>
          {/* The whole card is the link: the anchor's overlay stretches over the
            card, so a click anywhere opens the host's console, while the name
            stays the one focusable, announced element. The containers
            disclosure sits above the overlay and keeps its own click. */}
          <a
            className={styles.consoleLink}
            href={host.console.url}
            target="_blank"
            rel="noopener noreferrer"
            /* a description rather than part of the name, so the heading and
               the link are both still called just the host's name */
            aria-describedby={consoleHintId}
          >
            {host.name}
            <Icon name="external" size={14} className={styles.consoleMark} />
          </a>
        </h3>
        <span id={consoleHintId} className={styles.srOnly}>
          Opens {host.console.name} in a new tab
        </span>
        <p className={styles.ip}>{host.ip}</p>
        {/* status is stated in text, never by color alone: the tile restates
          the word beside it and is hidden from the accessibility tree */}
        <p className={staleStatus ? `${styles.status} ${styles.statusStale}` : styles.status}>
          <IconTile name={status.icon} tone={status.tone} size="sm" />
          {statusText}
        </p>
      </header>

      <div className={styles.body}>
        {/* not "nothing has ever been recorded": after retention prunes a
          host's samples at 7 days this state is reached again, and the
          stronger claim would then be false */}
        {host.status === 'unknown' && (
          <Note>No current readings for this host. Every reading below is absent, not zero.</Note>
        )}

        {!!staleStatus && (
          <Note>
            {/* the age is absent when nothing reported inside the monitor's age
              window, or when a clock step left a reading stamped ahead of now;
              "unknown old" would be worse than saying it cannot be dated */}
            {host.stalest_family_age_seconds === null || host.stalest_family === null ? (
              'Stale readings: nothing on this host has reported recently enough to date these values.'
            ) : (
              <>
                {/* naming the family is the whole point of this sentence. It
                  used to blame disk and temperature every time, which was wrong
                  on every card where something else had stopped: meleys sat
                  behind "Disk and temperature refresh every 15 minutes" while
                  both were seven minutes old and a dead VPN counter was the
                  stale one. */}
                Stale readings: {familyLabel(host.stalest_family)} has not reported for{' '}
                {formatAge(host.stalest_family_age_seconds)}. Anything below that comes from it is
                history, not the present.
              </>
            )}
          </Note>
        )}

        {/* One reading per row, the metered pair leading because on this fleet
          the disk figures are the finding. The rows used to sit two to a line,
          which halved the card's height but left every figure competing with
          the one beside it and no room for the disk row to state its free
          space. */}
        <dl className={styles.stats}>
          <Stat
            label="Memory"
            icon="memory"
            reading={usageReading({
              percent: host.memory_percent,
              total: host.memory_total_bytes,
            })}
            meterPercent={host.memory_percent}
          />
          <Stat
            label="Disk"
            icon="disk"
            reading={diskReading({
              percent: host.disk_percent,
              total: host.disk_total_bytes,
              available: host.disk_available_bytes,
              mount: host.disk_mount,
            })}
            meterPercent={host.disk_percent}
          />
          <Stat
            label="Load / core"
            icon="gauge"
            reading={{
              value: host.load_per_core === null ? '--' : host.load_per_core.toFixed(2),
              context: coreContext,
            }}
            meterPercent={null}
          />
          <Stat
            label="Uptime"
            icon="pulse"
            // never measured is unknown, never a perfect score
            reading={{
              value: host.uptime_percent_24h === null ? 'Unknown' : `${host.uptime_percent_24h}%`,
              context: 'last 24 hours',
            }}
            meterPercent={null}
          />
        </dl>
      </div>

      {/* Everything a host either has or does not, kept out of the stat grid
        so the grid is the same four readings on every card. A GPU row sitting
        among the metrics used to shift the containers line down by one on the
        two hosts that have a render node, and nothing below it lined up
        across the row. */}
      {!!hasFooter && (
        <footer className={styles.footer}>
          {!!host.has_gpu && (
            <p className={styles.meta}>
              <IconTile name="gpu" tone="muted" size="sm" />
              <span className={styles.metaLabel}>GPU</span>
              <span className={styles.metaValue}>Intel iGPU present</span>
            </p>
          )}

          {!!host.has_docker && (
            <details className={styles.containers}>
              {/* The summary carries the count and the down tally, so collapsing
                hides the roster but never the finding: a host with something
                down, or with no container data at all, says so while shut. */}
              <summary className={styles.containersSummary}>
                <IconTile name="box" tone="muted" size="sm" />
                <span className={styles.metaLabel}>Containers</span>
                <span className={styles.metaValue}>{containerTally(host.containers)}</span>
                {/* drawn rather than left to the native marker, which
                  `display: grid` takes away from a summary */}
                <Icon name="chevron" size={12} strokeWidth={2} className={styles.chevron} />
              </summary>
              {host.containers.length > 0 ? (
                <ul className={styles.containerList}>
                  {host.containers.map((container) => (
                    <li key={container.name} className={styles.container}>
                      <span className={styles.containerName}>{container.name}</span>
                      <ContainerRelease container={container} />
                      <span className={styles.containerState}>{containerLabel(container)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <Note>
                  Container data not collected. The Docker endpoint is not reporting, so this is
                  missing data rather than a host with no containers.
                </Note>
              )}
            </details>
          )}
        </footer>
      )}
    </article>
  )
}
