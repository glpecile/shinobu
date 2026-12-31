import { usePreventRemove, useRouter } from 'expo-router';
import { useId, useState, type ReactNode } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { Text, View } from 'react-native';

import { Button } from '@/components/button';
import { FieldError } from '@/components/field-error';
import { FieldLabel } from '@/components/field-label';
import { CenteredNotice } from '@/components/centered-notice';
import { GroupedList } from '@/components/grouped-list';
import Head from '@/components/head';
import { KeyboardAwareScrollView } from '@/components/keyboard-aware-scroll-view';
import { List } from '@/components/List';
import { NativeSwitch } from '@/components/native-switch';
import { NativeSegmentedControl } from '@/components/native-segmented-control';
import { SectionEnter } from '@/components/section-enter';
import { Sheet } from '@/components/sheet';
import { Poster } from '@/components/poster';
import { TextField } from '@/components/text-field';
import { TagPicker } from '@/features/log-media/tag-picker';
import { WriteSheet } from '@/features/write-sheet/write-sheet';
import { haptics } from '@/lib/haptics';
import { installLetterboxdScript, letterboxdScriptHint } from '@/lib/install-letterboxd-script';
import { usePushRoute } from '@/lib/navigation';
import { openExternalUrl } from '@/lib/open-external-url';
import { hardcoverListsUrl } from '@/lib/providers/hardcover/lists';
import type { LetterboxdListSharing } from '@/lib/providers/letterboxd/deps';
import { letterboxdListUrl } from '@/lib/providers/letterboxd/lists';
import {
  useLetterboxdUserscript,
  useLetterboxdUserscriptUntrusted,
} from '@/lib/providers/letterboxd/userscript-bridge';
import { PROVIDERS } from '@/lib/providers/registry';
import { Provider } from '@/lib/providers/types';
import { routes } from '@/lib/routes';
import { schemaResolver } from '@/lib/schema-resolver';
import { toast } from '@/lib/toast';
import { useCreateList } from '@/state/queries/list-membership';
import { useHasLetterboxdWriteSession } from '@/state/session/letterboxd';
import type { NormalizedMediaItem } from '@/types/media';
import { ListsHeader } from './list-header';
import { ListSearch } from './list-membership-form';
import {
  fitsProvider,
  newListSchema,
  toNewList,
  type ListProvider,
  type NewListForm as NewListFormValues,
} from './new-list-schema';

export type { ListProvider };

// py-1.5 around the 54pt `sm` poster.
const PICKED_ROW_HEIGHT = 66;

function editorUrl(provider: ListProvider, username: string) {
  switch (provider) {
    case Provider.Letterboxd:
      return 'https://letterboxd.com/list/new/';
    case Provider.Serializd:
      return 'https://www.serializd.com/list/create';
    case Provider.Hardcover:
      return username === '' ? 'https://hardcover.app' : hardcoverListsUrl(username);
  }
}

const COPY: Record<ListProvider, { noun: string; heading: string; namePlaceholder: string }> = {
  letterboxd: { noun: 'film', heading: 'Films', namePlaceholder: 'e.g. Best of the decade' },
  serializd: { noun: 'show', heading: 'Shows', namePlaceholder: 'e.g. Comfort rewatches' },
  hardcover: { noun: 'book', heading: 'Books', namePlaceholder: 'e.g. Books that stayed with me' },
};

const SHARING_OPTIONS: readonly { value: LetterboxdListSharing; label: string }[] = [
  { value: 'Public', label: 'Public' },
  { value: 'Anyone', label: 'Link' },
  { value: 'Friends', label: 'Friends' },
  { value: 'You', label: 'Private' },
];

const SHARING_NOTE: Record<LetterboxdListSharing, string> = {
  Public: 'Anyone, and it appears on your profile.',
  Anyone: 'Anyone with the share link.',
  Friends: 'Friends (people you follow) with the share link.',
  You: 'Only you.',
};

