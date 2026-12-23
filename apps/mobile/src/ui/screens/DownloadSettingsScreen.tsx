/**
 * Download settings: audio quality target plus optional offline assets.
 *
 * The quality choice is a preference, not a promise: the download pipeline
 * ranks sources toward it and the native engine caps its format choice, but a
 * lower-bitrate source is never relabelled as a higher one. These values are
 * snapshotted per download, so changing them never mutates a running job.
 */
import { useState } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import { Modal, Pressable, ScrollView, Switch, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '../components/Text';
import { PrimaryButton } from '../components/Buttons';
import { toast } from '../components/Overlays';
import { colors, radii, spacing } from '../theme';
import { useProfileStore } from '../../features/profile/profileStore';
import {
  AUDIO_QUALITY_OPTIONS,
  useDownloadPreferences,
} from '../../services/library/downloadPreferences';

/** Must match the native whitelist in SincStorageFolders.kt. */
const DOWNLOAD_FOLDERS = ['Music/Sinc', 'Downloads/Sinc', 'Documents/Sinc'] as const;

function SectionLabel({ children }: { children: string }) {
  return (
    <Text
      style={{
        fontSize: 13,
        fontWeight: '600',
        color: colors.textMuted,
        marginBottom: spacing.sm,
      }}
    >
      {children}
    </Text>
  );
}

function Card({ children }: { children: ReactNode }) {
  return (
    <View
      style={{
        backgroundColor: colors.card,
        borderRadius: radii.md,
        borderWidth: 1,
        borderColor: colors.borderSoft,
        overflow: 'hidden',
        marginBottom: spacing.xl,
      }}
    >
      {children}
    </View>
  );
}

function ToggleRow({
  icon,
  title,
  description,
  value,
  onChange,
  last = false,
}: {
  icon: ComponentProps<typeof Ionicons>['name'];
  title: string;
  description: string;
  value: boolean;
  onChange: (next: boolean) => void;
  last?: boolean;
}) {
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.md,
        paddingHorizontal: spacing.md,
        paddingVertical: spacing.md,
        borderBottomWidth: last ? 0 : 1,
        borderBottomColor: colors.borderSoft,
      }}
    >
      <Ionicons name={icon} size={20} color={colors.textSecondary} />
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 15, fontWeight: '600', color: colors.text }}>{title}</Text>
        <Text style={{ fontSize: 12, color: colors.textMuted, marginTop: 2 }}>{description}</Text>
      </View>
      <Switch
        value={value}
        onValueChange={onChange}
        accessibilityLabel={title}
        trackColor={{ false: colors.input, true: colors.accent }}
        thumbColor={colors.white}
      />
    </View>
  );
}

