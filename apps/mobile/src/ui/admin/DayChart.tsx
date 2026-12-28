import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { colors, spacing } from '../theme';
import { FilterChip } from '../components/Fields';
import { Text } from '../components/Text';
import type { AdminData, DayCount } from '../../services/online/adminApi';
import { chartTop, dateOf, lastDays, many, shortDate } from './adminModel';

const HEIGHT = 150;
/** Room for the numbers of the scale, beside the bars. */
const SCALE = 34;
const RANGES = [7, 30, 90] as const;

type Metric = 'active' | 'installs' | 'accounts';
const METRICS: Record<Metric, { label: string; unit: string; rows: (d: AdminData) => DayCount[] }> =
  {
    active: { label: 'Active phones', unit: 'active phone', rows: (d) => d.stats.activeByDay },
    installs: { label: 'Installs', unit: 'new install', rows: (d) => d.stats.installsByDay },
    accounts: { label: 'Accounts', unit: 'new account', rows: (d) => d.online.accountsByDay },
  };

/** One bar a day. Touching the chart reads a day out above it. */
export function DayChart({ data }: { data: AdminData }) {
  const [metric, setMetric] = useState<Metric>('active');
  const [days, setDays] = useState<(typeof RANGES)[number]>(30);
  const [width, setWidth] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [numbers, setNumbers] = useState(false);

  const { label, unit, rows } = METRICS[metric];
  const points = lastDays(rows(data), days);
  const total = points.reduce((sum, point) => sum + point.value, 0);
  const top = chartTop(Math.max(...points.map((point) => point.value)));
  const slot = width > 0 ? (width - SCALE) / days : 0;
  const bar = Math.max(1.5, Math.min(24, slot - 2));
  const day = picked === null ? undefined : points[picked];
  const average = (total / days).toFixed(1).replace(/\.0$/, '');

  const pick = (x: number) =>
    setPicked(slot > 0 ? Math.max(0, Math.min(days - 1, Math.floor(x / slot))) : null);

  return (
    <View style={{ borderRadius: 24, backgroundColor: colors.glass, padding: spacing.md, gap: 14 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
        {(Object.keys(METRICS) as Metric[]).map((key) => (
          <FilterChip
            key={key}
            label={METRICS[key].label}
            active={key === metric}
            onPress={() => {
              setMetric(key);
              setPicked(null);
            }}
          />
        ))}
      </View>

      <View accessibilityLiveRegion="polite">
        <Text style={{ fontSize: 34, lineHeight: 39, fontWeight: '900', letterSpacing: -1.2 }}>
          {day
            ? day.value.toLocaleString()
            : metric === 'active'
              ? average
              : total.toLocaleString()}
        </Text>
        <Text color="textSecondary">
          {day
            ? `${unit}${day.value === 1 ? '' : 's'} on ${dateOf(day.date)}`
            : metric === 'active'
              ? `phones on an average day, last ${days} days`
              : `${unit}${total === 1 ? '' : 's'} in ${days} days`}
        </Text>
      </View>

      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={`${label} per day, last ${days} days. Total ${total}.`}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderGrant={(event) => pick(event.nativeEvent.locationX)}
        onResponderMove={(event) => pick(event.nativeEvent.locationX)}
      >
        {/* The finger is measured against the chart, so nothing inside may take it. */}
        <View pointerEvents="none">
          <View style={{ height: HEIGHT }}>
            {[top, top / 2, 0].map((tick, index) => (
              <View
                key={index}
                style={{
                  position: 'absolute',
                  top: (index * HEIGHT) / 2,
                  left: 0,
                  right: 0,
                  flexDirection: 'row',
                }}
              >
                <View style={{ flex: 1, height: 1, backgroundColor: colors.borderSoft }} />
                <Text
                  variant="caption"
                  align="right"
                  style={{ width: SCALE, marginTop: -8, height: 16 }}
                >
                  {tick.toLocaleString()}
                </Text>
              </View>
            ))}
            <View style={{ flexDirection: 'row', height: HEIGHT, alignItems: 'flex-end' }}>
              {slot > 0
                ? points.map((point, index) => (
                    <View key={index} style={{ width: slot, alignItems: 'center' }}>
                      <View
                        style={{
                          width: bar,
                          height: (point.value / top) * HEIGHT,
                          borderTopLeftRadius: Math.min(4, bar / 2),
                          borderTopRightRadius: Math.min(4, bar / 2),
                          backgroundColor: index === picked ? colors.white : colors.accent,
                        }}
                      />
                    </View>
                  ))
                : null}
            </View>
          </View>
          <View
            style={{
              flexDirection: 'row',
              justifyContent: 'space-between',
              marginTop: spacing.xs,
              marginRight: SCALE,
            }}
          >
            {[0, Math.floor((days - 1) / 2), days - 1].map((index) => (
              <Text key={index} variant="caption">
                {shortDate(points[index]!.date)}
              </Text>
            ))}
          </View>
        </View>
      </View>

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
        {RANGES.map((range) => (
          <FilterChip
            key={range}
            label={`${range} days`}
            active={range === days}
            onPress={() => {
              setDays(range);
              setPicked(null);
            }}
          />
        ))}
      </View>
      <Pressable
        onPress={() => setNumbers((shown) => !shown)}
        accessibilityRole="button"
        accessibilityState={{ expanded: numbers }}
        hitSlop={8}
      >
        <Text variant="small" style={{ fontWeight: '700', color: colors.accentBright }}>
          {numbers ? 'Hide the numbers' : 'Show the numbers'}
        </Text>
      </Pressable>
      {numbers ? (
        <View style={{ gap: 6 }}>
          {total === 0 ? <Text color="textSecondary">Nothing in these days</Text> : null}
          {points
            .filter((point) => point.value > 0)
            .reverse()
            .map((point) => (
              <View
                key={point.date.getTime()}
                style={{ flexDirection: 'row', justifyContent: 'space-between' }}
              >
                <Text color="textSecondary">{dateOf(point.date)}</Text>
                <Text variant="bodyStrong">{many(point.value, unit)}</Text>
              </View>
            ))}
        </View>
      ) : null}
    </View>
  );
}
