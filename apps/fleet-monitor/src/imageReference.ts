/**
 * An image reference as Docker reads one: `[host/]path[:tag][@digest]`.
 * `host` is null for Docker Hub's implicit registry, `tag` null when none is
 * written, and `pinned` says a digest fixes the image whatever the tag says.
 */
export type ImageReference = Readonly<{
  host: string | null
  path: string
  tag: string | null
  pinned: boolean
}>

// A first segment names a registry only when it looks like a host, which is
// how Docker itself tells `ghcr.io/app` from a Docker Hub user's `user/app`.
const isRegistryHost = (segment: string): boolean =>
  segment.includes('.') || segment.includes(':') || segment === 'localhost'

/**
 * Split an image reference, or null for one that is not a reference at all:
 * an empty string, or the bare image id (`sha256:…`) a container shows once
 * its tag has moved on. Only the part after the last `/` can carry the tag, so
 * a registry port (`host:5000/app`) is never taken for one.
 */
export const splitReference = (image: string): ImageReference | null => {
  if (image === '' || image.startsWith('sha256:')) {
    return null
  }
  const at = image.indexOf('@')
  const named = at === -1 ? image : image.slice(0, at)
  const segments = named.split('/')
  const first = segments[0] ?? ''
  const hosted = segments.length > 1 && isRegistryHost(first)
  const rest = (hosted ? segments.slice(1) : segments).join('/')
  const colon = rest.lastIndexOf(':')
  const path = colon === -1 ? rest : rest.slice(0, colon)
  const tag = colon === -1 ? null : rest.slice(colon + 1)
  if (path === '' || tag === '') {
    return null
  }
  return { host: hosted ? first : null, path, tag, pinned: at !== -1 }
}