const HARDCOVER_SHARING_OPTIONS: readonly { value: LetterboxdListSharing; label: string }[] = [
  { value: 'Public', label: 'Public' },
  { value: 'Friends', label: 'Followers' },
  { value: 'You', label: 'Private' },
];

const HARDCOVER_SHARING_NOTE: Record<LetterboxdListSharing, string> = {
  Public: 'Anyone, and it appears on your profile.',
  Anyone: 'Hardcover has no link-only lists. Pick another.',
  Friends: 'Only people who follow you.',
  You: 'Only you.',
};

function Field({
  label,
  onLabelPress,
  note,
  error,
  errorId,
  children,
}: {
  label: string;
  onLabelPress?: () => void;
  note?: string;
  error?: string;
  errorId?: string;
  children: ReactNode;
}) {
  return (
    <View className="gap-2">
      <FieldLabel onPress={onLabelPress}>{label}</FieldLabel>
      {children}
      {error != null ? (
        <SectionEnter>
          <FieldError id={errorId}>{error}</FieldError>
        </SectionEnter>
      ) : (
        note != null && <Text className="text-muted font-sans text-xs">{note}</Text>
      )}
    </View>
  );
}

function SwitchRow({
  label,
  note,
  value,
  onChange,
  disabled,
}: {
  label: string;
  note: string;
  value: boolean;
  onChange: (value: boolean) => void;
  disabled: boolean;
}) {
  function toggle(next: boolean) {
    haptics.selection();
    onChange(next);
  }
  return (
    <View className="flex-row items-center gap-4">
      <View className="flex-1 min-w-0">
        <FieldLabel
          onPress={() => {
            if (!disabled) toggle(!value);
          }}
        >
          {label}
        </FieldLabel>
        <Text className="text-muted font-sans text-xs mt-0.5">{note}</Text>
      </View>
      <NativeSwitch
        accessibilityLabel={label}
        disabled={disabled}
        onValueChange={toggle}
        value={value}
      />
    </View>
  );
}

