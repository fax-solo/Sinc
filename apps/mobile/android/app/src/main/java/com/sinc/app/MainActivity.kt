package com.sinc.app

import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

class MainActivity : ReactActivity() {

  /**
   * react-native-screens requires that we never restore its fragments from saved instance state;
   * otherwise Android can crash with "Unable to instantiate fragment ScreenStackFragment"
   * when the activity is relaunched. See
   * https://github.com/software-mansion/react-native-screens#android
   */
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
    // Draw edge-to-edge behind the system bars: the status bar stays hidden and
    // the landscape navigation bar shows the app's own dark blue surface
    // instead of a hard black strip beside the lyrics. Safe-area insets keep
    // interactive controls out of the gesture/nav area.
    WindowCompat.setDecorFitsSystemWindows(window, false)
    drawAroundCamera(resources.configuration)
    hideStatusBar()
  }

  /** Turning the phone does not recreate the activity (see configChanges). */
  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    drawAroundCamera(newConfig)
  }

  /**
   * With the status bar hidden, Android keeps the strip beside the camera out
   * of the window and paints it black unless the app asks for it. Upright,
   * every screen pads its content by the top inset, so the page may fill it.
   * Sideways most screens ignore the side insets; there the default stays.
   */
  private fun drawAroundCamera(configuration: Configuration) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return
    val upright = configuration.orientation != Configuration.ORIENTATION_LANDSCAPE
    window.attributes =
        window.attributes.apply {
          layoutInDisplayCutoutMode =
              if (upright) WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
              else WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT
        }
  }

  /**
   * Hiding is a per-window request: coming back from another activity (image
   * picker, permission screen) or losing/regaining focus can restore the bar.
   * Re-applying on resume and focus regain keeps it hidden across those
   * transitions and across activity recreation.
   */
  override fun onResume() {
    super.onResume()
    hideStatusBar()
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) hideStatusBar()
  }

  /**
   * Sinc is a fullscreen music app: ONLY the status bar is hidden, and the
   * navigation bar is deliberately left visible.
   *
   * Why the insets controller instead of FLAG_FULLSCREEN / windowFullscreen:
   * Android documents that adjustResize is ignored when the window has
   * FLAG_FULLSCREEN, which would let the soft keyboard cover text fields
   * (profile editing and onboarding both type into inputs). The insets
   * controller hides the bar without that flag, so keyboard resizing keeps
   * working. No other window flags are touched, and nothing is hidden on the
   * navigation bar, so back/home/recents stay usable.
   *
   * This also behaves correctly on Android 15: only the top inset disappears,
   * so react-native-safe-area-context reports a zero top inset (minus any
   * display cutout) and screens reclaim the space without an empty gap.
   */
  private fun hideStatusBar() {
    val controller: WindowInsetsControllerCompat =
        WindowCompat.getInsetsController(window, window.decorView)
    controller.systemBarsBehavior =
        WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
    controller.hide(WindowInsetsCompat.Type.statusBars())
  }

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "Sinc"

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)
}
