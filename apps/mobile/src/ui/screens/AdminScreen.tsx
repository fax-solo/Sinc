/** The dashboard, for admins: the same numbers as the web page, inside the app. */
import { useCallback, useEffect, useState, type ComponentProps, type ReactElement } from 'react';
import { BackHandler, FlatList, Pressable, RefreshControl, ScrollView, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../../app/navigation/types';
import { usePageSides } from '../../hooks/usePageSides';
import { refreshAccount } from '../../services/online/account';
import { useAccountStore } from '../../services/online/accountStore';
import { loadAdmin, type AdminData } from '../../services/online/adminApi';
import { OnlineError } from '../../services/online/onlineApi';
import { AdminOverview } from '../admin/AdminOverview';
import { AdminRow, Face, StatePill } from '../admin/AdminRow';
import { AdminSheet, type AdminTarget } from '../admin/AdminSheet';
import { ago, many, passes, phoneText, search, type AdminFilter } from '../admin/adminModel';
import { GlassButton } from '../components/Buttons';
import { FilterChip, SearchInput } from '../components/Fields';
import { toast } from '../components/Overlays';
import { RoomLight } from '../components/RoomLight';
import { PageHeader } from '../components/Screen';
import { EmptyState, ErrorState, ListSkeleton, SkeletonBlock } from '../components/State';
import { Text } from '../components/Text';
import { LIST_PACE } from '../components/listPace';
import { colors, pageGutter, spacing, tabBarHeight } from '../theme';

type Tab = 'overview' | 'accounts' | 'phones' | 'shared';
type IconName = ComponentProps<typeof Ionicons>['name'];

const TABS: Array<{ key: Tab; label: string; icon: IconName; active: IconName }> = [
  { key: 'overview', label: 'Overview', icon: 'stats-chart-outline', active: 'stats-chart' },
  { key: 'accounts', label: 'Accounts', icon: 'people-outline', active: 'people' },
  { key: 'phones', label: 'Phones', icon: 'phone-portrait-outline', active: 'phone-portrait' },
  { key: 'shared', label: 'Shared', icon: 'share-social-outline', active: 'share-social' },
];

const ALL: { key: AdminFilter; label: string } = { key: 'all', label: 'All' };
const WEEK: { key: AdminFilter; label: string } = { key: 'week', label: 'This week' };
const BLOCKED: { key: AdminFilter; label: string } = { key: 'blocked', label: 'Blocked' };

export function AdminScreen({ navigation }: NativeStackScreenProps<RootStackParamList, 'Admin'>) {
  const insets = useSafeAreaInsets();
  const sides = usePageSides();
  const admin = useAccountStore((state) => state.admin);
  const [data, setData] = useState<AdminData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [tab, setTab] = useState<Tab>('overview');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<AdminFilter>('all');
  const [target, setTarget] = useState<AdminTarget | null>(null);

  const load = useCallback(
    () =>
      loadAdmin().then(
        (next) => {
          setData(next);
          setError(null);
        },
        (problem: unknown) => {
          // Shows at once when the role is gone, instead of numbers that stay.
          if (problem instanceof OnlineError && problem.code === 'not_admin') {
            setData(null);
            void refreshAccount();
          }
          setError(problem instanceof Error ? problem.message : 'The dashboard could not load.');
          throw problem;
        }
      ),
    []
  );
  useEffect(() => {
    load().catch(() => undefined);
  }, [load]);

  const refresh = () => {
    setRefreshing(true);
    load()
      .catch((problem: unknown) => {
        if (data) toast(problem instanceof Error ? problem.message : 'Could not refresh', 'error');
      })
      .finally(() => setRefreshing(false));
  };

  const open = (next: Tab, find = '') => {
    setTab(next);
    setQuery(find);
    setFilter('all');
  };

  useEffect(() => {
    if (tab === 'overview') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setTab('overview');
      return true;
    });
    return () => subscription.remove();
  }, [tab]);

  const header = (
    <PageHeader
      title={TABS.find((item) => item.key === tab)!.label}
      subtitle={tab === 'overview' ? 'Your side of Sinc' : undefined}
      onBack={() => navigation.goBack()}
      right={<GlassButton icon="refresh" label="Refresh" onPress={refresh} />}
    />
  );
  const page = {
    paddingTop: insets.top + spacing.xs,
    ...sides.pad(pageGutter),
    paddingBottom: spacing.xxl,
  };
  const refreshControl = (
    <RefreshControl
      refreshing={refreshing}
      onRefresh={refresh}
      tintColor={colors.accent}
      colors={[colors.accent]}
      progressBackgroundColor={colors.surface}
    />
  );

  function list<T>(
    items: T[],
    textOf: (item: T) => string,
    idOf: (item: T) => string,
    row: (item: T) => ReactElement,
    options: {
      unit: string;
      hint: string;
      none: string;
      note: string;
      filters?: Array<{ key: AdminFilter; label: string }>;
    }
  ) {
    const found = search(items, query, textOf);
    return (
      <FlatList
        {...LIST_PACE}
        // Another list starts at its top.
        key={tab}
        style={{ flex: 1 }}
        data={found}
        keyExtractor={idOf}
        renderItem={({ item }) => row(item)}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={page}
        refreshControl={refreshControl}
        ListHeaderComponent={
          <View style={{ gap: spacing.sm, marginBottom: spacing.xs }}>
            {header}
            <SearchInput
              value={query}
              onChangeText={setQuery}
              placeholder={options.hint}
              containerStyle={{ marginTop: -spacing.xs }}
            />
            {options.filters ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
                {options.filters.map((item) => (
                  <FilterChip
                    key={item.key}
                    label={item.label}
                    active={filter === item.key}
                    onPress={() => setFilter(item.key)}
                  />
                ))}
              </View>
            ) : null}
            <Text variant="small">{many(found.length, options.unit)}</Text>
          </View>
        }
        ListEmptyComponent={
          <EmptyState
            icon="search"
            title={query || filter !== 'all' ? 'Nothing matches' : options.none}
          />
        }
        ListFooterComponent={
          <Text variant="small" style={{ marginTop: spacing.lg, lineHeight: 18 }}>
            {options.note}
          </Text>
        }
      />
    );
  }

  let content: ReactElement;
  if (!data) {
    content = (
      <ScrollView contentContainerStyle={page}>
        {header}
        {error || !admin ? (
          <ErrorState
            title="The dashboard did not open"
            message={error ?? 'This account is not an admin.'}
            onRetry={() => {
              setError(null);
              load().catch(() => undefined);
            }}
          />
        ) : (
          <View style={{ gap: spacing.md }}>
            <SkeletonBlock height={116} radius={24} />
            <SkeletonBlock height={220} radius={24} />
            <ListSkeleton rows={4} />
          </View>
        )}
      </ScrollView>
    );
  } else if (tab === 'overview') {
    content = (
      <ScrollView
        contentContainerStyle={page}
        showsVerticalScrollIndicator={false}
        refreshControl={refreshControl}
      >
        {header}
        <AdminOverview
          data={data}
          onPhone={(id) =>
            data.phones.some((phone) => phone.install_id === id)
              ? setTarget({ type: 'phone', id })
              : toast('This phone is not among the last 500')
          }
          onFindPhones={(text) => open('phones', text)}
        />
      </ScrollView>
    );
  } else if (tab === 'accounts') {
    content = list(
      data.online.accounts.filter((item) => passes(item, filter)),
      (item) => `@${item.username}`,
      (item) => item.id,
      (item) => (
        <AdminRow
          face={<Face name={item.username} />}
          title={`@${item.username}`}
          detail={`Seen ${ago(item.last_seen)} · ${many(item.playlists, 'playlist')}`}
          right={<StatePill blocked={item.blocked} admin={item.admin} />}
          onPress={() => setTarget({ type: 'account', id: item.id })}
        />
      ),
      {
        unit: 'account',
        hint: 'Search accounts',
        none: 'No accounts yet',
        note: 'Blocking an account also blocks the phones signed in to it. What an account saved is never shown here.',
        filters: [ALL, WEEK, BLOCKED, { key: 'admin', label: 'Admins' }],
      }
    );
  } else if (tab === 'phones') {
    content = list(
      data.phones.filter((item) => passes(item, filter)),
      phoneText,
      (item) => item.install_id,
      (item) => (
        <AdminRow
          face={<Face name={item.username ?? undefined} />}
          title={item.username || 'No name'}
          detail={[`Seen ${ago(item.last_seen)}`, item.app_version, item.model]
            .filter(Boolean)
            .join(' · ')}
          right={<StatePill blocked={item.blocked} />}
          onPress={() => setTarget({ type: 'phone', id: item.install_id })}
        />
      ),
      {
        unit: 'phone',
        hint: 'Name, version or phone',
        none: 'No phones yet',
        note: 'Names are typed by people and can be anything. A phone gets a new id when Sinc is installed again, and one that stays offline cannot be blocked.',
        filters: [ALL, WEEK, { key: 'new', label: 'New' }, BLOCKED],
      }
    );
  } else {
    content = list(
      data.online.links,
      (item) => `${item.name} @${item.username ?? ''} ${item.id}`,
      (item) => item.id,
      (item) => (
        <AdminRow
          face={<Face icon="musical-notes" />}
          title={item.name}
          detail={`${many(item.track_count, 'song')} · ${
            item.username ? `@${item.username}` : 'no account'
          }`}
          onPress={() => setTarget({ type: 'link', id: item.id })}
        />
      ),
      {
        unit: 'playlist',
        hint: 'Search shared playlists',
        none: 'Nothing shared yet',
        note: 'Anyone with a link can open these. Removing one stops the link, and leaves the playlist on its owner’s phone.',
      }
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <RoomLight strength={0.28} height={360} />
      <View style={{ flex: 1 }}>{content}</View>
      {data ? (
        <View
          accessibilityRole="tablist"
          style={{
            minHeight: tabBarHeight + insets.bottom,
            paddingBottom: insets.bottom,
            ...sides.pad(spacing.sm),
            flexDirection: 'row',
            backgroundColor: colors.background,
          }}
        >
          {TABS.map((item) => {
            const active = item.key === tab;
            return (
              <Pressable
                key={item.key}
                onPress={() => open(item.key)}
                accessibilityRole="tab"
                accessibilityLabel={item.label}
                accessibilityState={{ selected: active }}
                style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3 }}
              >
                <Ionicons
                  name={active ? item.active : item.icon}
                  size={22}
                  color={active ? colors.accent : colors.textMuted}
                />
                <Text
                  variant="caption"
                  style={{
                    color: active ? colors.accent : colors.textMuted,
                    fontWeight: active ? '700' : '500',
                  }}
                >
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {data && target ? (
        <AdminSheet
          key={`${target.type}-${target.id}`}
          target={target}
          data={data}
          onClose={() => setTarget(null)}
          onChanged={() => load().catch(() => undefined)}
        />
      ) : null}
    </View>
  );
}
