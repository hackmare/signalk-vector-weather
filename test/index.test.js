const { test } = require('node:test')
const assert = require('node:assert/strict')

const createPlugin = require('../index.js')

function fakeApp({ withRegisterWeatherProvider = true } = {}) {
  const calls = { status: [], error: [], debug: [] }
  const app = {
    debug: (...a) => calls.debug.push(a),
    error: (...a) => calls.error.push(a),
    setPluginStatus: (s) => calls.status.push(s),
    setPluginError: (s) => calls.error.push(s),
    _calls: calls
  }
  if (withRegisterWeatherProvider) {
    app.registerWeatherProvider = (provider) => {
      app._registeredProvider = provider
    }
  }
  return app
}

test('plugin metadata', () => {
  const app = fakeApp()
  const plugin = createPlugin(app)
  assert.equal(plugin.id, 'signalk-vector-weather')
  assert.equal(plugin.name, 'Vector Weather')
  assert.equal(typeof plugin.start, 'function')
  assert.equal(typeof plugin.stop, 'function')
})

test('schema requires an API key and defaults baseUrl/cacheTTLMinutes/route+station sync fields', () => {
  const plugin = createPlugin(fakeApp())
  const schema = plugin.schema()
  assert.deepEqual(schema.required, ['apiKey'])
  assert.equal(schema.properties.baseUrl.default, 'https://vectorweather.ca')
  assert.equal(schema.properties.cacheTTLMinutes.default, 10)
  assert.equal(schema.properties.enableRouteSync.default, true)
  assert.equal(schema.properties.routeSyncIntervalMinutes.default, 15)
  assert.equal(schema.properties.enableStationSync.default, true)
  assert.equal(schema.properties.stationSyncRadiusNm.default, 25)
  assert.equal(schema.properties.stationSyncLimit.default, 100)
  assert.equal(schema.properties.stationSyncIntervalMinutes.default, 15)
  // Meteo sync is additive and opt-in — off by default.
  assert.equal(schema.properties.enableMeteoSync.default, false)
  assert.equal(schema.properties.meteoSyncRadiusNm.default, 25)
  assert.equal(schema.properties.meteoSyncLimit.default, 100)
  assert.equal(schema.properties.meteoSyncIntervalMinutes.default, 15)
  assert.equal(schema.properties.meteoSkipStationsWithoutLiveObs.default, true)
})

test('enableMeteoSync defaults off: handleMessage is never called unless explicitly enabled', async () => {
  const app = fakeApp()
  app.getSelfPath = () => ({ latitude: 49, longitude: -123 })
  let handleMessageCalls = 0
  app.handleMessage = () => { handleMessageCalls++ }
  const plugin = createPlugin(app)

  plugin.start({ apiKey: 'aw_test123', enableRouteSync: false, enableStationSync: false })
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(handleMessageCalls, 0)
  plugin.stop()
})

test('enableMeteoSync: true publishes at least one meteo delta via handleMessage', async () => {
  const app = fakeApp()
  app.getSelfPath = (path) => (path === 'navigation.position' ? { latitude: 49.2827, longitude: -123.1443 } : undefined)
  const messages = []
  app.handleMessage = (id, delta) => messages.push({ id, delta })
  // Feed the station fetch a single station without a real network call.
  const station = {
    station_uid: '11111111-1111-1111-1111-111111111111',
    position: { latitude: 49.2827, longitude: -123.1443 },
    identity: { station_name: 'English Bay' },
    observation: { air_temp_c: 18.4, wind_speed_kt: 12.3, wind_dir_deg: 270 }
  }
  const originalFetch = global.fetch
  global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, stations: [station] }), text: async () => '' })
  const plugin = createPlugin(app)

  try {
    plugin.start({ apiKey: 'aw_test123', enableRouteSync: false, enableStationSync: false, enableMeteoSync: true })
    await new Promise((resolve) => setImmediate(resolve))

    assert.ok(messages.length >= 1, 'expected at least one meteo delta')
    assert.match(messages[0].delta.context, /^meteo\.urn:mrn:vectorweather:VW:\d{9}$/)
  } finally {
    plugin.stop()
    global.fetch = originalFetch
  }
})

test('enableRouteSync: false never touches resourcesApi, even with it present', async () => {
  const app = fakeApp()
  let setResourceCalls = 0
  app.resourcesApi = { setResource: () => { setResourceCalls++ } }
  const plugin = createPlugin(app)

  plugin.start({ apiKey: 'aw_test123', enableRouteSync: false, enableStationSync: false })
  // Let any stray microtask/timer callback have a chance to run.
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(setResourceCalls, 0)
  plugin.stop()
})

