/**
 * Download settings: audio quality target plus optional offline assets.
 *
 * The quality choice is a preference, not a promise: the download pipeline
 * ranks sources toward it and the native engine caps its format choice, but a
 * lower-bitrate source is never relabelled as a higher one. These values are
 * snapshotted per download, so changing them never mutates a running job.
 */
import { useState } from 'react';
import { View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { BottomSheet, SheetRow, toast } from '../components/Overlays';
import { SettingsGroup, SettingsPage, SettingsRow, ToggleRow } from '../components/Settings';
import { FilterChip } from '../components/Fields';
import { spacing } from '../theme';
import { useDevicePerformance } from '../../services/display/devicePerformance';
import { useProfileStore } from '../../features/profile/profileStore';
import {
  AT_ONCE_OPTIONS,
  AUDIO_QUALITY_OPTIONS,
  automaticAtOnce,
  useDownloadPreferences,
} from '../../services/library/downloadPreferences';

/** Must match the native whitelist in SincStorageFolders.kt. */
const DOWNLOAD_FOLDERS = ['Music/Sinc', 'Downloads/Sinc', 'Documents/Sinc'] as const;

export function DownloadSettingsScreen() {
  const navigation = useNavigation();
  const profile = useProfileStore();
  const downloadPrefs = useDownloadPreferences();
  const device = useDevicePerformance();
  const [folderPickerVisible, setFolderPickerVisible] = useState(false);

  return (
    <SettingsPage title="Downloads" onBack={() => navigation.goBack()}>
      <SettingsGroup
        title="Sound quality"
        note="This is what Sinc aims for. It uses the best source each song has and never calls a lower one higher. The Downloads page shows what was saved."
      >
        {AUDIO_QUALITY_OPTIONS.map((option) => (
          <SettingsRow
            key={option.id}
            title={option.label}
            detail={option.description}
            role="radio"
            selected={downloadPrefs.audioQuality === option.id}
            label={`${option.label}, ${option.targetKbps} kilobits per second target`}
            onPress={() => downloadPrefs.setAudioQuality(option.id)}
          />
        ))}
      </SettingsGroup>

      <SettingsGroup
        title="Saved with each song"
        order={1}
        note="A song never waits for these. If one is missing you can try it again from Downloads."
      >
        <ToggleRow
          icon="document-text-outline"
          title="Lyrics"
          detail="To read along without a connection"
          value={downloadPrefs.downloadLyrics}
          onChange={downloadPrefs.setDownloadLyrics}
        />
        <ToggleRow
          icon="videocam-outline"
          title="Canvas"
          detail="A short loop from the video or the moving cover, when there is one"
          value={downloadPrefs.downloadCanvas}
          onChange={downloadPrefs.setDownloadCanvas}
        />
      </SettingsGroup>

      <SettingsGroup
        title="Songs at once"
        order={2}
        plain
        note={`Automatic is ${automaticAtOnce(device)} on this phone right now, and fewer when it is hot or saving battery. More is faster on good Wi-Fi. On a slow connection it makes little difference.`}
      >
        <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: spacing.xs }}>
          {AT_ONCE_OPTIONS.map((option) => (
            <FilterChip
              key={option}
              label={option === 'auto' ? 'Automatic' : String(option)}
              active={downloadPrefs.atOnce === option}
              onPress={() => downloadPrefs.setAtOnce(option)}
            />
          ))}
        </View>
      </SettingsGroup>

      <SettingsGroup title="Connection and place" order={3}>
        <ToggleRow
          icon="wifi-outline"
          title="Wi-Fi only"
          detail="Downloads pause when you leave Wi-Fi"
          value={profile.downloadOnWifiOnly}
          onChange={profile.setDownloadOnWifiOnly}
        />
        <SettingsRow
          icon="folder-outline"
          title="Download folder"
          detail={profile.downloadFolder}
          label="Choose download folder"
          onPress={() => setFolderPickerVisible(true)}
        />
      </SettingsGroup>

      <BottomSheet
        visible={folderPickerVisible}
        onClose={() => setFolderPickerVisible(false)}
        title="Download folder"
        subtitle="For new downloads. Songs you already have stay where they are."
      >
        {DOWNLOAD_FOLDERS.map((folder) => {
          const active = profile.downloadFolder === folder;
          return (
            <SheetRow
              key={folder}
              icon={active ? 'checkmark' : 'folder-outline'}
              label={folder}
              tone={active ? 'accent' : 'default'}
              onPress={() => {
                profile.setDownloadFolder(folder);
                setFolderPickerVisible(false);
                toast(`Downloads will be saved to ${folder}`, 'success');
              }}
            />
          );
        })}
      </BottomSheet>
    </SettingsPage>
  );
}
