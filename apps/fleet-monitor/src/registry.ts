import { isRecord } from '@wizteros/server-common'
import * as containerVersions from '@/containerVersions.js'
import { session } from '@/db.js'
import { splitReference } from '@/imageReference.js'
import { initDb } from '@/schema.js'
import { every } from '@/tasks.js'
import * as http from '@/transport/http.js'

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

/**
 * Where an image reference points, or null when there is no newer image to
 * ask about: an image id, a digest pin, or a registry other than the two
 * checked. A local build such as `wizteros-fleet-monitor` parses as Docker Hub
 * and is answered there with a refusal, which reads as unknown too.
 */
export const parseReference = (image: string): ImageRef | null => {
  const reference = splitReference(image)
  if (reference === null || reference.pinned) {
    return null
  }
  const registry = reference.host === null ? 'docker.io' : REGISTRY_ALIASES[reference.host]
  if (registry === undefined) {
    return null
  }
  // Docker Hub's official images live under library/
  const repository =
    registry === 'docker.io' && !reference.path.includes('/')
      ? `library/${reference.path}`
      : reference.path
  return { registry, repository, tag: reference.tag ?? 'latest' }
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

// How often the loop looks for references whose answer is missing or
// expired. How long an answer stands is containerVersions' to say.
export const REGISTRY_INTERVAL = 5 * 60

/**
 * Ask the registry about every reference that is due, one question at a time:
 * the first round asks about every image at once, and a registry throttles that
 * burst (measured 2026-12-15: every ghcr.io lookup of a parallel first round
 * came back empty). Each answer lands in its own session, so a round cut short
 * keeps what it already learned.
 */
export const runRound = async ({
  path,
  now,
  get = http.send,
  signal = null,
}: {
  path: string
  now: Date
  get?: http.Send
  signal?: AbortSignal | null
}): Promise<void> => {
  const due = session({
    path,
    mode: 'read',
    work: (connection) => containerVersions.dueImages({ connection, now }),
  })
  await due.reduce(async (previous: Promise<void>, image) => {
    await previous
    const ref = parseReference(image)
    const latestId = ref === null ? null : await latestImageId({ ref, get, signal })
    session({
      path,
      work: (connection) =>
        containerVersions.recordLatest({ connection, image, latestId, at: now }),
    })
  }, Promise.resolve())
}

/**
 * A round every REGISTRY_INTERVAL until `signal` aborts. A vitals tick never
 * waits on a registry: the collector records which image each container runs,
 * and this loop records what each reference points at now, on its own clock.
 */
export const runForever = async ({
  path,
  signal = new AbortController().signal,
  get = http.send,
}: {
  path: string
  signal?: AbortSignal
  get?: http.Send
}): Promise<void> => {
  initDb(path)
  await every({
    seconds: REGISTRY_INTERVAL,
    signal,
    round: () => runRound({ path, now: new Date(), get, signal }),
  })
}