function NewListForm({
  providers,
  initialProvider,
  initialItems,
}: {
  providers: readonly { provider: ListProvider; username: string }[];
  initialProvider: ListProvider;
  initialItems: NormalizedMediaItem[];
}) {
  const router = useRouter();
  const errorId = useId();
  const {
    control,
    handleSubmit,
    getValues,
    setValue,
    setFocus,
    formState: { errors, dirtyFields, isSubmitted },
  } = useForm<NewListFormValues>({
    defaultValues: {
      provider: initialProvider,
      name: '',
      description: '',
      tags: 'shinobu, ',
      sharing: 'Public',
      isPrivate: false,
      ranked: false,
      allowsComments: false,
      items: initialItems,
    },
    resolver: schemaResolver(newListSchema),
  });
  const [provider, sharing, isPrivate, ranked, name, picked] = useWatch({
    control,
    name: ['provider', 'sharing', 'isPrivate', 'ranked', 'name', 'items'],
  });
  const [unlisted, setUnlisted] = useState<{ name: string; url: string } | null>(null);
  const [overlay, setOverlay] = useState<{
    searches: number;
    shown: null | { kind: 'search' } | { kind: 'leave'; repeat: () => void } | { kind: 'discarded' };
  }>({ searches: 0, shown: null });
  const username = providers.find((entry) => entry.provider === provider)!.username;
  const mutation = useCreateList(username);
  const hasLetterboxdSession = useHasLetterboxdWriteSession();
  const hasLetterboxdScript = useLetterboxdUserscript('list-create');
  const label = PROVIDERS[provider].label;
  const { noun, heading, namePlaceholder } = COPY[provider];
  const recoveryUrl = editorUrl(provider, username);
  const items = picked.filter((item) => fitsProvider(provider, item));
  const scriptUntrusted = useLetterboxdUserscriptUntrusted();
  const needsScript =
    process.env.EXPO_OS === 'web' && provider === Provider.Letterboxd && !hasLetterboxdScript;
  const writable =
    provider !== Provider.Letterboxd ||
    (process.env.EXPO_OS === 'web' ? hasLetterboxdScript : hasLetterboxdSession);
  const busy = mutation.isPending;
  // Picking where to save loses nothing. Off once the create starts, so its
  // success can replace this screen.
  const edited = Object.keys(dirtyFields).some((field) => field !== 'provider');
  usePreventRemove(
    edited && (mutation.isIdle || mutation.isError) && overlay.shown?.kind !== 'discarded',
    ({ repeat }) => setOverlay((current) => ({ ...current, shown: { kind: 'leave', repeat } })),
  );

  // A sheet that animates out after the overlay moved on must not clear the next one.
  function closeOverlay(kind: 'search' | 'leave') {
    setOverlay((current) =>
      current.shown?.kind === kind ? { ...current, shown: null } : current,
    );
  }

  function discard() {
    if (overlay.shown?.kind !== 'leave') return;
    haptics.destructive();
    setOverlay({ ...overlay, shown: { kind: 'discarded' } });
    overlay.shown.repeat();
  }

  function setItems(next: (current: NormalizedMediaItem[]) => NormalizedMediaItem[]) {
    setValue('items', next(getValues('items')), {
      shouldDirty: true,
      shouldValidate: isSubmitted,
    });
  }

  function sharingField() {
    switch (provider) {
      case Provider.Letterboxd:
        return (
          <Field label="Who can see it" note={SHARING_NOTE[sharing]}>
            <Controller
              control={control}
              name="sharing"
              render={({ field }) => (
                <NativeSegmentedControl
                  accessibilityLabel="Who can see it"
                  className="max-w-md"
                  onChange={field.onChange}
                  options={SHARING_OPTIONS}
                  size="sm"
                  value={field.value}
                />
              )}
            />
          </Field>
        );
      case Provider.Serializd:
        return (
          <Field
            label="Who can see it"
            note={isPrivate ? 'Only you can see it.' : 'Anyone can find it on your profile.'}
          >
            <Controller
              control={control}
              name="isPrivate"
              render={({ field }) => (
                <NativeSegmentedControl
                  accessibilityLabel="Who can see it"
                  className="max-w-72"
                  onChange={(value) => field.onChange(value === 'private')}
                  options={[
                    { value: 'public', label: 'Public' },
                    { value: 'private', label: 'Private' },
                  ]}
                  size="sm"
                  value={field.value ? 'private' : 'public'}
                />
              )}
            />
          </Field>
        );
      case Provider.Hardcover:
        return (
          <Field
            error={errors.sharing?.message}
            label="Who can see it"
            note={HARDCOVER_SHARING_NOTE[sharing]}
          >
            <Controller
              control={control}
              name="sharing"
              render={({ field }) => (
                <NativeSegmentedControl
                  accessibilityLabel="Who can see it"
                  className="max-w-md"
                  onChange={field.onChange}
                  options={HARDCOVER_SHARING_OPTIONS}
                  size="sm"
                  value={field.value}
                />
              )}
            />
          </Field>
        );
    }
  }

  function emptyNote() {
    switch (provider) {
      case Provider.Letterboxd:
        return sharing === 'Public'
          ? 'Add the first film to start the list.'
          : 'Optional. Add films now or from the list later.';
      case Provider.Serializd:
        return 'Add the first show to start the list.';
      case Provider.Hardcover:
        return 'Optional. Add books now or from the list later.';
    }
  }

  if (unlisted != null) {
    return (
      <>
        <ListsHeader provider={Provider.Letterboxd} title="New list" />
        <CenteredNotice>
          <CenteredNotice.Icon name="checkmark-circle-outline" />
          <CenteredNotice.Title>List created</CenteredNotice.Title>
          <CenteredNotice.Body>{`“${unlisted.name}” isn’t public, so it opens on Letterboxd rather than here.`}</CenteredNotice.Body>
          <View className="mt-6 items-center gap-3">
            <Button
              icon={<Button.Icon name="open-outline" />}
              label="View on Letterboxd"
              onPress={() => void openExternalUrl(unlisted.url)}
            />
            <Button
              icon={<Button.Icon name="checkmark" />}
              label="Done"
              onPress={() =>
                router.canGoBack()
                  ? router.back()
                  : router.replace(routes.letterboxdLists('created'))
              }
              variant="quiet"
            />
          </View>
        </CenteredNotice>
      </>
    );
  }

  const create = handleSubmit(
    (form) => {
      const list = toNewList(form);
      haptics.confirm();
      mutation.mutate(list, {
        onSuccess: (result) => {
          const failed = result.provider === Provider.Hardcover ? result.failed : [];
          if (failed.length > 0)
            toast.error('List created, but some books were not added', failed.join(', '));
          else toast.success('List created', list.draft.name);
          switch (result.provider) {
            case Provider.Letterboxd:
              if (list.provider === Provider.Letterboxd && list.draft.sharing !== 'Public') {
                setUnlisted({
                  name: list.draft.name,
                  url:
                    letterboxdListUrl(result.owner, result.slug) ??
                    `https://letterboxd.com/${result.owner}/lists/`,
                });
                return;
              }
              router.replace(routes.letterboxdList(result.owner, result.slug));
              return;
            case Provider.Serializd:
              router.replace(routes.serializdList(result.id));
              return;
            case Provider.Hardcover:
              router.replace(routes.hardcoverList(result.id));
          }
        },
        onError: () => haptics.error(),
      });
    },
    () => haptics.error(),
  );

  return (
    <>
      <ListsHeader provider={provider} title="New list" />
      <KeyboardAwareScrollView
        className="flex-1"
        contentContainerClassName="w-full max-w-2xl self-center px-6 pb-12 gap-6"
        keyboardShouldPersistTaps="handled"
      >
        {providers.length > 1 && (
          <Controller
            control={control}
            name="provider"
            render={({ field }) => (
              <NativeSegmentedControl
                accessibilityLabel="Save to"
                className="w-full max-w-72 self-center"
                onChange={(next) => {
                  if (busy) return;
                  field.onChange(next);
                  router.setParams({ provider: next });
                }}
                options={providers.map((entry) => ({
                  value: entry.provider,
                  label: PROVIDERS[entry.provider].label,
                }))}
                size="sm"
                value={field.value}
              />
            )}
          />
        )}
        <Field
          error={errors.name?.message}
          errorId={`${errorId}-name`}
          label="Name"
          onLabelPress={() => setFocus('name')}
        >
          <Controller
            control={control}
            name="name"
            render={({ field }) => (
              <TextField
                accessibilityLabel="Name"
                autoCapitalize="sentences"
                autoCorrect
                editable={!busy}
                errorId={errors.name && `${errorId}-name`}
                onBlur={field.onBlur}
                onChangeText={field.onChange}
                onSubmitEditing={() => setFocus('description')}
                placeholder={namePlaceholder}
                ref={field.ref}
                returnKeyType="next"
                value={field.value}
              />
            )}
          />
        </Field>
        <Field
          error={errors.description?.message}
          errorId={`${errorId}-description`}
          label="Description"
          onLabelPress={() => setFocus('description')}
        >
          <Controller
            control={control}
            name="description"
            render={({ field }) => (
              <TextField
                accessibilityLabel="Description"
                autoCapitalize="sentences"
                autoCorrect
                editable={!busy}
                errorId={errors.description && `${errorId}-description`}
                multiline
                onBlur={field.onBlur}
                onChangeText={field.onChange}
                placeholder="What ties it together?"
                ref={field.ref}
                value={field.value}
              />
            )}
          />
        </Field>
        {provider === Provider.Letterboxd && (
          <Field
            error={errors.tags?.message}
            errorId={`${errorId}-tags`}
            label="Tags"
            onLabelPress={() => setFocus('tags')}
          >
            <Controller
              control={control}
              name="tags"
              render={({ field }) => (
                <>
                  <TextField
                    accessibilityLabel="Tags"
                    editable={!busy}
                    errorId={errors.tags && `${errorId}-tags`}
                    onBlur={field.onBlur}
                    onChangeText={field.onChange}
                    placeholder="tags, comma separated"
                    ref={field.ref}
                    value={field.value}
                  />
                  <TagPicker onChange={field.onChange} value={field.value} />
                </>
              )}
            />
          </Field>
        )}
        {sharingField()}
        <GroupedList>
          <GroupedList.Item>
            <Controller
              control={control}
              name="ranked"
              render={({ field }) => (
                <SwitchRow
                  disabled={busy}
                  label="Ranked"
                  note={`Number each ${noun} by its position.`}
                  onChange={field.onChange}
                  value={field.value}
                />
              )}
            />
          </GroupedList.Item>
          {provider === Provider.Serializd && (
            <GroupedList.Item>
              <Controller
                control={control}
                name="allowsComments"
                render={({ field }) => (
                  <SwitchRow
                    disabled={busy}
                    label="Comments"
                    note="Let others comment on the list."
                    onChange={field.onChange}
                    value={field.value}
                  />
                )}
              />
            </GroupedList.Item>
          )}
        </GroupedList>
        <View className="gap-3">
          <View className="flex-row items-center gap-3">
            <Text className="text-foreground font-display text-lg flex-1">
              {heading}
              {items.length > 0 && (
                <Text className="text-muted font-sans text-sm">{`  ${items.length}`}</Text>
              )}
            </Text>
            <Button
              disabled={busy}
              icon={<Button.Icon name="add" />}
              label={`Add ${noun}s`}
              onPress={() =>
                setOverlay(({ searches }) => ({
                  searches: searches + 1,
                  shown: { kind: 'search' },
                }))
              }
              size="sm"
              variant="quiet"
            />
          </View>
          {items.length === 0 ? (
            <Text className="text-muted font-sans text-sm">{emptyNote()}</Text>
          ) : (
            <View style={{ height: Math.min(items.length, 5) * PICKED_ROW_HEIGHT }}>
              <List
                data={items}
                estimatedItemSize={PICKED_ROW_HEIGHT}
                extraData={ranked}
                keyExtractor={(item) => item.id}
                nestedScrollEnabled
                keyboardShouldPersistTaps="handled"
                renderItem={({ item, index }) => (
                  <View className="flex-row items-center gap-3 py-1.5">
                    {ranked && (
                      <Text className="text-muted font-display text-base w-6 text-right">
                        {index + 1}
                      </Text>
                    )}
                    <Poster recyclingKey={item.id} size="sm" uri={item.coverImage} />
                    <View className="flex-1 min-w-0">
                      <Text
                        className="text-foreground font-sans-semibold text-sm"
                        numberOfLines={1}
                      >
                        {item.title}
                      </Text>
                      {item.year != null && (
                        <Text className="text-muted font-sans text-xs mt-0.5">{item.year}</Text>
                      )}
                    </View>
                    <Button
                      disabled={busy}
                      icon={<Button.Icon name="close" />}
                      iconOnly
                      label={`Remove ${item.title}`}
                      onPress={() => {
                        haptics.selection();
                        setItems((current) => current.filter((entry) => entry.id !== item.id));
                      }}
                      size="sm"
                      variant="ghost"
                    />
                  </View>
                )}
              />
            </View>
          )}
          {errors.items?.message != null && (
            <SectionEnter>
              <FieldError>{errors.items.message}</FieldError>
            </SectionEnter>
          )}
        </View>
        <View className="gap-3">
          {!writable && (
            <Text className="text-muted font-sans text-sm">
              {needsScript
                ? letterboxdScriptHint(scriptUntrusted, 'create lists here')
                : 'Reconnect Letterboxd with a signed-in session to create lists here.'}
            </Text>
          )}
          {mutation.isError && (
            <WriteSheet.Error>{mutation.error.message}</WriteSheet.Error>
          )}
          {needsScript && !scriptUntrusted && (
            <Button
              icon={<Button.Icon name="open-outline" />}
              label="Install Letterboxd script"
              onPress={installLetterboxdScript}
            />
          )}
          {writable && (
            <Button
              icon={<Button.Icon name="add" />}
              label={mutation.isError ? 'Try again' : 'Create list'}
              loading={busy}
              loadingLabel="Creating…"
              onPress={() => void create()}
            />
          )}
          {(!writable || mutation.isError) && (
            <Button
              icon={<Button.Icon name="open-outline" />}
              label={`Create on ${label}`}
              onPress={() => void openExternalUrl(recoveryUrl)}
              variant="quiet"
            />
          )}
        </View>
      </KeyboardAwareScrollView>
      <Sheet lazy onClose={() => closeOverlay('search')} open={overlay.shown?.kind === 'search'}>
        <ListSearch
          items={items}
          key={`${provider}-${overlay.searches}`}
          onClose={() => closeOverlay('search')}
          onSelect={(item) =>
            setItems((current) =>
              current.some((entry) => entry.id === item.id) ? current : [...current, item],
            )
          }
          target={{ provider, title: name.trim() || 'New list', url: recoveryUrl }}
        />
      </Sheet>
      <Sheet onClose={() => closeOverlay('leave')} open={overlay.shown?.kind === 'leave'}>
        <WriteSheet.Step>
          <WriteSheet.Header>
            <WriteSheet.Title>Discard list?</WriteSheet.Title>
          </WriteSheet.Header>
          <WriteSheet.Description>
            {`This list isn’t on ${label} yet. If you leave, you lose it.`}
          </WriteSheet.Description>
          <WriteSheet.Actions>
            <Button
              icon={<Button.Icon name="trash-outline" />}
              label="Discard list"
              onPress={discard}
            />
            <Button
              icon={<Button.Icon name="close" />}
              label="Keep editing"
              onPress={() => closeOverlay('leave')}
              variant="quiet"
            />
          </WriteSheet.Actions>
        </WriteSheet.Step>
      </Sheet>
    </>
  );
}

