const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createRouteSync } = require('../lib/route-sync')
const { createSyncLoop } = require('../lib/sync-loop')

test('the sync loop prevents overlapping requests and stops reporting old results', async () => {
  let finish, signal
  let calls = 0
  const reports = []
  const loop = createSyncLoop(async s => {
    calls++
    signal = s
    return new Promise(resolve => { finish = resolve })
  }, state => reports.push(state))
  const pending = loop.syncOnce()
  await loop.syncOnce()
  assert.equal(calls, 1)
  loop.stop()
  assert.equal(signal.aborted, true)
  finish('synchronized')
  await pending
  assert.deepEqual(reports, [])
})
test('route fetch completion after stop cannot write resources', async () => {
  let finish, signal
  let writes = 0
  const sync = createRouteSync({
    apiKey: 'test', baseUrl: 'https://example.test',
    app: { resourcesApi: { setResource: async () => { writes++ } } },
    fetchImpl: (_, init) => {
      signal = init.signal
      return new Promise(resolve => { finish = resolve })
    }
  })
  const pending = sync.syncOnce()
  sync.stop()
  assert.equal(signal.aborted, true)
  finish({ ok: true, json: async () => ({ ok: true, routes: [{ resource_id: 'route', route: {} }] }) })
  await pending
  assert.equal(writes, 0)
})
test('sync reports failure and a later successful attempt', async () => {
  const reports = []
  let fail = true
  const sync = createSyncLoop(async () => {
    if (fail) throw Error('network')
    return 'synchronized'
  }, state => reports.push(state))
  await sync.syncOnce()
  fail = false
  await sync.syncOnce()
  sync.stop()
  assert.deepEqual(reports, ['failed', 'synchronized'])
})
