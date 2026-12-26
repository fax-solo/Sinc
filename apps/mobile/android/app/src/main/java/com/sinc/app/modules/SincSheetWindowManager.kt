package com.sinc.app.modules

import android.view.View
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext

/**
 * An empty view that lets the window around it reach under the navigation bar.
 *
 * React Native 0.75 can put a modal behind the status bar but not behind the
 * navigation bar, so sheets ended above it and the page showed below them.
 * Android combines this request from every view in the window.
 */
class SincSheetWindowManager : SimpleViewManager<View>() {
  override fun getName(): String = "SincSheetWindow"

  @Suppress("DEPRECATION")
  override fun createViewInstance(reactContext: ThemedReactContext): View =
    View(reactContext).apply {
      systemUiVisibility =
        View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
    }
}
