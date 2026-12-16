import type { Connection } from '@/db.js'
import type { ContainerRelease } from '@/probes/docker.js'
import { asRows, fields, isoformat } from '@wizteros/server-common'

/* What each container last reported running, one row per container: its
   version and whether that is the newest image for its tag. Kept beside the
   samples rather than in them, since it only matters as it stands now and so
   has no history to keep. */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS container_versions (
    target     TEXT NOT NULL,
    name       TEXT NOT NULL,
    version    TEXT,
    up_to_date INTEGER,
    at         TEXT NOT NULL,
    PRIMARY KEY (target, name)
)
`

export const initDb = (connection: Connection): void => {
  connection.prepare(SCHEMA).run()
}

/** One container's release, by name. */
export type NamedRelease = ContainerRelease & Readonly<{ name: string }>

const flag = (value: boolean | null): number | null => (value === null ? null : value ? 1 : 0)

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
  releases,
}: {
  connection: Connection
  target: string
  at: Date
  releases: readonly NamedRelease[]
}): void => {
  connection.prepare('DELETE FROM container_versions WHERE target = ?').run(target)
  const insert = connection.prepare(
    'INSERT INTO container_versions (target, name, version, up_to_date, at) VALUES (?, ?, ?, ?, ?)',
  )
  const stamp = isoformat(at)
  releases.forEach(({ name, version, up_to_date }) =>
    insert.run(target, name, version, flag(up_to_date), stamp),
  )
}

/** One host's container releases by container name. */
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
        .prepare('SELECT name, version, up_to_date FROM container_versions WHERE target = ?')
        .all(target),
    ).map((row) => {
      const columns = fields(row)
      const upToDate = columns.numberOrNull('up_to_date')
      const release: ContainerRelease = {
        version: columns.textOrNull('version'),
        up_to_date: upToDate === null ? null : upToDate === 1,
      }
      return [columns.text('name'), release] as const
    }),
  )
