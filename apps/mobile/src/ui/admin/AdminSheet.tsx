import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { colors, spacing } from '../theme';
import { PrimaryButton } from '../components/Buttons';
import { Field, FilterChip } from '../components/Fields';
import { BottomSheet, ConfirmDialog, toast } from '../components/Overlays';
import { Text } from '../components/Text';
import {
  blockAccount,
  blockPhone,
  loadLink,
  loadPhone,
  removeAccount,
  removeLink,
  type AdminAccount,
  type AdminData,
  type AdminLink,
  type AdminPhone,
} from '../../services/online/adminApi';
import { formatBytes } from '../../utils/format';
import { kindLabel } from './AdminOverview';
import { Face, StatePill } from './AdminRow';
import { ago, dateOf, many, momentOf } from './adminModel';

export interface AdminTarget {
  type: 'account' | 'phone' | 'link';
  id: string;
}

const REASONS = ['Spam', 'Abuse', 'Offensive name', 'Broke the rules'];

const messageOf = (error: unknown) => (error instanceof Error ? error.message : 'That failed');

interface Removal {
  title: string;
  message: string;
  action: string;
  done: string;
  run: () => Promise<unknown>;
}

/** Everything about one account, phone or link, and what can be done about it. */
export function AdminSheet({
  target,
  data,
  onClose,
  onChanged,
}: {
  target: AdminTarget;
  data: AdminData;
  onClose: () => void;
  /** Loads the lists again; resolves when they are current. */
  onChanged: () => Promise<unknown>;
}) {
  const [blocking, setBlocking] = useState(false);
  const [reason, setReason] = useState('');
  const [removal, setRemoval] = useState<Removal | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (work: () => Promise<unknown>, done: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await work();
      onClose();
      toast(done, 'success');
      await onChanged();
    } catch (error) {
      setBusy(false);
      onClose();
      toast(messageOf(error), 'error');
    }
  };

  const account =
    target.type === 'account' ? data.online.accounts.find((item) => item.id === target.id) : null;
  const phone =
    target.type === 'phone' ? data.phones.find((item) => item.install_id === target.id) : null;
  const link = target.type === 'link' ? data.online.links.find((i) => i.id === target.id) : null;
  if (!account && !phone && !link) return null;

  const who = account ? `@${account.username}` : phone?.username || 'this phone';
  const setBlocked = (blocked: boolean) =>
    run(
      () =>
        account
          ? blockAccount(account.id, blocked, reason.trim())
          : blockPhone(target.id, blocked, reason.trim()),
      blocked ? `${who} is blocked` : `${who} can use Sinc again`
    );
  const blocked = Boolean((account ?? phone)?.blocked);
  const blockButton = blocked ? (
    <PrimaryButton
      label="Unblock"
      loading={busy}
      onPress={() => void setBlocked(false)}
      style={{ flex: 1 }}
    />
  ) : (
    <PrimaryButton
      label="Block"
      variant="danger"
      onPress={() => setBlocking(true)}
      style={{ flex: 1 }}
    />
  );

  return (
    <>
      <BottomSheet
        // The confirmation is a window of its own and cannot open over this one.
        visible={!removal}
        onClose={onClose}
        title={blocking ? `Block ${who}?` : undefined}
        scroll
      >
        <View style={{ paddingHorizontal: spacing.lg, gap: spacing.md }}>
          {blocking ? (
            <>
              <Text color="textSecondary">
                Sinc stops working for them the next time it is online. You can undo this at any
                time.
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
                {REASONS.map((text) => (
                  <FilterChip
                    key={text}
                    label={text}
                    active={reason === text}
                    onPress={() => setReason(text)}
                  />
                ))}
              </View>
              <Field
                value={reason}
                onChangeText={setReason}
                maxLength={200}
                placeholder="Reason (they will see it)"
                accessibilityLabel="Reason"
              />
              <Buttons>
                <PrimaryButton
                  label="Cancel"
                  variant="secondary"
                  onPress={() => setBlocking(false)}
                  style={{ flex: 1 }}
                />
                <PrimaryButton
                  label="Block"
                  variant="danger"
                  loading={busy}
                  onPress={() => void setBlocked(true)}
                  style={{ flex: 1 }}
                />
              </Buttons>
            </>
          ) : account ? (
            <>
              <Head
                face={<Face name={account.username} size={62} />}
                title={who}
                detail={`Seen ${ago(account.last_seen)}`}
                item={account}
              />
              <Facts rows={accountFacts(account)} />
              {account.admin ? (
                <Text variant="small">An admin account cannot be blocked or deleted here.</Text>
              ) : (
                <Buttons>
                  {blockButton}
                  <PrimaryButton
                    label="Delete"
                    variant="secondary"
                    onPress={() =>
                      setRemoval({
                        title: `Delete ${who}?`,
                        message:
                          'This removes the account and everything it saved online. It cannot be undone.',
                        action: 'Delete forever',
                        done: `${who} was deleted`,
                        run: () => removeAccount(account.id),
                      })
                    }
                    style={{ flex: 1 }}
                  />
                </Buttons>
              )}
            </>
          ) : phone ? (
            <>
              <Head
                face={<Face name={phone.username ?? undefined} size={62} />}
                title={phone.username || 'No name'}
                detail={`Seen ${ago(phone.last_seen)}`}
                item={phone}
              />
              <PhoneFacts phone={phone} />
              <Buttons>{blockButton}</Buttons>
              <PhoneEvents id={phone.install_id} />
            </>
          ) : link ? (
            <>
              <Head
                face={<Face icon="musical-notes" size={62} />}
                title={link.name}
                detail={many(link.track_count, 'song')}
              />
              <Facts rows={linkFacts(link)} />
              <Buttons>
                <PrimaryButton
                  label="Remove link"
                  variant="danger"
                  onPress={() =>
                    setRemoval({
                      title: 'Remove this link?',
                      message: `“${link.name}” can no longer be opened by anyone who has the link. The playlist stays on its owner’s phone.`,
                      action: 'Remove link',
                      done: 'The link was removed',
                      run: () => removeLink(link.id),
                    })
                  }
                  style={{ flex: 1 }}
                />
              </Buttons>
              <LinkContents id={link.id} />
            </>
          ) : null}
        </View>
      </BottomSheet>

      <ConfirmDialog
        visible={removal !== null}
        title={removal?.title ?? ''}
        message={removal?.message}
        confirmLabel={busy ? 'One moment…' : removal?.action}
        destructive
        onCancel={() => {
          if (!busy) setRemoval(null);
        }}
        onConfirm={() => {
          if (removal) void run(removal.run, removal.done);
        }}
      />
    </>
  );
}

