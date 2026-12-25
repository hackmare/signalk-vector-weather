// Live check for signalk-vector-weather #10 / PR #11: real fetch, real timers,
// against a local stand-in that behaves like the Caddy vw_refreshing fallback
// (roitsystems-infra 3b71f66/dffaa0c): hold the request 20 s, then
// 503 {"status":"refreshing"} with Retry-After: 10 and application/json.
// Usage: node scripts/refreshing-standin-check.js   (takes ~2 min; not part of npm test)
const http = require('node:http')
const { createWeatherService } = require(process.argv[2] || require("node:path").join(__dirname, "..", "lib", "weather-service.js"))

const HOLD_MS = 20_000
const FORECAST = {
  ok: true,
  forecast: {
    current: { time: new Date().toISOString().slice(0, 16), temperature_2m: 8, wind_speed_10m: 12, wind_direction_10m: 270, wind_gusts_10m: 18, weather_code: 2, pressure_msl: 1012, cloud_cover: 40, relative_humidity_2m: 80, precipitation: 0 },
    hourly: { time: [new Date().toISOString().slice(0, 13) + ':00'], wind_speed_10m: [12] },
    daily: { time: [new Date().toISOString().slice(0, 10)], wind_speed_10m_max: [15] }
  }
}

let mode = 'refresh-then-ok'
let forecastHits = 0
const server = http.createServer((req, res) => {
  const isForecast = req.url.startsWith('/api/signalk/forecast')
  if (!isForecast) { // /current: answer at once, no coverage
    res.writeHead(200, { 'Content-Type': 'application/json' })
    return res.end(JSON.stringify({ ok: true, current: null }))
  }
  forecastHits++
  const refreshing = () => {
    res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '10' })
    res.end('{"status":"refreshing"}')
  }
  if (mode === 'refresh-then-ok' && forecastHits === 1) return setTimeout(refreshing, HOLD_MS)
  if (mode === 'refresh-then-ok') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    return res.end(JSON.stringify(FORECAST))
  }
  if (mode === 'always-refreshing') return setTimeout(refreshing, HOLD_MS)
  if (mode === 'hang') return // never answer: the plugin's 30 s timeout must fire
})

async function scenario(name, m) {
  mode = m; forecastHits = 0
  const logs = []
  const svc = createWeatherService({ apiKey: 'standin', baseUrl: `http://127.0.0.1:${server.address().port}`, log: (l) => logs.push(l) })
  const t0 = Date.now()
  let outcome
  try {
    const out = await svc.getForecasts({ latitude: 49.1, longitude: -123.5 }, 'point', { maxCount: 1 })
    outcome = `OK, ${out.length} point(s)`
  } catch (e) {
    outcome = `ERROR ${e.name}: ${e.message}`
  }
  const s = ((Date.now() - t0) / 1000).toFixed(1)
  console.log(`${name}: ${outcome} | forecast requests=${forecastHits} | elapsed ${s} s | log: ${logs.filter((l) => l.includes('503')).join('; ')}`)
}

server.listen(0, '127.0.0.1', async () => {
  console.log(`node ${process.version}, stand-in on 127.0.0.1:${server.address().port}, hold ${HOLD_MS / 1000} s`)
  await scenario('A refresh once, then back', 'refresh-then-ok')
  await scenario('B still refreshing after retry', 'always-refreshing')
  await scenario('C no answer at all', 'hang')
  server.closeAllConnections(); server.close()
})
