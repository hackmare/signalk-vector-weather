const { createWeatherService } = require('./lib/weather-service')
const { createRouteSync } = require('./lib/route-sync')
const { createStationSync } = require('./lib/station-sync')
const { createMeteoSync } = require('./lib/meteo-sync')
const { createPositionSync } = require('./lib/position-sync')

const DEFAULT_BASE_URL = 'https://vectorweather.ca'

// Vector Weather's earlier addresses. Signal K saves the form's defaults into the
// plugin config, so most installs carry one of these explicitly even though the
// owner never typed it. They still work (the old hosts keep serving /api/*), but
// they are swapped for the current address so the plugin stops depending on that
// passthrough. A self-hosted or staging URL is anything else and is left alone.
const LEGACY_BASE_URLS = [
  'https://anchor-weather.selkietech.ca',
  'https://vector-weather.selkietech.ca',
  'https://weather-vector.selkietech.ca'
]

function resolveBaseUrl(configured) {
  const value = typeof configured === 'string' ? configured.trim() : ''
  if (!value) return DEFAULT_BASE_URL
  if (LEGACY_BASE_URLS.includes(value.replace(/\/+$/, '').toLowerCase())) return DEFAULT_BASE_URL
  return value
}

const CONFIG_SCHEMA = {
  type: 'object',
  required: ['apiKey'],
  properties: {
    apiKey: {
      type: 'string',
      title: 'Vector Weather API Key',
      default: '',
      description:
        'Create one from your Vector Weather account: Account -> API Keys -> Create key for this vessel.'
    },
    baseUrl: {
      type: 'string',
      title: 'Vector Weather Base URL',
      default: DEFAULT_BASE_URL,
      description: 'Only change this for a self-hosted or staging Vector Weather instance.'
    },
    cacheTTLMinutes: {
      type: 'number',
      title: 'Cache TTL (minutes)',
      default: 10,
      description: 'How long to reuse a fetched forecast before requesting a fresh one.'
    },
    enableRouteSync: {
      type: 'boolean',
      title: 'Sync routes shared with this boat',
      default: true,
      description:
        'Requires a vessel-scoped API key (created via "Create key for this vessel" in Vector Weather). ' +
        'Publishes any route sent to this boat as a SignalK route/waypoints resource; harmless (just skipped) with an account-only key.'
    },
    routeSyncIntervalMinutes: {
      type: 'number',
      title: 'Route sync interval (minutes)',
      default: 15,
      description: 'How often to check for routes sent to this boat.'
    },
    enableStationSync: {
      type: 'boolean',
      title: 'Show nearby weather stations on the chart',
      default: true,
      description:
        'Syncs weather-observation stations near the vessel as SignalK Notes (chart markers with a popup summary of current conditions). Works with any active API key, no vessel scoping needed.'
    },
    stationSyncRadiusNm: {
      type: 'number',
      title: 'Station sync radius (nm)',
      default: 25,
      description: 'How far around the vessel\'s current position to look for stations.'
    },
    stationSyncLimit: {
      type: 'number',
      title: 'Max stations to show',
      default: 100,
      description: 'Caps how many station markers get synced at once, in case of a station-dense area.'
    },
    stationSyncIntervalMinutes: {
      type: 'number',
      title: 'Station sync interval (minutes)',
      default: 15,
      description: 'How often to re-check for nearby stations as the vessel moves.'
    },
    enableMeteoSync: {
      type: 'boolean',
      title: 'Publish nearby stations to the Meteo (Weather) layer',
      default: false,
      description:
        'Additionally publishes nearby weather stations as SignalK meteo.* stream contexts, ' +
        'so Freeboard-SK renders them on its dedicated Meteo (Weather) layer with structured, ' +
        'unit-formatted data. Independent of the plain-text station markers above (both can run at once). ' +
        'On Freeboard 2.22.1 the meteo popup shows only temperature and wind; other readings ride the ' +
        'stream for the SK Data Browser and newer clients. Off by default.'
    },
    meteoSyncRadiusNm: {
      type: 'number',
      title: 'Meteo sync radius (nm)',
      default: 25,
      description: 'How far around the vessel to look for stations to publish to the Meteo layer.'
    },
    meteoSyncLimit: {
      type: 'number',
      title: 'Max meteo stations to publish',
      default: 100,
      description: 'Caps how many meteo station contexts get published at once.'
    },
    meteoSyncIntervalMinutes: {
      type: 'number',
      title: 'Meteo sync interval (minutes)',
      default: 15,
      description: 'How often to refresh the published meteo stations as the vessel moves.'
    },
    meteoSkipStationsWithoutLiveObs: {
      type: 'boolean',
      title: 'Skip stations with no live observations on the Meteo layer',
      default: true,
      description:
        'Metadata-only stations (no current reading) would otherwise publish as a bare position+name ' +
        'pin with no wind/temperature/pressure data. On by default so dataless pins don\'t clutter the ' +
        'Meteo layer; turn off to publish every station in range regardless of live-data status.'
    },
    recordTrack: {
      type: 'boolean',
      title: 'Record vessel track on Vector Weather',
      default: false,
      description:
        'Uploads this boat\'s position (with speed, course and heading when available) to Vector Weather, ' +
        'which keeps a 30-day breadcrumb trail you can view in the app even when the app is not open. ' +
        'Fixes recorded while offline are buffered on this server and sent when the connection returns. ' +
        'Off by default: it shares your position history with your Vector Weather account.'
    },
    trackIntervalSeconds: {
      type: 'integer',
      title: 'Track recording interval (seconds)',
      default: 60,
      minimum: 15,
      description: 'How often to record a position fix for the track.'
    }
  }
}