function Head({
  face,
  title,
  detail,
  item,
}: {
  face: ReactNode;
  title: string;
  detail: string;
  item?: { blocked: number; admin?: number };
}) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingTop: 4 }}>
      {face}
      <View style={{ flex: 1, gap: 2 }}>
        <Text
          accessibilityRole="header"
          numberOfLines={2}
          style={{ fontSize: 23, lineHeight: 28, fontWeight: '900', letterSpacing: -0.7 }}
        >
          {title}
        </Text>
        <Text color="textSecondary">{detail}</Text>
      </View>
      <StatePill {...item} />
    </View>
  );
}

const Buttons = ({ children }: { children: ReactNode }) => (
  <View style={{ flexDirection: 'row', gap: spacing.xs }}>{children}</View>
);

type Fact = [label: string, value: string];

function Facts({ rows }: { rows: Fact[] }) {
  return (
    <View style={{ borderRadius: 22, backgroundColor: colors.glass, padding: spacing.md, gap: 11 }}>
      {rows.map(([label, value]) => (
        <View key={label} style={{ flexDirection: 'row', gap: spacing.md }}>
          <Text color="textSecondary" style={{ width: 116 }}>
            {label}
          </Text>
          <Text selectable variant="bodyStrong" align="right" style={{ flex: 1 }}>
            {value}
          </Text>
        </View>
      ))}
    </View>
  );
}

