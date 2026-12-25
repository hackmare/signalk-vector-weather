// A recurring synchronization owns one cancellable run at a time. The run's
// signal is also checked before writing any local resource.
function createSyncLoop(run, report = () => {}) {
  let timer = null
  let controller = new AbortController()
  let inFlight = false
  async function syncOnce() {
    if (inFlight || controller.signal.aborted) return
    const signal = controller.signal
    inFlight = true
    try {
      const result = await run(signal)
      if (!signal.aborted) report(result || 'synchronized')
    } catch (_) {
      if (!signal.aborted) report('failed')
    } finally {
      if (controller.signal === signal) inFlight = false
    }
  }
  return {
    syncOnce,
    start(minutes) {
      this.stop()
      controller = new AbortController()
      inFlight = false
      syncOnce()
      timer = setInterval(syncOnce, Math.max(minutes ?? 15, 1) * 60_000)
    },
    stop() {
      controller.abort()
      if (timer) clearInterval(timer)
      timer = null
    }
  }
}
function requestSignal(signal) {
  return AbortSignal.any([signal, AbortSignal.timeout(30_000)])
}
module.exports = { createSyncLoop, requestSignal }
