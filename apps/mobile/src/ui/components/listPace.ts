/**
 * How much of a long list exists beyond the screen. The default keeps ten
 * screens in each direction, which a slow phone spends its time building.
 */
export const LIST_PACE = {
  initialNumToRender: 10,
  maxToRenderPerBatch: 8,
  windowSize: 9,
} as const;
