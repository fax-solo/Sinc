import { Modal, Pressable, View } from 'react-native';
import { Logo } from './Logo';
import { Text } from './Text';
import { SheetWindow } from './SheetWindow';
import { colors, radii, spacing } from '../theme';

interface LogOutModalProps {
  visible: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function LogOutModal({ visible, onCancel, onConfirm }: LogOutModalProps) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onCancel}
    >
      <SheetWindow />
      <View
        style={{
          flex: 1,
          backgroundColor: 'rgba(0,0,0,0.7)',
          alignItems: 'center',
          justifyContent: 'center',
          paddingHorizontal: spacing.xl,
        }}
      >
        <View
          style={{
            width: '100%',
            maxWidth: 340,
            backgroundColor: '#161E1B',
            borderRadius: radii.xl,
            borderWidth: 1,
            borderColor: colors.borderSoft,
            padding: spacing.xl,
            alignItems: 'center',
          }}
        >
          <View style={{ marginBottom: spacing.md }}>
            <Logo size={58} />
          </View>

          <Text
            style={{
              fontSize: 20,
              fontWeight: '800',
              color: colors.text,
              marginBottom: spacing.xs,
            }}
          >
            Log Out
          </Text>

          <Text
            style={{
              fontSize: 14,
              color: colors.textMuted,
              textAlign: 'center',
              lineHeight: 20,
              marginBottom: spacing.xl,
            }}
          >
            Are you sure you want to log out from your account?
          </Text>

          {/* Action Buttons */}
          <View style={{ flexDirection: 'row', gap: spacing.md, width: '100%' }}>
            <Pressable
              onPress={onCancel}
              style={({ pressed }) => ({
                flex: 1,
                paddingVertical: 14,
                borderRadius: radii.full,
                backgroundColor: colors.card,
                alignItems: 'center',
                justifyContent: 'center',
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <Text style={{ fontSize: 15, fontWeight: '700', color: colors.textSecondary }}>
                Cancel
              </Text>
            </Pressable>

            <Pressable
              onPress={onConfirm}
              style={({ pressed }) => ({
                flex: 1,
                paddingVertical: 14,
                borderRadius: radii.full,
                backgroundColor: colors.accent,
                alignItems: 'center',
                justifyContent: 'center',
                opacity: pressed ? 0.85 : 1,
              })}
            >
              <Text style={{ fontSize: 15, fontWeight: '700', color: colors.onAccent }}>
                Log Out
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}
