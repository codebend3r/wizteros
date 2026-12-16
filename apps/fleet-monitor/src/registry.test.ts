import { afterEach, describe, expect, it } from 'vitest'
import { session } from '@/db.js'
import { type ImageRef, latestImageId, parseReference, runRound } from '@/registry.js'
import * as containerVersions from '@/containerVersions.js'
import { initDb } from '@/schema.js'
import { removeTempDirs, tempDbPath } from '@/test/support.js'
import type { Send } from '@/transport/http.js'

describe('parseReference', () => {
  it('reads the references the fleet pulls', () => {
    // references measured on the fleet 2026-12-15
    expect(parseReference('lscr.io/linuxserver/radarr:latest')).toEqual({
      registry: 'ghcr.io',
      repository: 'linuxserver/radarr',
      tag: 'latest',
    })
    expect(parseReference('ghcr.io/pennydreadful/bookshelf:hardcover')).toEqual({
      registry: 'ghcr.io',
      repository: 'pennydreadful/bookshelf',
      tag: 'hardcover',
    })
    expect(parseReference('tecnativa/docker-socket-proxy')).toEqual({
      registry: 'docker.io',
      repository: 'tecnativa/docker-socket-proxy',
      tag: 'latest',
    })
    expect(parseReference('nginx:1.28.0-alpine')).toEqual({
      registry: 'docker.io',
      repository: 'library/nginx',
      tag: '1.28.0-alpine',
    })
  })

  it('has nothing to ask about an image id, a digest pin or another registry', () => {
    expect(parseReference('sha256:5ab895b4ac17')).toBeNull()
    expect(parseReference('ghcr.io/app@sha256:5ab895b4ac17')).toBeNull()
    expect(parseReference('registry.local:5000/app:2.1')).toBeNull()
  })
})

const RADARR: ImageRef = { registry: 'ghcr.io', repository: 'linuxserver/radarr', tag: 'latest' }

/** A registry answering from a table of url to JSON body; anything else is a 404. */
const fakeRegistry = (answers: Readonly<Record<string, unknown>>): Send => {
  return async ({ url }) => {
    const body = answers[url]
    return body === undefined
      ? { status: 404, body: '{}' }
      : { status: 200, body: JSON.stringify(body) }
  }
}

const TOKEN_URL = 'https://ghcr.io/token?scope=repository:linuxserver/radarr:pull'
const MANIFESTS = 'https://ghcr.io/v2/linuxserver/radarr/manifests'

describe('latestImageId', () => {
  it('follows a multi-arch tag to the amd64 config digest', async () => {
    const get = fakeRegistry({
      [TOKEN_URL]: { token: 'tok' },
      [`${MANIFESTS}/latest`]: {
        manifests: [
          { digest: 'sha256:arm', platform: { os: 'linux', architecture: 'arm64' } },
          { digest: 'sha256:amd', platform: { os: 'linux', architecture: 'amd64' } },
        ],
      },
      [`${MANIFESTS}/sha256:amd`]: { config: { digest: 'sha256:config' } },
    })

    expect(await latestImageId({ ref: RADARR, get })).toBe('sha256:config')
  })

  it('reads a single-arch manifest directly', async () => {
    const get = fakeRegistry({
      [TOKEN_URL]: { token: 'tok' },
      [`${MANIFESTS}/latest`]: { config: { digest: 'sha256:config' } },
    })

    expect(await latestImageId({ ref: RADARR, get })).toBe('sha256:config')
  })

  it('cannot say for a repository the registry does not know', async () => {
    const get = fakeRegistry({ [TOKEN_URL]: { token: 'tok' } })

    expect(await latestImageId({ ref: RADARR, get })).toBeNull()
  })
})

describe('runRound', () => {
  afterEach(() => removeTempDirs())

  const NOW = new Date(Date.UTC(2026, 11, 15, 20, 0, 0))

  /** A fleet file holding one meleys container per image, each running `sha256:running`. */
  const fleetWith = (images: readonly string[]): string => {
    const path = tempDbPath()
    initDb(path)
    session({
      path,
      work: (connection) =>
        containerVersions.writeVersions({
          connection,
          target: 'host:meleys',
          at: NOW,
          states: images.map((image, index) => ({
            name: `app${index}`,
            running: true,
            health: 'none',
            version: null,
            image,
            image_id: 'sha256:running',
          })),
        }),
    })
    return path
  }

  const freshness = (path: string) =>
    session({
      path,
      mode: 'read',
      work: (connection) =>
        Object.values(containerVersions.versionsOf({ connection, target: 'host:meleys' })).map(
          ({ up_to_date }) => up_to_date,
        ),
    })

  it('records what each reference points at, so containers read as current or behind', async () => {
    const path = fleetWith(['lscr.io/linuxserver/radarr:latest'])
    const get = fakeRegistry({
      [TOKEN_URL]: { token: 'tok' },
      [`${MANIFESTS}/latest`]: { config: { digest: 'sha256:newer' } },
    })

    expect(freshness(path)).toEqual([null])
    await runRound({ path, now: NOW, get })

    expect(freshness(path)).toEqual([false])
  })

  it('asks one registry question at a time, and once per reference', async () => {
    const path = fleetWith([
      'lscr.io/linuxserver/radarr:latest',
      'lscr.io/linuxserver/sonarr:latest',
      'lscr.io/linuxserver/radarr:latest',
    ])
    let inFlight = 0
    let most = 0
    const asked: string[] = []
    const get: Send = async ({ url }) => {
      inFlight += 1
      most = Math.max(most, inFlight)
      asked.push(url)
      await new Promise((resolve) => setTimeout(resolve, 0))
      inFlight -= 1
      return { status: 404, body: '{}' }
    }

    await runRound({ path, now: NOW, get })

    expect(most).toBe(1)
    // one token request per distinct reference; the 404 ends each lookup there
    expect(asked.filter((url) => url.includes('/token'))).toHaveLength(2)
  })

  it('leaves a fresh answer alone until it expires', async () => {
    const path = fleetWith(['lscr.io/linuxserver/radarr:latest'])
    let asked = 0
    const get: Send = async () => {
      asked += 1
      return { status: 404, body: '{}' }
    }

    await runRound({ path, now: NOW, get })
    await runRound({ path, now: new Date(NOW.getTime() + 60_000), get })
    expect(asked).toBe(1)

    // an unknown answer stands fifteen minutes
    await runRound({ path, now: new Date(NOW.getTime() + 16 * 60_000), get })
    expect(asked).toBe(2)
  })
})