export function NewListScreen({
  providers,
  initialProvider,
  initialItems = [],
}: {
  providers: readonly { provider: ListProvider; username: string }[];
  initialProvider: ListProvider | null;
  initialItems?: NormalizedMediaItem[];
}) {
  const pushRoute = usePushRoute();
  const first = providers[0];
  return (
    <View className="flex-1 bg-background">
      <Head>
        <title>New list — Shinobu</title>
      </Head>
      {first == null ? (
        <>
          <ListsHeader provider={initialProvider ?? Provider.Letterboxd} title="New list" />
          <CenteredNotice>
            <CenteredNotice.Icon name="list-outline" />
            <CenteredNotice.Title>Connect a list provider</CenteredNotice.Title>
            <CenteredNotice.Body>
              Connect Letterboxd for film lists, Serializd for show lists, or Hardcover for book
              lists.
            </CenteredNotice.Body>
            <CenteredNotice.Action
              icon={<Button.Icon name="link-outline" />}
              label="Open settings"
              onPress={() => pushRoute(routes.settings)}
            />
          </CenteredNotice>
        </>
      ) : (
        <NewListForm
          initialItems={initialItems}
          initialProvider={
            providers.some((entry) => entry.provider === initialProvider)
              ? initialProvider!
              : first.provider
          }
          providers={providers}
        />
      )}
    </View>
  );
}
