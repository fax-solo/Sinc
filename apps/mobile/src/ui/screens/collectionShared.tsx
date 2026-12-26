/** Shared pieces for the collection screens (download badge + quick action). */
import { useMemo, type ComponentProps } from 'react';

import type Ionicons from '@react-native-vector-icons/ionicons';

import { IconButton } from '../components/Buttons';

import { colors } from '../theme';

import { useDownloadsStore } from '../../services/library/downloadsStore';

export function useDownloadedIds(): Set<string> {
  const downloads = useDownloadsStore((state) => state.downloads);
  return useMemo(
    () =>
      new Set(
        downloads
          .filter((record) => record.phase === 'completed' && record.localUri)
          .map((record) => record.track.id)
      ),
    [downloads]
  );
}

export function QuickAction({
  icon,
  label,
  onPress,
  active,
  disabled,
}: {
  icon: ComponentProps<typeof Ionicons>['name'];
  label: string;
  onPress: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <IconButton
      icon={icon}
      label={label}
      size={50}
      background={active ? colors.accentSoft : colors.glassStrong}
      color={active ? colors.accentBright : colors.text}
      disabled={disabled}
      onPress={onPress}
    />
  );
}
