import { Logger } from '@nestjs/common'
import { isRecord } from '@wizteros/server-common'
import * as http from '@/transport/http.js'

const log = new Logger('fleet.registry')

/** Where an image reference is pulled from, and by which tag. */
export type ImageRef = Readonly<{
  registry: 'ghcr.io' | 'docker.io'
  repository: string
  tag: string
}>

/* The two registries every image on this fleet comes from. lscr.io is
   LinuxServer's front for ghcr.io, which serves the same images under
   linuxserver/, so it is asked there rather than through the redirecting front. */
const REGISTRY_ALIASES: Readonly<Record<string, ImageRef['registry']>> = {
  'ghcr.io': 'ghcr.io',
  'lscr.io': 'ghcr.io',
  'docker.io': 'docker.io',
  'index.docker.io': 'docker.io',
}

// A first segment names a registry only when it looks like a host, which is
// how Docker itself tells `ghcr.io/app` from a Docker Hub user's `user/app`.
const isRegistryHost = (segment: string): boolean =>
  segment.includes('.') || segment.includes(':') || segment === 'localhost'

/**
 * Where an image reference points, or null when there is no newer image to
 * ask about: an image id, a digest pin, or a registry other than the two
 * checked. A local build such as `wizteros-fleet-monitor` parses as Docker Hub
 * and is answered there with a refusal, which reads as unknown too.
 */
export const parseReference = (image: string): ImageRef | null => {
  if (image.startsWith('sha256:') || image.includes('@')) {
    return null
  }
  const segments = image.split('/')
  const first = segments[0] ?? ''
  const hosted = segments.length > 1 && isRegistryHost(first)
  const registry = hosted ? REGISTRY_ALIASES[first] : 'docker.io'
  if (registry === undefined) {
    return null
  }
  const path = (hosted ? segments.slice(1) : segments).join('/')
  const colon = path.lastIndexOf(':')
  const name = colon === -1 ? path : path.slice(0, colon)
  const tag = colon === -1 ? 'latest' : path.slice(colon + 1)
  if (name === '' || tag === '') {
    return null
  }
  // Docker Hub's official images live under library/
  const repository = registry === 'docker.io' && !name.includes('/') ? `library/${name}` : name
  return { registry, repository, tag }
}

const API: Readonly<Record<ImageRef['registry'], string>> = {
  'ghcr.io': 'https://ghcr.io',
  'docker.io': 'https://registry-1.docker.io',
}

const tokenUrl = ({ registry, repository }: ImageRef): string =>
  registry === 'ghcr.io'
    ? `https://ghcr.io/token?scope=repository:${repository}:pull`
    : `https://auth.docker.io/token?service=registry.docker.io&scope=repository:${repository}:pull`

const MANIFEST_TYPES = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ')

// Every docker host on the fleet is x86_64, so a multi-arch tag is read for
// linux/amd64, the image those hosts actually pulled.
const PLATFORM = { os: 'linux', architecture: 'amd64' } as const

const textAt = ({ value, key }: { value: unknown; key: string }): string | null => {
  const found: unknown = isRecord(value) ? value[key] : undefined
  return typeof found === 'string' ? found : null
}

const amd64Digest = (manifests: readonly unknown[]): string | null =>
  manifests
    .filter(isRecord)
    .filter(
      ({ platform }) =>
        textAt({ value: platform, key: 'os' }) === PLATFORM.os &&
        textAt({ value: platform, key: 'architecture' }) === PLATFORM.architecture,
    )
    .map((manifest) => textAt({ value: manifest, key: 'digest' }))
    .find((digest) => digest !== null) ?? null

/**
 * The image id the tag points at today: the digest of its config blob, which
 * is what Docker reports as a container's `ImageID`, so comparing the two says
 * whether a newer image was published under the same tag. Null when the
 * registry cannot say (unknown repository, no amd64 image, a failed request).
 */
export const latestImageId = async ({
  ref,
  get = http.send,
  signal = null,
}: {
  ref: ImageRef
  get?: http.Send
  signal?: AbortSignal | null
}): Promise<string | null> => {
  const auth = await http.getJson({ url: tokenUrl(ref), get, signal })
  const token = auth.ok ? textAt({ value: auth.payload, key: 'token' }) : null
  if (token === null) {
    return null
  }
  const manifest = (reference: string) =>
    http.getJson({
      url: `${API[ref.registry]}/v2/${ref.repository}/manifests/${reference}`,
      headers: { Authorization: `Bearer ${token}`, Accept: MANIFEST_TYPES },
      get,
      signal,
    })
  const top = await manifest(ref.tag)
  if (!top.ok || !isRecord(top.payload)) {
    return null
  }
  const listed = top.payload.manifests
  const single = Array.isArray(listed)
    ? await (async () => {
        const digest = amd64Digest(listed)
        return digest === null ? null : await manifest(digest)
      })()
    : top
  if (single === null || !single.ok) {
    return null
  }
  const config: unknown = isRecord(single.payload) ? single.payload.config : undefined
  return textAt({ value: config, key: 'digest' })
}

/* How long one answer stands: a known image id for six hours, since images
   are not republished by the minute, and a failed lookup for fifteen minutes,
   so a registry blip is retried soon while a local build that no registry
   knows is not asked about every tick. */
const KNOWN_FOR_MS = 6 * 60 * 60 * 1000
const UNKNOWN_FOR_MS = 15 * 60 * 1000

/**
 * The newest image id for a reference: a string when known, null when the
 * registry could not say, undefined when nobody has asked yet.
 */
export type LatestImage = (image: string) => string | null | undefined

/** The answer when no registry is asked, which is every test that does not care. */
export const noRegistry: LatestImage = () => undefined

type Entry = Readonly<{ id: string | null; until: number }>

/**
 * A `LatestImage` that answers from memory and refreshes in the background.
 *
 * A vitals tick never waits on a registry: a missing or expired entry queues
 * one lookup and the tick reads whatever is there now, so the first answers
 * land a few ticks after boot. Lookups run one at a time, because the first
 * tick asks about every image at once and a registry throttles that burst
 * (measured 2026-12-15: every ghcr.io lookup of the first tick came back
 * empty). `lookup` and `now` are parameters for a test.
 */
export const registryCache = ({
  lookup,
  now = Date.now,
}: {
  lookup: (ref: ImageRef) => Promise<string | null>
  now?: () => number
}): LatestImage => {
  const entries = new Map<string, Entry>()
  const pending = new Set<string>()
  // the lookup queue: each one starts when the one before it has settled
  let queue: Promise<void> = Promise.resolve()
  const ask = async ({ image, ref }: { image: string; ref: ImageRef }): Promise<void> => {
    const id = await lookup(ref).catch((error: unknown) => {
      log.warn(`registry lookup for ${image} failed: ${String(error)}`)
      return null
    })
    entries.set(image, { id, until: now() + (id === null ? UNKNOWN_FOR_MS : KNOWN_FOR_MS) })
    pending.delete(image)
  }
  return (image) => {
    const ref = parseReference(image)
    if (ref === null) {
      return null
    }
    const entry = entries.get(image)
    if ((entry === undefined || entry.until <= now()) && !pending.has(image)) {
      // not awaited: the tick reads what is known now, and `ask` never rejects
      pending.add(image)
      queue = queue.then(() => ask({ image, ref }))
    }
    return entry?.id
  }
}
