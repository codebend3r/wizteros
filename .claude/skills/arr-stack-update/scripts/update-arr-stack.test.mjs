import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('./update-arr-stack.sh', import.meta.url))

const put = (path, body) => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, body)
}

const compose = ({ sonarr, radarr }) => `services:
  sonarr:
    image: lscr.io/linuxserver/sonarr:${sonarr}
  radarr:
    image: lscr.io/linuxserver/radarr:${radarr}
  sabnzbd:
    image: lscr.io/linuxserver/sabnzbd:latest
`

/* Stands in for docker on the NAS. A container is a file holding its image ID, a
   pulled tag is a file holding the ID it resolves to, and every call that changes
   something is logged, so a test can assert what happened and in which order. */
const fakeDocker = `#!/usr/bin/env bash
set -euo pipefail
args="$*"
tag_file() { printf '%s' "$FAKE/tags/$(printf '%s' "$1" | tr '/:' '__')"; }
ref_of() { sed -n "s#^ *image: *\\\\(.*/$1:.*\\\\)#\\\\1#p" "$FAKE/stack/docker-compose.yml"; }
log() { printf '%s\\n' "$*" >> "$FAKE/calls"; }
last="\${@: -1}"
case "$args" in
  'ps -q') ;;
  'ps -a '*status=exited*) ;;
  'ps -a '*)
    for s in sonarr radarr sabnzbd; do
      echo "$s|$s|westeroz|$FAKE/stack|$FAKE/stack/docker-compose.yml|0.0.0.0:80->80/tcp"
    done ;;
  'compose config --services') printf 'sonarr\\nradarr\\nsabnzbd\\n' ;;
  'compose config') cat "$FAKE/stack/docker-compose.yml" ;;
  'compose ps -aq '*) echo "$last" ;;
  'compose pull '*)
    log "$args"
    [ "$FAKE_FAIL" != pull ] || { echo 'manifest unknown' >&2; exit 1; }
    shift 2
    for s in "$@"; do ref="$(ref_of "$s")"; echo "new-$ref" > "$(tag_file "$ref")"; done ;;
  'compose up '*)
    log "$args"
    for s in "$@"; do
      [ ! -f "$FAKE/containers/$s" ] || cat "$(tag_file "$(ref_of "$s")")" > "$FAKE/containers/$s"
    done ;;
  'compose stop '*|'compose start '*|'image prune '*) log "$args" ;;
  'tag '*) log "$args"; echo "$2" > "$(tag_file "$3")" ;;
  'image inspect '*) cat "$(tag_file "$last")" ;;
  *'.Mounts'*) echo "$FAKE/config/$last" ;;
  *'.State.Status'*) echo running ;;
  *'{{.Image}}'*) cat "$FAKE/containers/$last" ;;
  'logs '*) echo 'Version 9.9.9.1' ;;
  *) echo "unexpected fake docker call: $args" >&2; exit 99 ;;
esac
`

const fixture = (t, { sonarr = 'latest', radarr = 'develop' } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'wz-arr-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'stack/docker-compose.yml')
  put(file, compose({ sonarr, radarr }))
  put(join(dir, 'calls'), '')
  mkdirSync(join(dir, 'tags'))
  ;['sonarr', 'radarr', 'sabnzbd'].forEach((s) => put(join(dir, 'containers', s), `old-${s}\n`))
  ;['sonarr', 'radarr'].forEach((s) => {
    put(join(dir, 'config', s, `${s}.db`), `${s} rows`)
    put(join(dir, 'config', s, 'config.xml'), '<Config/>')
  })
  const bin = join(dir, 'bin')
  put(join(bin, 'fake-docker'), fakeDocker)
  // The script calls docker by the literal path the sudoers rule names.
  put(
    join(bin, 'sudo'),
    '#!/bin/bash\n[ "$1 $2" = "-n /usr/local/bin/docker" ] || exit 1\nshift 2\nexec fake-docker "$@"\n',
  )
  put(join(bin, 'ssh'), '#!/bin/bash\nexec bash -c "${@: -1}"\n')
  put(join(bin, 'curl'), '#!/bin/bash\n[ "$FAKE_FAIL" = health ] && printf 500 || printf 200\n')
  put(join(bin, 'sleep'), '#!/bin/bash\nexit 0\n')
  readdirSync(bin).forEach((name) => chmodSync(join(bin, name), 0o755))
  const read = (path) => readFileSync(join(dir, path), 'utf8')
  return {
    dir,
    read,
    calls: () => read('calls').trim().split('\n').filter(Boolean),
    run: ({ flags = [], fail = '' } = {}) =>
      new Promise((resolve) => {
        const env = {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          WZ_MELEYS_SSH: 'fixture-only',
          FAKE: dir,
          FAKE_FAIL: fail,
        }
        const args = [script, 'meleys', '--timeout', '5', ...flags]
        execFile('/bin/bash', args, { env }, (error, stdout, stderr) =>
          resolve({ status: error?.code ?? 0, stdout, stderr }),
        )
      }),
    backups: () => readdirSync(join(dir, 'stack')).filter((name) => name.includes('.bak-')),
  }
}

