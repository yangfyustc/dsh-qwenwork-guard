import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (relative) => readFileSync(new URL('../' + relative, import.meta.url), 'utf8')

test('DSH 0.4 compatibility declaration and the 0.4 behavior adaptations stay in place', () => {
  const manifest = JSON.parse(read('package.json'))
  assert.equal(manifest.engines.dsh, '^0.4.0-rc.1')
  assert.equal(manifest.peerDependencies['@deepseek-ai/dsh-llm'], '^0.4.0-rc.1')
  assert.equal(manifest.peerDependencies['@deepseek-ai/dsh-llm-pi-ai'], '^0.4.0-rc.1')
  assert.equal(manifest.peerDependencies['@deepseek-ai/schemastery'], '~3.21.0')

  const patch = read('cordis.patch.yml')
  assert.match(
    patch,
    /- provider: qwenwork\s+model: deepseek-flash\s+thresholdRatio: 0\.16\s+retainTail: true\s+retainRatio: 0\.03\s+summarizationProvider: qwenwork\s+summarizationModel: qwen3\.8-flash/,
    'DSH 0.4 ignores retainRatio unless retainTail is true',
  )

  const index = read('lib/index.js')
  assert.match(index, /ctx\.on\('agent\/request-finish'/)
  assert.doesNotMatch(index, /agent\/request-error/, 'the removed DSH 0.3 event would never fire')
  assert.match(index, /observeRequestFinish\(telemetry, payload, action, PROVIDER\)/)
})
