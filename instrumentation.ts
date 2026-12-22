export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    // Sentry first so any startup failure below is captured.
    const { initSentryServer } = await import('./lib/sentry')
    initSentryServer()

    const { getPublishQueue, registerPublishProcessor, queueShouldProcessLocally } =
      await import('./lib/scheduler')

    // In a split deployment only the dedicated worker may dispatch jobs or
    // recover interrupted publications. Legacy mode processes inside web.
    if (queueShouldProcessLocally()) {
      const queue = getPublishQueue()
      registerPublishProcessor(queue)

      // Analytics has its own queue; fail-soft so an analytics/Redis problem
      // never prevents the publishing processor from starting.
      void import('./lib/analytics/queue')
        .then(module => module.registerAnalyticsWorker())
        .catch((err) => {
          console.error('[App] Analytics worker registration failed (publishing unaffected):', err instanceof Error ? err.message : 'unknown')
        })

      // The standalone server handles request shutdown. Stop dequeuing here
      // so in-flight jobs can drain without taking on another job.
      const pauseQueue = () => {
        queue.pause(true).catch(() => {})
      }
      process.once('SIGTERM', pauseQueue)
      process.once('SIGINT', pauseQueue)
    }

    // Capture unhandled errors for production monitoring (no-op without DSN).
    if (process.env.MEDIA_SELF_TEST === 'true') {
      // Operator-triggered, dormant unless explicitly enabled. Runs in the
      // background so a slow Cloudinary upload never delays startup.
      void import('./lib/media-self-test')
        .then(module => module.runMediaSelfTest())
        .catch(() => { /* result is recorded when possible */ })
    }

    const { safeCaptureException } = await import('./lib/sentry')
    process.on('uncaughtException', (err) => {
      console.error('[App] uncaughtException:', err)
      safeCaptureException(err, { phase: 'web-uncaughtException' })
    })
    process.on('unhandledRejection', (reason) => {
      const err = reason instanceof Error ? reason : new Error(String(reason))
      console.error('[App] unhandledRejection:', err.message)
      safeCaptureException(err, { phase: 'web-unhandledRejection' })
    })
  }
}
