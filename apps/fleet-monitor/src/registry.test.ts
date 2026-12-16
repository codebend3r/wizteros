import { describe, expect, it } from 'vitest'
import { type ImageRef, latestImageId, parseReference, registryCache } from '@/registry.js'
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

describe('registryCache', () => {
  it('answers from memory once the lookup lands, and looks up once', async () => {
    const asked: ImageRef[] = []
    const latest = registryCache({
      lookup: async (ref) => {
        asked.push(ref)
        return 'sha256:config'
      },
    })

    expect(latest('lscr.io/linuxserver/radarr:latest')).toBeUndefined()
    expect(latest('lscr.io/linuxserver/radarr:latest')).toBeUndefined()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(latest('lscr.io/linuxserver/radarr:latest')).toBe('sha256:config')
    expect(asked).toEqual([RADARR])
  })

  it('asks again once the answer has expired', async () => {
    let clock = 0
    let asked = 0
    const latest = registryCache({
      lookup: async () => {
        asked += 1
        return 'sha256:config'
      },
      now: () => clock,
    })

    latest('lscr.io/linuxserver/radarr:latest')
    await new Promise((resolve) => setTimeout(resolve, 0))
    clock += 7 * 60 * 60 * 1000
    latest('lscr.io/linuxserver/radarr:latest')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(asked).toBe(2)
  })

  it('asks one registry question at a time', async () => {
    let inFlight = 0
    let most = 0
    const latest = registryCache({
      lookup: async () => {
        inFlight += 1
        most = Math.max(most, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 0))
        inFlight -= 1
        return 'sha256:config'
      },
    })

    latest('lscr.io/linuxserver/radarr:latest')
    latest('lscr.io/linuxserver/sonarr:latest')
    latest('ghcr.io/seerr-team/seerr:latest')
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(most).toBe(1)
    expect(latest('ghcr.io/seerr-team/seerr:latest')).toBe('sha256:config')
  })

  it('answers null without asking for a reference it cannot check', () => {
    const latest = registryCache({
      lookup: async () => {
        throw new Error('must not be asked')
      },
    })

    expect(latest('sha256:5ab895b4ac17')).toBeNull()
  })
})
