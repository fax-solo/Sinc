package com.sinc.app.modules

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer

/**
 * Lets the end of one song overlap the start of the next.
 *
 * One player cannot play two songs, so shortly before the end the next song is
 * loaded into a second one. When the overlap begins that player becomes the
 * process-wide player (session, lock screen and JS follow it) and the old one
 * only fades out and is released. Outside those seconds there is one player.
 *
 * The next song also stays in the first player's own playlist: whenever the
 * second one is not ready in time, playback simply continues without a fade.
 *
 * Main thread only.
 */
@OptIn(UnstableApi::class)
internal object SincCrossfade {
  private const val TAG = "SincPlayer"
  private const val FADE_STEP_MS = 40L
  private const val RETRY_MS = 100L
  private const val LENGTH_CHECK_MS = 1_000L

  /**
   * With less than this left, the old player is already reading the next song;
   * taking that away from it would be heard.
   */
  private const val TOO_LATE_MS = 1_500L

  data class Next(
    val item: MediaItem,
    val mimeType: String?,
    val durationMs: Long,
    /** The next song of the same album, made to follow without a break. */
    val continuesAlbum: Boolean,
  ) {
    fun hasSourceOf(other: Next?): Boolean =
      item.mediaId == other?.item?.mediaId &&
        item.localConfiguration?.uri == other.item.localConfiguration?.uri
  }

  private val handler = Handler(Looper.getMainLooper())
  private var context: Context? = null

  private var enabled = false
  private var wantedMs = 0L
  private var style = CrossfadeRules.Style.SMOOTH
  private var keepAlbums = false

  private var next: Next? = null

  /** The next song, loaded and silent. */
  private var incoming: PlaybackService.Companion.BuiltPlayer? = null

  /** The song that is fading out. */
  private var outgoing: ExoPlayer? = null
  private var fadeStartedAt = 0L
  private var fadeMs = 0L

  private val step = Runnable { advance() }

  fun configure(
    context: Context,
    enabled: Boolean,
    durationMs: Long,
    style: CrossfadeRules.Style,
    keepAlbums: Boolean,
  ) {
    this.context = context.applicationContext
    this.enabled = enabled
    wantedMs = durationMs
    this.style = style
    this.keepAlbums = keepAlbums
    if (!enabled) dropIncoming()
    wake()
  }

  /** What follows the current song; known also while crossfade is off. */
  fun setNext(context: Context, next: Next) {
    this.context = context.applicationContext
    if (!next.hasSourceOf(this.next)) dropIncoming()
    this.next = next
    wake()
  }

  fun clearNext() {
    next = null
    dropIncoming()
  }

  /** Another song was chosen: whatever still fades out stops now. */
  fun cancel() {
    clearNext()
    endFade()
  }

  /** Playback started, paused or jumped, so the plan has to be made again. */
  fun wake() {
    handler.removeCallbacks(step)
    if (outgoing != null || (enabled && next != null)) handler.post(step)
  }

  private fun later(delayMs: Long) {
    handler.removeCallbacks(step)
    handler.postDelayed(step, delayMs.coerceAtLeast(1))
  }

  private fun advance() {
    if (outgoing != null) fade() else plan()
  }

  private fun plan() {
    val player = PlaybackService.playerOrNull() ?: return
    val upcoming = next ?: return
    // Every change of these wakes this up again.
    if (!enabled || !player.isPlaying || (keepAlbums && upcoming.continuesAlbum)) return
    if (player.currentMediaItem?.mediaId == upcoming.item.mediaId) return clearNext()

    // Some streams only tell their length a moment after they start.
    if (player.duration <= 0) return later(LENGTH_CHECK_MS)

    val prepared = incoming?.player
    val length =
      CrossfadeRules.lengthMs(
        wantedMs,
        player.duration,
        prepared?.duration?.takeIf { it > 0 } ?: upcoming.durationMs,
      )
    // A song too short to fade.
    if (length == 0L) return
    val remaining = player.duration - player.currentPosition
    val untilFade = remaining - length
    when {
      untilFade > CrossfadeRules.PREPARE_AHEAD_MS ->
        later(untilFade - CrossfadeRules.PREPARE_AHEAD_MS)
      prepared == null -> {
        if (remaining > TOO_LATE_MS) {
          prepare(upcoming)
          later(RETRY_MS)
        }
      }
      untilFade > 0 -> later(untilFade)
      remaining <= TOO_LATE_MS -> dropIncoming()
      prepared.playbackState == Player.STATE_READY -> begin(player, length.coerceAtMost(remaining))
      // Failed: the first player reports it when it gets there itself.
      prepared.playerError != null -> dropIncoming()
      else -> later(RETRY_MS)
    }
  }

  private fun prepare(upcoming: Next) {
    val context = context ?: return
    val built = PlaybackService.buildPlayer(context)
    built.player.volume = 0f
    built.player.setMediaSource(
      SincPlaybackEngine.buildSource(context, upcoming.item, upcoming.mimeType)
    )
    built.player.prepare()
    incoming = built
  }

  private fun begin(old: ExoPlayer, lengthMs: Long) {
    val built = incoming ?: return
    incoming = null
    next = null
    outgoing = old
    fadeMs = lengthMs
    fadeStartedAt = SystemClock.elapsedRealtime()
    Log.i(TAG, "crossfade ${lengthMs}ms to track=${built.player.currentMediaItem?.mediaId}")
    PlaybackService.handOver(old, built)
    // It must end in silence, not go on to the song that is now playing.
    while (old.mediaItemCount > old.currentMediaItemIndex + 1) {
      old.removeMediaItem(old.mediaItemCount - 1)
    }
    fade()
  }

  private fun fade() {
    val old = outgoing ?: return
    val player = PlaybackService.playerOrNull()
    val progress = (SystemClock.elapsedRealtime() - fadeStartedAt).toFloat() / fadeMs
    // Paused by the listener or unplugged headphones, or held back by a call:
    // the old song must not play on alone.
    val silenced =
      player == null ||
        !player.playWhenReady ||
        player.playbackSuppressionReason != Player.PLAYBACK_SUPPRESSION_REASON_NONE
    if (silenced || progress >= 1f) return endFade()
    val gains = CrossfadeRules.gains(style, progress)
    old.volume = gains.outgoing
    player?.volume = gains.incoming
    later(FADE_STEP_MS)
  }

  private fun endFade() {
    val old = outgoing ?: return
    outgoing = null
    old.release()
    PlaybackService.playerOrNull()?.volume = 1f
    wake()
  }

  private fun dropIncoming() {
    incoming?.player?.release()
    incoming = null
  }
}
