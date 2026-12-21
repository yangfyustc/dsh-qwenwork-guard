import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const read = (relative) => readFileSync(new URL('../' + relative, import.meta.url), 'utf8')
const json = (relative) => JSON.parse(read(relative))

test('public plugin metadata and visible settings labels use the Qwenwork API name', () => {
  const manifest = json('package.json')
  assert.equal(manifest.name, 'dsh-qwenwork-guard')
  assert.equal(manifest.version, '0.6.0')
  assert.equal(manifest.displayName, 'Qwenwork API')
  assert.match(manifest.description, /^Qwenwork API/)
  for (const locale of ['zh', 'en']) {
    const meta = json(`locale/${locale}.json`).meta
    assert.equal(meta.title, 'Qwenwork API')
    assert.match(meta.description, /180/)
  }
  assert.match(read('lib/index.js'), /const PROVIDER_NAME = 'Qwenwork API'/)
  const client = read('lib/client.js')
  assert.match(client, /pageTitle: "Qwenwork API"/)
  assert.match(client, /label: function \(\) \{ return TEXT\.pageTitle; \}/)
  assert.match(read('lib/store.mjs'), /设置 → Qwenwork API/)
  // This fork now has its own public repository; never advertise the upstream
  // fork's repository as its own.
  assert.deepEqual(manifest.repository, { type: 'git', url: 'git+https://github.com/yangfyustc/dsh-qwenwork-guard.git' })
  assert.equal(manifest.homepage, 'https://github.com/yangfyustc/dsh-qwenwork-guard#readme')
  assert.deepEqual(manifest.bugs, { url: 'https://github.com/yangfyustc/dsh-qwenwork-guard/issues' })
})

test('the exported icon is the supplied 256px branding PNG', () => {
  const manifest = json('package.json')
  assert.equal(manifest.exports['./icon'], './icons/qwenwork-api.png')
  assert.equal(existsSync(new URL('../icons/dsh-connect-qwenwork-128.png', import.meta.url)), false)
  assert.equal(existsSync(new URL('../icons/dsh-qwenwork-guard-128.png', import.meta.url)), false)
  const bytes = readFileSync(fileURLToPath(new URL('../icons/qwenwork-api.png', import.meta.url)))
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'must be a real PNG')
  assert.equal(bytes.readUInt32BE(16), 256)
  assert.equal(bytes.readUInt32BE(20), 256)
  assert.ok(bytes.length > 0 && bytes.length <= 256 * 1024)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), 'e73540e0e9ad4c46f38108bc51d8471f632c2fb6e04dc0382b1b3a609a4bdbc3')
})