module.exports = function (app) {
  let weatherService = null
  let routeSync = null
  let stationSync = null
  let meteoSync = null
  let positionSync = null
  let lifetime = null

  const plugin = {
    id: 'signalk-vector-weather',
    name: 'Vector Weather',
    description: 'Vector Weather forecast provider for Signal K Server',
    schema: () => CONFIG_SCHEMA,

    start(options) {
      try {
        if (typeof app.registerWeatherProvider !== 'function') {
          throw new Error('Weather API is not available on this server — Signal K server upgrade required.')
        }
        if (!options || !options.apiKey) {
          throw new Error('Vector Weather API Key is required — see plugin config.')
        }

        if (lifetime) plugin.stop()
        const current = new AbortController()
        lifetime = current
        const states = new Map()
        const report = name => state => {
          if (lifetime !== current || current.signal.aborted) return
          states.set(name, state)
          app.setPluginStatus([...states].map(([key, value]) => key + ": " + value).join(" · "))
        }
        const baseUrl = resolveBaseUrl(options.baseUrl)
        if (baseUrl !== options.baseUrl && options.baseUrl) {
          app.debug(`baseUrl ${options.baseUrl} is a former Vector Weather address; using ${baseUrl}`)
        }

        weatherService = createWeatherService({
          apiKey: options.apiKey,
          baseUrl,
          cacheTTLMinutes: options.cacheTTLMinutes,
          log: app.debug,
          signal: current.signal,
          report: report("Weather")
        })

        const service = weatherService
        async function weather(method, ...args) {
          current.signal.throwIfAborted()
          try {
            const data = await service[method](...args)
            current.signal.throwIfAborted()
            return data
          } catch (error) {
            report("Weather")("request failed")
            throw error
          }
        }
        app.registerWeatherProvider({
          name: 'Vector Weather',
          methods: {
            pluginId: plugin.id,
            getObservations: (position, opts) => weather("getObservations", position, opts),
            getForecasts: (position, type, opts) => weather("getForecasts", position, type, opts),
            getWarnings: (position) => weather("getWarnings", position)
          }
        })

        if (options.enableRouteSync !== false) {
          routeSync = createRouteSync({
            apiKey: options.apiKey,
            baseUrl,
            app,
            log: app.debug,
            report: report("Routes")
          })
          routeSync.start(options.routeSyncIntervalMinutes)
        }

        if (options.enableStationSync !== false) {
          stationSync = createStationSync({
            apiKey: options.apiKey,
            baseUrl,
            app,
            log: app.debug,
            report: report("Stations"),
            radiusNm: options.stationSyncRadiusNm,
            limit: options.stationSyncLimit
          })
          stationSync.start(options.stationSyncIntervalMinutes)
        }

        if (options.enableMeteoSync === true) {
          meteoSync = createMeteoSync({
            apiKey: options.apiKey,
            baseUrl,
            app,
            pluginId: plugin.id,
            log: app.debug,
            report: report("Meteo"),
            radiusNm: options.meteoSyncRadiusNm,
            limit: options.meteoSyncLimit,
            skipStationsWithoutLiveObs: options.meteoSkipStationsWithoutLiveObs
          })
          meteoSync.start(options.meteoSyncIntervalMinutes)
        }

        if (options.recordTrack === true) {
          positionSync = createPositionSync({
            apiKey: options.apiKey,
            baseUrl,
            app,
            log: app.debug,
            // The 409 "no vessel" message needs to reach the owner, not just debug output.
            report: report("Track"),
            warn: typeof app.error === 'function' ? app.error : app.debug
          })
          positionSync.start(options.trackIntervalSeconds)
        }

        app.setPluginStatus('Started')
      } catch (err) {
        if (lifetime) plugin.stop()
        app.setPluginError(err.message)
        app.error(err.stack || err.message)
      }
    },

    stop() {
      lifetime?.abort()
      lifetime = null
      weatherService = null
      if (routeSync) {
        routeSync.stop()
        routeSync = null
      }
      if (stationSync) {
        stationSync.stop()
        stationSync = null
      }
      if (meteoSync) {
        meteoSync.stop()
        meteoSync = null
      }
      if (positionSync) {
        positionSync.stop()
        positionSync = null
      }
      app.setPluginStatus('Stopped')
    }
  }

  return plugin
}

module.exports.resolveBaseUrl = resolveBaseUrl
module.exports.DEFAULT_BASE_URL = DEFAULT_BASE_URL
