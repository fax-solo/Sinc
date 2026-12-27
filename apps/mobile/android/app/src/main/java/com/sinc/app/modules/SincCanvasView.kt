package com.sinc.app.modules

import android.graphics.Matrix
import android.os.Handler
import android.os.Looper
import android.view.TextureView
import android.view.View
import android.widget.FrameLayout
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.events.Event
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * One muted, looping Canvas video.
 *
 * The decoder is created only when a source is set, is paused whenever the
 * screen is inactive or the window is not visible, and is released when React
 * drops the view. Audio rendering is disabled entirely, so a Canvas can never
 * become a second audible track or steal audio focus from the real player.
 */
@UnstableApi
class SincCanvasView(private val reactContext: ReactContext) : FrameLayout(reactContext) {
  private val textureView = TextureView(reactContext)
  private var player: ExoPlayer? = null
  private var source: String? = null
  private var active = false
  private var windowVisible = true
  private var released = false
  private var videoWidth = 0
  private var videoHeight = 0
  /** The black bar above and below the picture, as a share of its height. */
  private var bar = 0f
  private var barKnown = true
  private var firstFrame = false
  /** The part to show: 0 is the left or upper edge, 1 the other one. */
  private var focusX = 0.5f
  private var focusY = 0.5f
  private var zoom = 1f