const blockedFor = (item: { blocked: number; block_reason: string | null }): Fact[] =>
  item.blocked && item.block_reason ? [['Blocked for', item.block_reason]] : [];

const accountFacts = (account: AdminAccount): Fact[] => [
  ...blockedFor(account),
  ['Joined', dateOf(account.created_at)],
  ['Last seen', momentOf(account.last_seen)],
  ['Playlists saved', account.playlists.toLocaleString()],
  ['Playlists shared', account.links.toLocaleString()],
  ['Signed in on', many(account.phones, 'phone')],
  ['Saved online', formatBytes(account.bytes)],
  ['Recovery email', account.has_email ? 'Added' : 'None'],
];

const linkFacts = (link: AdminLink): Fact[] => [
  ['Shared by', link.username ? `@${link.username}` : 'No account'],
  ['Changed', momentOf(link.updated_at)],
];

function PhoneFacts({ phone }: { phone: AdminPhone }) {
  return (
    <Facts
      rows={[
        ...blockedFor(phone),
        ['Phone', phone.model ?? 'Unknown'],
        ['Android', phone.os_version ?? 'Unknown'],
        ['Sinc version', phone.app_version ?? 'Unknown'],
        ['First seen', dateOf(phone.first_seen)],
        ['Last seen', momentOf(phone.last_seen)],
        ['Install id', phone.install_id],
      ]}
    />
  );
}

/** What is only fetched once somebody looks. The sheet has a new key for every item. */
function useDetails<T>(load: (id: string) => Promise<T>, id: string) {
  const [details, setDetails] = useState<{ value?: T; error?: string }>({});
  useEffect(() => {
    let left = false;
    load(id).then(
      (value) => {
        if (!left) setDetails({ value });
      },
      (error: unknown) => {
        if (!left) setDetails({ error: messageOf(error) });
      }
    );
    return () => {
      left = true;
    };
  }, [load, id]);
  return details;
}

function Lines({ title, rows }: { title: string; rows: Array<[string, string]> }) {
  return (
    <View style={{ gap: 10 }}>
      <Text variant="headline">{title}</Text>
      {rows.map(([left, right], index) => (
        <View key={index} style={{ flexDirection: 'row', gap: spacing.md }}>
          <Text numberOfLines={1} style={{ flex: 1 }}>
            {left}
          </Text>
          <Text color="textSecondary" numberOfLines={1} style={{ maxWidth: '48%' }}>
            {right}
          </Text>
        </View>
      ))}
    </View>
  );
}

const Waiting = ({ error }: { error?: string }) =>
  error ? <Text color="textSecondary">{error}</Text> : <ActivityIndicator color={colors.accent} />;

function PhoneEvents({ id }: { id: string }) {
  const { value, error } = useDetails(loadPhone, id);
  if (!value) return <Waiting error={error} />;
  return (
    <>
      <Facts
        rows={[
          ['Days opened', value.opens.toLocaleString()],
          ['Accounts', value.accounts.map((name) => `@${name}`).join(', ') || 'None'],
        ]}
      />
      <Lines
        title="History"
        rows={value.events.map((event) => [
          kindLabel(event.kind, event.app_version),
          momentOf(event.at),
        ])}
      />
    </>
  );
}

function LinkContents({ id }: { id: string }) {
  const { value, error } = useDetails(loadLink, id);
  if (!value) return <Waiting error={error} />;
  return (
    <>
      {value.description ? <Text color="textSecondary">{value.description}</Text> : null}
      <Lines title="Songs" rows={value.songs.map((song) => [song.title, song.artist])} />
    </>
  );
}
