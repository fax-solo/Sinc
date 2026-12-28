import { View } from 'react-native';
import { colors, spacing } from '../theme';
import { Rise, Springy } from '../components/Motion';
import { centred, RecordDisc, RecordSheen } from '../components/Record';
import { SettingsGroup } from '../components/Settings';
import { Text } from '../components/Text';
import type { AdminData, LabelCount } from '../../services/online/adminApi';
import { formatBytes } from '../../utils/format';
import { AdminRow, Face } from './AdminRow';
import { DayChart } from './DayChart';
import { ago, many, newestVersion, percent } from './adminModel';

const RECORD = 116;
const KINDS: Record<string, string> = {
  install: 'Installed Sinc',
  open: 'Opened Sinc',
  update: 'Updated',
};

export const kindLabel = (kind: string, version: string | null) =>
  `${KINDS[kind] ?? kind}${kind === 'update' && version ? ` to ${version}` : ''}`;

export function AdminOverview({
  data,
  onPhone,
  onFindPhones,
}: {
  data: AdminData;
  onPhone: (id: string) => void;
  /** Opens the phones that match, from a bar. */
  onFindPhones: (query: string) => void;
}) {
  const { stats, phones, online } = data;
  const { totals } = stats;
  const latest = newestVersion(phones);
  const onLatest = stats.versions.find((version) => version.label === latest)?.count ?? 0;
  const difference = totals.newWeek - totals.newWeekBefore;

  return (
    <>
      <Rise
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.md,
          marginBottom: spacing.xl,
        }}
      >
        <View style={{ width: RECORD, height: RECORD }}>
          <RecordDisc size={RECORD}>
            <View
              style={[
                centred(RECORD, 66),
                {
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: colors.accent,
                },
              ]}
            >
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                style={{
                  fontSize: 28,
                  lineHeight: 34,
                  paddingHorizontal: 6,
                  fontWeight: '900',
                  letterSpacing: -1,
                  color: colors.onAccent,
                }}
              >
                {totals.active.toLocaleString()}
              </Text>
            </View>
          </RecordDisc>
          <RecordSheen size={RECORD} />
        </View>
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={{ fontSize: 22, lineHeight: 27, fontWeight: '900', letterSpacing: -0.6 }}>
            {totals.installs === 0
              ? 'Waiting for the first phone'
              : `${many(totals.active, 'phone')} used Sinc this week`}
          </Text>
          <Text color="textSecondary">
            {percent(totals.active, totals.installs)} of {many(totals.installs, 'install')}
          </Text>
        </View>
      </Rise>

      <Rise
        delay={60}
        style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginBottom: 30 }}
      >
        <Tile value={totals.activeDay.toLocaleString()} label="Active today" />
        <Tile
          value={totals.newWeek.toLocaleString()}
          label="New this week"
          detail={
            difference === 0
              ? 'Same as last week'
              : `${Math.abs(difference)} ${difference > 0 ? 'more' : 'fewer'} than last week`
          }
          good={difference > 0}
        />
        <Tile
          value={online.totals.accounts.toLocaleString()}
          label="Accounts"
          detail={online.totals.newWeek ? `+${online.totals.newWeek} this week` : 'None new'}
          good={online.totals.newWeek > 0}
        />
        <Tile
          value={percent(totals.returned, totals.older)}
          label="Came back"
          detail="Of phones over a week old"
        />
        <Tile
          value={percent(onLatest, totals.installs)}
          label="Up to date"
          detail={latest ? `On version ${latest}` : undefined}
        />
        <Tile
          value={online.totals.links.toLocaleString()}
          label="Shared playlists"
          detail={`${formatBytes(online.totals.bytes)} saved online`}
        />
      </Rise>

      <SettingsGroup title="Activity" order={2} plain>
        <DayChart data={data} />
      </SettingsGroup>

      <Meters title="Versions" rows={stats.versions} onPick={onFindPhones} />
      <Meters title="Phones" rows={stats.models} onPick={onFindPhones} />
      <Meters
        title="Android"
        rows={stats.systems}
        prefix="Android "
        onPick={(version) => onFindPhones(`android ${version}`)}
      />

      <SettingsGroup title="Latest" order={3} plain>
        {stats.recent.length === 0 ? (
          <Text color="textSecondary">Nothing has happened yet</Text>
        ) : (
          stats.recent.map((event, index) => (
            <AdminRow
              key={`${event.install_id}-${event.at}-${index}`}
              face={<Face name={event.username ?? undefined} />}
              title={event.username || 'No name'}
              detail={`${kindLabel(event.kind, event.app_version)} · ${ago(event.at)}`}
              onPress={() => onPhone(event.install_id)}
            />
          ))
        )}
      </SettingsGroup>
    </>
  );
}

function Tile({
  value,
  label,
  detail,
  good,
}: {
  value: string;
  label: string;
  detail?: string;
  good?: boolean;
}) {
  return (
    <View
      style={{
        // Two to a row, more when the phone lies on its side.
        flexGrow: 1,
        flexBasis: 148,
        minHeight: 104,
        borderRadius: 22,
        padding: 14,
        backgroundColor: colors.glass,
      }}
    >
      <Text style={{ fontSize: 28, lineHeight: 33, fontWeight: '900', letterSpacing: -1 }}>
        {value}
      </Text>
      <Text variant="bodyStrong">{label}</Text>
      {detail ? (
        <Text variant="small" style={good ? { color: colors.accentBright } : undefined}>
          {detail}
        </Text>
      ) : null}
    </View>
  );
}

function Meters({
  title,
  rows,
  prefix = '',
  onPick,
}: {
  title: string;
  rows: LabelCount[];
  prefix?: string;
  onPick: (label: string) => void;
}) {
  if (rows.length === 0) return null;
  const most = Math.max(...rows.map((row) => row.count));
  return (
    <SettingsGroup title={title} order={3} plain>
      <View
        style={{
          borderRadius: 24,
          backgroundColor: colors.glass,
          padding: spacing.md,
          gap: spacing.md,
        }}
      >
        {rows.map((row) => (
          <Springy
            key={row.label}
            onPress={() => onPick(row.label)}
            label={`${prefix}${row.label}, ${many(row.count, 'phone')}. Show them`}
            give={0.98}
            style={{ gap: 7 }}
          >
            <View style={{ flexDirection: 'row', gap: spacing.sm }}>
              <Text variant="bodyStrong" numberOfLines={1} style={{ flex: 1 }}>
                {prefix}
                {row.label}
              </Text>
              <Text color="textSecondary">{row.count.toLocaleString()}</Text>
            </View>
            <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.glass }}>
              <View
                style={{
                  width: `${(row.count / most) * 100}%`,
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: colors.accent,
                }}
              />
            </View>
          </Springy>
        ))}
      </View>
    </SettingsGroup>
  );
}