  init {
    textureView.alpha = 0f
    addView(
      textureView,
      LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT),
    )
  }

  fun setSource(uri: String?) {
    val trimmed = uri?.trim().orEmpty()
    if (trimmed == source) return
    val next = trimmed.ifEmpty { null }
    source = next
    firstFrame = false
    textureView.animate().cancel()
    textureView.alpha = 0f
    if (next == null) {
      player?.stop()
      player?.clearMediaItems()
      return
    }
    findBars(next)
    val current = ensurePlayer()
    // A loop reads its video again on every round. Through the stream cache an
    // online Canvas is downloaded once instead of every few seconds.
    val dataSource = if (StreamCache.isRemote(next)) {
      StreamCache.playbackDataSourceFactory(reactContext)
    } else {
      StreamCache.localDataSourceFactory(reactContext)
    }
    current.setMediaSource(
      DefaultMediaSourceFactory(dataSource).createMediaSource(MediaItem.fromUri(next)),
    )
    current.prepare()
    updatePlayback()
  }

  fun setFraming(x: Float, y: Float, closer: Float) {
    focusX = x.coerceIn(0f, 1f)
    focusY = y.coerceIn(0f, 1f)
    zoom = closer.coerceIn(1f, 4f)
    applyVideoTransform()
  }

  fun setActive(value: Boolean) {
    if (active == value) return
    active = value
    updatePlayback()
  }

  /** Only a file can be looked into; an online Canvas is shown as it is. */
  private fun findBars(uri: String) {
    val known = if (uri.startsWith("file:")) SincCanvasBars.knownFor(uri) else 0f
    bar = known ?: 0f
    barKnown = known != null
    if (known != null) return
    barExecutor.execute {
      val found = SincCanvasBars.measure(uri)
      mainHandler.post {
        if (released || source != uri) return@post
        bar = found
        barKnown = true
        applyVideoTransform()
        showWhenReady()
      }
    }
  }

  /** Waits for the bars too, or the picture would jump to another size. */
  private fun showWhenReady() {
    if (!firstFrame || !barKnown) return
    textureView.animate().alpha(1f).setDuration(280).start()
    // Only now is there a picture: the cover may step aside.
    emitState("ready", width = videoWidth, height = videoHeight)
  }

  private fun ensurePlayer(): ExoPlayer {
    player?.let { return it }
    val created = ExoPlayer.Builder(reactContext).build()
    player = created
    created.repeatMode = Player.REPEAT_MODE_ONE
    created.volume = 0f
    // Canvas is decoration: no audio track is selected or decoded, so it
    // cannot compete with the playback service for output or focus.
    created.trackSelectionParameters = created.trackSelectionParameters.buildUpon()
      .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, true)
      .build()
    created.setVideoTextureView(textureView)
    created.addListener(object : Player.Listener {
      override fun onVideoSizeChanged(videoSize: VideoSize) {
        videoWidth = videoSize.width
        videoHeight = videoSize.height
        applyVideoTransform()
        if (videoSize.width > 0 && videoSize.height > 0) {
          emitState("size", width = videoSize.width, height = videoSize.height)
        }
      }

      override fun onRenderedFirstFrame() {
        firstFrame = true
        showWhenReady()
      }

      override fun onPlaybackStateChanged(playbackState: Int) {
        if (playbackState == Player.STATE_ENDED) created.seekTo(0)
      }

      override fun onPlayerError(error: PlaybackException) {
        textureView.animate().cancel()
        textureView.alpha = 0f
        emitState("error", message = error.errorCodeName)
      }
    })
    return created
  }

  /**
   * Crop the video into the view instead of stretching it: a portrait
   * Canvas behind a landscape lyrics screen must not be distorted. Black bars
   * of the video itself end up outside the view.
   */
  private fun applyVideoTransform() {
    if (videoWidth <= 0 || videoHeight <= 0) return
    val viewWidth = width.toFloat()
    val viewHeight = height.toFloat()
    if (viewWidth <= 0f || viewHeight <= 0f) return
    val picture = videoHeight * (1f - 2f * bar)
    val scale = maxOf(viewWidth / videoWidth, viewHeight / picture) * zoom
    val matrix = Matrix()
    matrix.setScale(scale * videoWidth / viewWidth, scale * videoHeight / viewHeight)
    matrix.postTranslate(
      -(scale * videoWidth - viewWidth) * focusX,
      -scale * videoHeight * bar - (scale * picture - viewHeight) * focusY,
    )
    textureView.setTransform(matrix)
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    applyVideoTransform()
  }

  private fun shouldPlay(): Boolean = !released && active && windowVisible && source != null

  private fun updatePlayback() {
    val current = player ?: return
    if (shouldPlay()) {
      current.play()
    } else {
      current.pause()
    }
  }

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    windowVisible = visibility == View.VISIBLE
    updatePlayback()
  }

  override fun onDetachedFromWindow() {
    windowVisible = false
    updatePlayback()
    super.onDetachedFromWindow()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    windowVisible = windowVisibility == View.VISIBLE
    updatePlayback()
  }

  /** Called from the view manager when React removes the component. */
  fun releasePlayer() {
    released = true
    active = false
    source = null
    player?.release()
    player = null
  }

  private companion object {
    val mainHandler = Handler(Looper.getMainLooper())
    val barExecutor: ExecutorService = Executors.newSingleThreadExecutor()
  }

  private fun emitState(
    state: String,
    width: Int = 0,
    height: Int = 0,
    message: String? = null,
  ) {
    if (id == View.NO_ID) return
    val surfaceId = UIManagerHelper.getSurfaceId(this)
    val dispatcher = UIManagerHelper.getEventDispatcherForReactTag(reactContext, id) ?: return
    dispatcher.dispatchEvent(SincCanvasStateEvent(surfaceId, id, state, width, height, message))
  }
}

/** Direct event payload for `onCanvasState`. */
class SincCanvasStateEvent(
  surfaceId: Int,
  viewTag: Int,
  private val state: String,
  private val width: Int,
  private val height: Int,
  private val message: String?,
) : Event<SincCanvasStateEvent>(surfaceId, viewTag) {
  override fun getEventName(): String = "topCanvasState"

  override fun getEventData(): com.facebook.react.bridge.WritableMap =
    Arguments.createMap().apply {
      putString("state", state)
      if (width > 0) putInt("width", width)
      if (height > 0) putInt("height", height)
      if (!message.isNullOrBlank()) putString("message", message)
    }
}
