package com.sinc.app.modules

import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp

/**
 * `SincCanvasView` view manager.
 *
 * Props: `uri` (authorized video) and `active` (screen focused AND app in the
 * foreground). The view owns its player; dropping the view releases it.
 *
 * This is a legacy ViewManager; React Native's Fabric interop layer hosts it
 * (the app enables `unstable_useFabricInterop`). Keeping it Paper-shaped avoids
 * adding an app-level C++ components registry that this project does not have.
 */
class SincCanvasViewManager : SimpleViewManager<SincCanvasView>() {
  override fun getName(): String = "SincCanvasView"

  override fun createViewInstance(reactContext: ThemedReactContext): SincCanvasView =
    SincCanvasView(reactContext)

  @ReactProp(name = "uri")
  fun setUri(view: SincCanvasView, uri: String?) {
    view.setSource(uri)
  }

  @ReactProp(name = "active", defaultBoolean = false)
  fun setActive(view: SincCanvasView, active: Boolean) {
    view.setActive(active)
  }

  override fun getExportedCustomDirectEventTypeConstants(): MutableMap<String, Any> =
    mutableMapOf(
      "topCanvasState" to mapOf("registrationName" to "onCanvasState"),
    )

  override fun onDropViewInstance(view: SincCanvasView) {
    view.releasePlayer()
    super.onDropViewInstance(view)
  }
}