test('enableStationSync: false never touches resourcesApi, even with it present', async () => {
  const app = fakeApp()
  app.getSelfPath = () => ({ latitude: 49, longitude: -123 })
  let setResourceCalls = 0
  app.resourcesApi = { setResource: () => { setResourceCalls++ } }
  const plugin = createPlugin(app)

  plugin.start({ apiKey: 'aw_test123', enableRouteSync: false, enableStationSync: false })
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(setResourceCalls, 0)
  plugin.stop()
})

test('start() registers a weather provider named "Vector Weather" with all three methods', () => {
  const app = fakeApp()
  const plugin = createPlugin(app)

  // No app.resourcesApi on this fakeApp, so route sync's periodic check is a
  // no-op (see test/route-sync.test.js for real sync behavior) — stop()
  // still called for hygiene, to clear the interval it starts regardless.
  plugin.start({ apiKey: 'aw_test123' })

  assert.deepEqual(app._calls.status, ['Started'])
  assert.equal(app._calls.error.length, 0)
  assert.ok(app._registeredProvider)
  assert.equal(app._registeredProvider.name, 'Vector Weather')
  assert.equal(app._registeredProvider.methods.pluginId, 'signalk-vector-weather')
  for (const m of ['getObservations', 'getForecasts', 'getWarnings']) {
    assert.equal(typeof app._registeredProvider.methods[m], 'function', `methods.${m} should be a function`)
  }

  plugin.stop()
})

test('start() without an API key sets a plugin error and does not register a provider', () => {
  const app = fakeApp()
  const plugin = createPlugin(app)

  plugin.start({})

  assert.equal(app._calls.status.length, 0)
  assert.ok(app._calls.error.length >= 1)
  assert.match(String(app._calls.error[0]), /API Key is required/)
  assert.equal(app._registeredProvider, undefined)
})

test('start() on a server without Weather API support sets a plugin error', () => {
  const app = fakeApp({ withRegisterWeatherProvider: false })
  const plugin = createPlugin(app)

  plugin.start({ apiKey: 'aw_test123' })

  assert.ok(app._calls.error.length >= 1)
  assert.match(String(app._calls.error[0]), /Weather API is not available/)
})

test('stop() sets plugin status to Stopped', () => {
  const app = fakeApp()
  const plugin = createPlugin(app)
  plugin.start({ apiKey: 'aw_test123' })
  plugin.stop()
  assert.equal(app._calls.status[app._calls.status.length - 1], 'Stopped')
})

test('resolveBaseUrl: empty or missing config uses https://vectorweather.ca', () => {
  const { resolveBaseUrl } = createPlugin
  assert.equal(resolveBaseUrl(undefined), 'https://vectorweather.ca')
  assert.equal(resolveBaseUrl(''), 'https://vectorweather.ca')
  assert.equal(resolveBaseUrl('   '), 'https://vectorweather.ca')
})

test('resolveBaseUrl: a saved former Vector Weather address is swapped for the current one', () => {
  const { resolveBaseUrl } = createPlugin
  for (const old of [
    'https://anchor-weather.selkietech.ca',
    'https://anchor-weather.selkietech.ca/',
    'HTTPS://Anchor-Weather.SelkieTech.ca',
    ' https://vector-weather.selkietech.ca ',
    'https://weather-vector.selkietech.ca'
  ]) {
    assert.equal(resolveBaseUrl(old), 'https://vectorweather.ca', old)
  }
})

test('resolveBaseUrl: a self-hosted or staging address is left alone', () => {
  const { resolveBaseUrl } = createPlugin
  assert.equal(resolveBaseUrl('https://staging.example.org'), 'https://staging.example.org')
  assert.equal(resolveBaseUrl('http://192.168.1.20:8000'), 'http://192.168.1.20:8000')
  // Only exact former hosts are swapped, not anything that merely contains one.
  assert.equal(
    resolveBaseUrl('https://anchor-weather.selkietech.ca.example.org'),
    'https://anchor-weather.selkietech.ca.example.org'
  )
})

test('start() with a saved old address sends requests to https://vectorweather.ca', async () => {
  const app = fakeApp()
  const plugin = createPlugin(app)
  const urls = []
  const originalFetch = global.fetch
  global.fetch = async (url) => {
    urls.push(String(url))
    return { ok: true, status: 200, json: async () => ({ ok: true, forecast: { current: null } }), text: async () => '' }
  }
  try {
    plugin.start({
      apiKey: 'k',
      baseUrl: 'https://anchor-weather.selkietech.ca',
      enableRouteSync: false,
      enableStationSync: false
    })
    await app._registeredProvider.methods.getObservations({ latitude: 49.1, longitude: -123.5 })
  } finally {
    global.fetch = originalFetch
    plugin.stop()
  }
  assert.ok(urls.length > 0)
  for (const u of urls) assert.ok(u.startsWith('https://vectorweather.ca/api/'), u)
})
