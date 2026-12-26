import { createContext, forwardRef, useCallback, useContext, type ForwardedRef } from 'react';
import type { Pressable as NativePressable, PressableProps, View } from 'react-native';
import { Pressable as WebPressable } from 'react-native-web';

// react-native-web has no types of its own for the ref.
const BrowserPressable = WebPressable as unknown as typeof NativePressable;
const InsidePressable = createContext(false);

/**
 * Rows are pressable and hold buttons of their own. HTML forbids a <button>
 * inside a <button>, so the inner one becomes a <div> with the button role.
 */
export const Pressable = forwardRef(function Pressable(
  props: PressableProps,
  ref: ForwardedRef<View>
) {
  const isInside = useContext(InsidePressable);
  const asDiv = isInside && (props.accessibilityRole === 'button' || props.role === 'button');
  const attach = useCallback(
    (node: View | null) => {
      if (asDiv) (node as unknown as HTMLElement | null)?.setAttribute('role', 'button');
      if (typeof ref === 'function') ref(node);
      else if (ref) ref.current = node;
    },
    [asDiv, ref]
  );
  const own = asDiv ? { ...props, accessibilityRole: undefined, role: undefined } : props;
  return (
    <InsidePressable.Provider value={true}>
      <BrowserPressable {...own} ref={attach} />
    </InsidePressable.Provider>
  );
});
