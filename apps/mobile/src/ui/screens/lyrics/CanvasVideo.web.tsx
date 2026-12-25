/** Browser counterpart of the native Canvas surface: one muted looping video. */
import { useEffect, useRef } from 'react';
import { View } from 'react-native';
import type { CanvasVideoProps } from './CanvasVideo';

export function canvasViewAvailable(): boolean {
  return true;
}

export function CanvasVideo({ uri, active, style, onReady, onError }: CanvasVideoProps) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (active) void ref.current?.play().catch(() => undefined);
    else ref.current?.pause();
  }, [active, uri]);

  if (!uri) return null;
  return (
    <View style={style} pointerEvents="none">
      <video
        ref={ref}
        src={uri}
        muted
        loop
        playsInline
        style={{ width: '100%', height: '100%', objectFit: 'cover' }}
        onLoadedMetadata={(event) =>
          onReady?.({
            width: event.currentTarget.videoWidth,
            height: event.currentTarget.videoHeight,
          })
        }
        onError={() => onError?.('Canvas playback failed')}
      />
    </View>
  );
}