export function DownloadSettingsScreen() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const profile = useProfileStore();
  const downloadPrefs = useDownloadPreferences();
  const [folderPickerVisible, setFolderPickerVisible] = useState(false);

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <View
        style={{
          paddingTop: insets.top + spacing.sm,
          paddingHorizontal: spacing.lg,
          paddingBottom: spacing.md,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <Pressable
          onPress={() => navigation.goBack()}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel="Back"
          style={({ pressed }) => ({
            width: 40,
            height: 40,
            borderRadius: 20,
            backgroundColor: colors.card,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <Ionicons name="chevron-back" size={20} color={colors.text} />
        </Pressable>
        <Text style={{ fontSize: 18, fontWeight: '700', color: colors.text }}>Downloads</Text>
        <View style={{ width: 40 }} />
      </View>

      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: spacing.lg,
          paddingBottom: insets.bottom + spacing.xxl,
        }}
        showsVerticalScrollIndicator={false}
      >
        <SectionLabel>Audio quality</SectionLabel>
        <Card>
          {AUDIO_QUALITY_OPTIONS.map((option, index) => {
            const active = downloadPrefs.audioQuality === option.id;
            return (
              <Pressable
                key={option.id}
                onPress={() => downloadPrefs.setAudioQuality(option.id)}
                accessibilityRole="radio"
                accessibilityState={{ selected: active }}
                accessibilityLabel={`${option.label}, ${option.targetKbps} kilobits per second target`}
                style={({ pressed }) => ({
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: spacing.md,
                  paddingHorizontal: spacing.md,
                  paddingVertical: spacing.md,
                  borderBottomWidth: index === AUDIO_QUALITY_OPTIONS.length - 1 ? 0 : 1,
                  borderBottomColor: colors.borderSoft,
                  opacity: pressed ? 0.7 : 1,
                })}
              >
                <Ionicons
                  name={active ? 'radio-button-on' : 'radio-button-off'}
                  size={20}
                  color={active ? colors.accent : colors.textMuted}
                />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 15, fontWeight: '600', color: colors.text }}>
                    {option.label}
                  </Text>
                  <Text style={{ fontSize: 12, color: colors.textMuted, marginTop: 2 }}>
                    {option.description}
                  </Text>
                </View>
                {active ? (
                  <Text style={{ fontSize: 11, fontWeight: '700', color: colors.accent }}>
                    SELECTED
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </Card>
        <Text
          style={{
            fontSize: 12,
            color: colors.textMuted,
            marginTop: -spacing.md,
            marginBottom: spacing.xl,
            lineHeight: 17,
          }}
        >
          These are target preferences. Sinc uses the best legitimate source available for each
          track and never upscales lower-quality audio or claims a higher quality than the source.
          The Downloads screen shows the actual container when it is known.
        </Text>

        <SectionLabel>Offline extras</SectionLabel>
        <Card>
          <ToggleRow
            icon="document-text-outline"
            title="Download lyrics"
            description="Save available lyrics for offline listening."
            value={downloadPrefs.downloadLyrics}
            onChange={downloadPrefs.setDownloadLyrics}
          />
          <ToggleRow
            icon="videocam-outline"
            title="Download Canvas"
            description="Save available Canvas videos for offline playback."
            value={downloadPrefs.downloadCanvas}
            onChange={downloadPrefs.setDownloadCanvas}
            last
          />
        </Card>
        <Text
          style={{
            fontSize: 12,
            color: colors.textMuted,
            marginTop: -spacing.md,
            marginBottom: spacing.xl,
            lineHeight: 17,
          }}
        >
          Extras never block the audio download. If lyrics or Canvas are unavailable, the song still
          plays offline; you can retry each extra separately from Downloads.
        </Text>

        <SectionLabel>Connection & location</SectionLabel>
        <Card>
          <ToggleRow
            icon="wifi-outline"
            title="Download on Wi-Fi only"
            description="Pause transfers when the device leaves Wi-Fi."
            value={profile.downloadOnWifiOnly}
            onChange={profile.setDownloadOnWifiOnly}
          />
          <Pressable
            onPress={() => setFolderPickerVisible(true)}
            accessibilityRole="button"
            accessibilityLabel="Choose download folder"
            style={({ pressed }) => ({
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.md,
              paddingHorizontal: spacing.md,
              paddingVertical: spacing.md,
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <Ionicons name="folder-outline" size={20} color={colors.textSecondary} />
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 15, fontWeight: '600', color: colors.text }}>
                Download folder
              </Text>
              <Text style={{ fontSize: 12, color: colors.textMuted, marginTop: 2 }}>
                Where new audio files are saved
              </Text>
            </View>
            <Text style={{ fontSize: 13, color: colors.textMuted }}>{profile.downloadFolder}</Text>
            <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
          </Pressable>
        </Card>
      </ScrollView>

      <Modal
        visible={folderPickerVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setFolderPickerVisible(false)}
      >
        <View
          style={{
            flex: 1,
            backgroundColor: 'rgba(0,0,0,0.6)',
            justifyContent: 'center',
            padding: spacing.lg,
          }}
        >
          <View
            style={{
              backgroundColor: colors.card,
              borderRadius: radii.lg,
              padding: spacing.lg,
              gap: spacing.sm,
            }}
          >
            <Text variant="headline">Download folder</Text>
            <Text variant="small" style={{ color: colors.textSecondary }}>
              New downloads are saved here. Existing files stay where they are and are still found
              when scanning.
            </Text>
            {DOWNLOAD_FOLDERS.map((folder) => {
              const active = profile.downloadFolder === folder;
              return (
                <Pressable
                  key={folder}
                  onPress={() => {
                    profile.setDownloadFolder(folder);
                    setFolderPickerVisible(false);
                    toast(`Downloads will be saved to ${folder}`, 'success');
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`Use ${folder}`}
                  style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: spacing.sm,
                    paddingVertical: spacing.sm,
                    paddingHorizontal: spacing.sm,
                    borderRadius: radii.md,
                    backgroundColor: active ? colors.accentSoft : colors.background,
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  <Ionicons
                    name={active ? 'radio-button-on' : 'radio-button-off'}
                    size={18}
                    color={active ? colors.accent : colors.textMuted}
                  />
                  <Text style={{ fontSize: 15, fontWeight: '600', color: colors.text }}>
                    {folder}
                  </Text>
                </Pressable>
              );
            })}
            <PrimaryButton
              label="Close"
              variant="secondary"
              onPress={() => setFolderPickerVisible(false)}
            />
          </View>
        </View>
      </Modal>
    </View>
  );
}
