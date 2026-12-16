import type { Connection } from '@/db.js'
import type { ContainerRelease, ContainerState } from '@/probes/docker.js'
import { addSeconds, asRows, fields, isoformat } from '@wizteros/server-common'

/* What each container runs, one row per container, and what each image
   reference points at in its registry now, one row per reference. Whether a
   container is up to date is the two compared when read, so the collector only
   records what it saw and the registry loop only what it was told, and neither
   waits on the other. Kept beside the samples rather than in them, since both
   only matter as they stand now. */
const CONTAINERS_SCHEMA = `
CREATE TABLE IF NOT EXISTS container_versions (
    target   TEXT NOT NULL,
    name     TEXT NOT NULL,
    version  TEXT,
    image    TEXT NOT NULL,
    image_id TEXT NOT NULL,
    at       TEXT NOT NULL,
    PRIMARY KEY (target, name)
)
`

const LATEST_SCHEMA = `
CREATE TABLE IF NOT EXISTS image_latest (
    image      TEXT PRIMARY KEY,
    latest_id  TEXT,
    checked_at TEXT NOT NULL
)
`

export const initDb = (connection: Connection): void => {
  connection.prepare(CONTAINERS_SCHEMA).run()
  connection.prepare(LATEST_SCHEMA).run()
}

/**
 * Replace one host's rows with what this tick observed.
 *
 * Called only with a container list the collector actually read, so a removed
 * container's row goes with it.
 */
export const writeVersions = ({
  connection,
  target,
  at,
  states,
}: {
  connection: Connection
  target: string
  at: Date
  states: readonly ContainerState[]
}): void => {
  connection.prepare('DELETE FROM container_versions WHERE target = ?').run(target)
  const insert = connection.prepare(
    'INSERT INTO container_versions (target, name, version, image, image_id, at) VALUES (?, ?, ?, ?, ?, ?)',
  )
  const stamp = isoformat(at)
  states.forEach(({ name, version, image, image_id }) =>
    insert.run(target, name, version, image, image_id, stamp),
  )
}

/**
 * One host's container releases by container name. Up to date when the image
 * a container runs is the one its reference points at now; unknown until the
 * registry has answered for that reference, or when it could not.
 */
export const versionsOf = ({
  connection,
  target,
}: {
  connection: Connection
  target: string
}): Readonly<Record<string, ContainerRelease>> =>
  Object.fromEntries(
    asRows(
      connection
        .prepare(
          'SELECT container_versions.name, container_versions.version, container_versions.image_id, ' +
            'image_latest.latest_id FROM container_versions ' +
            'LEFT JOIN image_latest ON image_latest.image = container_versions.image ' +
            'WHERE container_versions.target = ?',
        )
        .all(target),
    ).map((row) => {
      const columns = fields(row)
      const latest = columns.textOrNull('latest_id')
      const running = columns.text('image_id')
      const release: ContainerRelease = {
        version: columns.textOrNull('version'),
        up_to_date: latest === null || running === '' ? null : latest === running,
      }
      return [columns.text('name'), release] as const
    }),
  )

/* How long one registry answer stands: a known image id for six hours, since
   images are not republished by the minute, and an unknown one for fifteen
   minutes, so a registry blip is retried soon while a local build no registry
   knows is not asked about every round. */
const KNOWN_FOR_SECONDS = 6 * 60 * 60
const UNKNOWN_FOR_SECONDS = 15 * 60

/** Every image reference a container runs whose registry answer is missing or expired. */
export const dueImages = ({
  connection,
  now,
}: {
  connection: Connection
  now: Date
}): readonly string[] =>
  asRows(
    connection
      .prepare(
        'SELECT DISTINCT container_versions.image FROM container_versions ' +
          'LEFT JOIN image_latest ON image_latest.image = container_versions.image ' +
          'WHERE image_latest.checked_at IS NULL ' +
          'OR (image_latest.latest_id IS NOT NULL AND image_latest.checked_at < ?) ' +
          'OR (image_latest.latest_id IS NULL AND image_latest.checked_at < ?) ' +
          'ORDER BY container_versions.image',
      )
      .all(
        isoformat(addSeconds({ at: now, seconds: -KNOWN_FOR_SECONDS })),
        isoformat(addSeconds({ at: now, seconds: -UNKNOWN_FOR_SECONDS })),
      ),
  ).map((row) => fields(row).text('image'))

/** What `image` points at in its registry now, or null when the registry could not say. */
export const recordLatest = ({
  connection,
  image,
  latestId,
  at,
}: {
  connection: Connection
  image: string
  latestId: string | null
  at: Date
}): void => {
  connection
    .prepare(
      'INSERT INTO image_latest (image, latest_id, checked_at) VALUES (?, ?, ?) ' +
        'ON CONFLICT(image) DO UPDATE SET latest_id = excluded.latest_id, checked_at = excluded.checked_at',
    )
    .run(image, latestId, isoformat(at))
}
