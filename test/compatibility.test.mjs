import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (relative) => readFileSync(new URL('../' + relative, import.meta.url), 'utf8')

test('no DSH version lock is declared and the 0.7.1 safety boundaries stay in place', () => {
  const manifest = JSON.parse(read('package.json'))
  // DSH evaluates `engines.dsh` alone when present, else every @deepseek-ai/dsh*
  // peer range. Any declaration would let a host prerelease update (for example
  // 0.4.0-rc.2) mark the plugin incompatible and disable it automatically.
  assert.equal(Object.hasOwn(manifest.engines ?? {}, 'dsh'), false, 'engines.dsh must stay absent')
  // A linked profile plugin only receives the host's shared packages when the
  // importing package declares them as peers; without these declarations a
  // reload cannot resolve @deepseek-ai/schemastery and the provider vanishes.
  // Keep the declarations but pin them to "*", which never fails the gate and
  // therefore still lets a host prerelease update load the plugin.
  const peers = manifest.peerDependencies ?? {}
  for (const name of [
    '@deepseek-ai/schemastery',
    '@deepseek-ai/dsh-llm',
    '@deepseek-ai/dsh-llm-pi-ai',
    '@earendil-works/pi-ai',
  ]) {
    assert.equal(peers[name], '*', `${name} must stay a wildcard runtime peer`)
  }
  for (const [name, range] of Object.entries(peers)) {
    if (name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-')) {
      assert.equal(range, '*', `${name} must not pin a DSH version range`)
    }
  }

  const patch = read('cordis.patch.yml')
  const active = patch.split('\n').map((line) => line.replace(/#.*$/, '')).filter((line) => line.trim() !== '').join('\n')
  assert.doesNotMatch(active, /compaction-basic|command-compact|telemetryEnabled/, '0.7 ships no compaction or telemetry override')

  const index = read('lib/index.js')
  assert.match(
    index,
    /if \(guard\.telemetryEnabled\) \{\s*ctx\.on\('agent\/request-finish'/,
    'the diagnostic listener must only be registered when telemetry is explicitly enabled',
  )
  assert.doesNotMatch(index, /agent\/request-error/, 'the removed DSH 0.3 event would never fire')
  assert.match(index, /observeRequestFinish\(telemetry, payload, action, PROVIDER\)/)
  // DUPLICATE_ADAPTER used to start a hidden 100 ms polling loop. 0.7.0 reports
  // it once and leaves the conflicting provider untouched.
  assert.doesNotMatch(index, /retryTimer/, 'no adapter polling timer may remain')
  assert.doesNotMatch(index, /setTimeout\(/, 'adapter registration must not schedule a retry')
  assert.match(index, /already owned by another adapter \(DUPLICATE_ADAPTER\)/, 'the one-shot error must name the condition')
  assert.match(index, /Not retrying\./, 'the one-shot error must say no retry will follow')
  assert.match(index, /createAutoContinueController/, 'bounded auto-continue must be wired into the plugin')
  assert.match(index, /ctx\.on\('session\/event'/, 'auto-continue must observe the host session event stream')
  assert.match(index, /ctx\.on\('agent\/status'/, 'auto-continue must deliver only after the agent reports idle')
  assert.match(index, /observeStatus\(payload\?\.agent, payload\?\.status\)/, 'the idle listener must forward the live agent and status')
  assert.match(
    index,
    /releaseAdapter !== undefined && guard\.autoContinueEnabled && guard\.autoContinueMaxAttempts > 0/,
    'auto-continue must stay off when this plugin does not own the route or the feature is disabled',
  )
  assert.match(
    index,
    /turn\/end`? is published while Session\.append\(\) is still open/,
    'the wiring must document why delivery is deferred past turn/end',
  )
  assert.match(
    read('lib/auto-continue.mjs'),
    /AUTO_CONTINUE_SOURCE = 'qwenwork-auto-continue'/,
    'the continuation message must carry its own persisted source tag',
  )
  assert.match(
    read('lib/auto-continue.mjs'),
    /cannot\s+reenter/,
    'the controller must document the Session append reentrancy constraint',
  )
  assert.match(
    read('lib/adapter.mjs'),
    /configuredMaxTokens: outputTokenLimitMap\(resolvedModels\(\)\)/,
    'the adapter profile must expose per-model output limits to DSH (header config and compaction reservation)',
  )
  assert.match(
    read('lib/catalog-store.mjs'),
    /export \{ outputTokenLimit, outputTokenLimitMap \} from '\.\/catalog\.mjs'/,
    'outputTokenLimit must have one definition',
  )
})
