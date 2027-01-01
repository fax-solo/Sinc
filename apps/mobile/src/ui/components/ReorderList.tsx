/** A list whose rows can be carried to another place: hold a row, then drag. */
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  Animated,
  FlatList,
  PanResponder,
  View,
  type CellRendererProps,
  type GestureResponderEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { LIST_PACE } from './listPace';
import { DragOrder, keysOf, stepAside, type Drag } from './dragOrder';

const DragContext = createContext<{ order: DragOrder; rows: readonly unknown[] } | null>(null);

/**
 * One fact about the drag. Only what depends on it is drawn again: a long list
 * is too slow for that at every step. With other rows the places no longer fit,
 * so nothing may look moved.
 */
function useDrag<V>(order: DragOrder, rows: readonly unknown[], pick: (drag: Drag | null) => V): V {
  return useSyncExternalStore(order.subscribe, () => {
    const drag = order.current();
    return pick(drag?.rows === rows ? drag : null);
  });
}

const NO_ORDER = new DragOrder();

/** What a row needs on whatever lifts it. */
export interface RowGrip {
  lift: (event: GestureResponderEvent) => void;
  release: () => void;
  carried: boolean;
}

function Cell({ index, children, style, onLayout }: CellRendererProps<unknown>) {
  const context = useContext(DragContext);
  const [aside] = useState(() => new Animated.Value(0));
  const order = context?.order ?? NO_ORDER;
  const rows = context?.rows ?? [];
  const dragging = useDrag(order, rows, (drag) => drag !== null);
  const carried = useDrag(order, rows, (drag) => drag?.from === index);
  const target = useDrag(order, rows, (drag) => stepAside(drag, index, order.rowHeight));
  useLayoutEffect(() => {
    if (!dragging) {
      aside.stopAnimation();
      aside.setValue(0);
      return;
    }
    Animated.timing(aside, { toValue: target, duration: 140, useNativeDriver: false }).start();
  }, [aside, dragging, target]);
  const translateY = !dragging ? 0 : carried ? order.y : aside;
  return (
    <Animated.View
      onLayout={onLayout}
      style={[style, { zIndex: carried ? 1 : 0, transform: [{ translateY }] }]}
    >
      {children as ReactNode}
    </Animated.View>
  );
}

export function ReorderList<T extends { id: string }>({
  rows,
  renderRow,
  onMove,
  header,
  footer,
  contentContainerStyle,
}: {
  /** Has to stay the same array while nothing changes. */
  rows: T[];
  renderRow: (row: T, index: number, grip: RowGrip) => ReactElement;
  onMove: (from: number, to: number) => boolean;
  header: ReactElement;
  footer: ReactElement | null;
  contentContainerStyle?: StyleProp<ViewStyle>;
}) {
  const [order] = useState(() => new DragOrder());
  const frame = useRef<View>(null);
  const list = useRef<FlatList<T>>(null);
  const carried = useDrag(order, rows, (drag) => drag?.from ?? -1);
  const keys = useMemo(() => keysOf(rows), [rows]);

  useLayoutEffect(() => {
    order.use({
      rows,
      move: onMove,
      scrollTo: (offset) => list.current?.scrollToOffset({ offset, animated: false }),
    });
  }, [order, rows, onMove]);
  useEffect(() => () => order.stop(), [order]);

  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: () => order.take(),
        onPanResponderTerminationRequest: () => false,
        onPanResponderMove: (event) => order.follow(event.nativeEvent.pageY),
        onPanResponderRelease: () => order.drop(),
        onPanResponderTerminate: () => order.drop(),
      }),
    [order]
  );
  const context = useMemo(() => ({ order, rows }), [order, rows]);

  return (
    <DragContext.Provider value={context}>
      <View
        ref={frame}
        style={{ flex: 1 }}
        onLayout={() =>
          frame.current?.measureInWindow((_x, y, _width, height) => order.placed(y, height))
        }
        {...pan.panHandlers}
      >
        <FlatList
          {...LIST_PACE}
          ref={list}
          data={rows}
          extraData={carried}
          keyExtractor={(_row, index) => keys[index] ?? String(index)}
          CellRendererComponent={Cell}
          // A carried row is far from where it was laid out, and would vanish.
          removeClippedSubviews={false}
          scrollEnabled={carried < 0}
          scrollEventThrottle={16}
          onScroll={(event) => order.scrolled(event.nativeEvent.contentOffset.y)}
          onContentSizeChange={(_width, height) => order.contentSize(height)}
          ListHeaderComponent={header}
          ListFooterComponent={footer}
          contentContainerStyle={contentContainerStyle}
          showsVerticalScrollIndicator={false}
          renderItem={({ item, index }) => (
            <View
              onLayout={
                index === 0
                  ? (event) => {
                      order.measured(event.nativeEvent.layout.height);
                    }
                  : undefined
              }
            >
              {renderRow(item, index, {
                lift: (event) => order.lift(index, event.nativeEvent.pageY),
                release: () => order.released(),
                carried: carried === index,
              })}
            </View>
          )}
        />
      </View>
    </DragContext.Provider>
  );
}