const output = (result) => result.stdout + result.stderr

describe('update-arr-stack', { concurrency: 4 }, () => {
  test('a beta service on another tag moves to develop, and nothing else in the file does', async (t) => {
    const f = fixture(t)
    const result = await f.run()
    assert.equal(result.status, 0, output(result))
    assert.equal(
      f.read('stack/docker-compose.yml'),
      compose({ sonarr: 'develop', radarr: 'develop' }),
    )
    assert.equal(f.backups().length, 1)
    assert.equal(
      f.read(join('stack', f.backups()[0])),
      compose({ sonarr: 'latest', radarr: 'develop' }),
    )
    assert.equal(f.read('containers/sonarr'), 'new-lscr.io/linuxserver/sonarr:develop\n')
    assert.match(result.stdout, /moved to the beta channel: sonarr\n/)
  })

  test('beta databases are copied while stopped, before the recreate', async (t) => {
    const f = fixture(t)
    const result = await f.run()
    assert.equal(result.status, 0, output(result))
    assert.deepEqual(f.calls(), [
      'compose pull sonarr radarr sabnzbd',
      'compose stop -t 60 sonarr',
      'compose stop -t 60 radarr',
      'compose up -d sonarr radarr sabnzbd',
      'image prune -f',
    ])
    assert.equal(f.read('stack/backups-pre-update/sonarr/sonarr.db'), 'sonarr rows')
    assert.equal(f.read('stack/backups-pre-update/radarr/config.xml'), '<Config/>')
  })

  test('a second run finds everything current and leaves the file and copies alone', async (t) => {
    const f = fixture(t)
    await f.run()
    writeFileSync(join(f.dir, 'config/sonarr/sonarr.db'), 'migrated rows')
    const result = await f.run()
    assert.equal(result.status, 0, output(result))
    assert.match(result.stdout, /already on the latest image/)
    assert.equal(f.backups().length, 1)
    assert.equal(f.read('stack/backups-pre-update/sonarr/sonarr.db'), 'sonarr rows')
  })

  test('--check reports a service off the beta channel without touching anything', async (t) => {
    const f = fixture(t)
    const result = await f.run({ flags: ['--check'] })
    assert.equal(result.status, 0, output(result))
    assert.match(result.stdout, /not on the beta channel yet: sonarr\n/)
    assert.equal(
      f.read('stack/docker-compose.yml'),
      compose({ sonarr: 'latest', radarr: 'develop' }),
    )
    assert.deepEqual(f.calls(), ['compose pull sonarr radarr sabnzbd'])
  })

  test('--services moves only the services it names', async (t) => {
    const f = fixture(t, { sonarr: 'latest', radarr: 'latest' })
    const result = await f.run({ flags: ['--services', 'radarr'] })
    assert.equal(result.status, 0, output(result))
    assert.equal(
      f.read('stack/docker-compose.yml'),
      compose({ sonarr: 'latest', radarr: 'develop' }),
    )
    assert.equal(f.read('containers/sonarr'), 'old-sonarr\n')
  })

  test('a failed pull puts the compose file back and stops nothing', async (t) => {
    const f = fixture(t)
    const result = await f.run({ fail: 'pull' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /compose pull failed/)
    assert.equal(
      f.read('stack/docker-compose.yml'),
      compose({ sonarr: 'latest', radarr: 'develop' }),
    )
    assert.deepEqual(f.calls(), ['compose pull sonarr radarr sabnzbd'])
  })

  test('a failed copy starts the apps again and recreates nothing', async (t) => {
    const f = fixture(t)
    rmSync(join(f.dir, 'config/radarr/config.xml'))
    const result = await f.run()
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /a database could not be copied/)
    assert.deepEqual(f.calls().slice(-1), ['compose start sonarr radarr'])
    assert.equal(f.read('containers/sonarr'), 'old-sonarr\n')
    assert.equal(existsSync(join(f.dir, 'stack/backups-pre-update/radarr')), false)
  })

  test('a failed health check rolls the image back, keeps the copy and skips cleanup', async (t) => {
    const f = fixture(t)
    const result = await f.run({ flags: ['--services', 'sonarr'], fail: 'health' })
    assert.equal(result.status, 1, output(result))
    assert.equal(f.read('containers/sonarr'), 'old-sonarr\n')
    assert.match(result.stdout, /pre-update databases in .*backups-pre-update: sonarr\n/)
    assert.equal(f.read('stack/backups-pre-update/sonarr/sonarr.db'), 'sonarr rows')
    assert.doesNotMatch(f.calls().join('\n'), /image prune/)
  })

  test('a tag the edit cannot move leaves the original compose file in place', async (t) => {
    const f = fixture(t)
    const untagged = compose({ sonarr: 'latest', radarr: 'develop' }).replace(
      'sonarr:latest',
      'sonarr',
    )
    writeFileSync(join(f.dir, 'stack/docker-compose.yml'), untagged)
    const result = await f.run()
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /could not move sonarr to :develop/)
    assert.equal(f.read('stack/docker-compose.yml'), untagged)
    assert.deepEqual(f.calls(), [])
  })
})
