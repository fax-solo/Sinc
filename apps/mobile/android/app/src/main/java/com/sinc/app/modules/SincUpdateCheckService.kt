package com.sinc.app.modules

import android.app.job.JobParameters
import android.app.job.JobService

/** Android starts this about once a day, also when Sinc is closed. */
class SincUpdateCheckService : JobService() {
  override fun onStartJob(params: JobParameters): Boolean {
    Thread({
      SincUpdateAlerts.check(applicationContext)
      jobFinished(params, false)
    }, "sinc-update-check").start()
    return true
  }

  /** Cut short: tomorrow is soon enough. */
  override fun onStopJob(params: JobParameters): Boolean = false
}
