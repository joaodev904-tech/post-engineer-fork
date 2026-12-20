'use client';

import React, { useRef, useState } from 'react';
import Image from 'next/image';
import { useI18n } from '@/lib/i18n/provider';
import { PERSONA_PHOTO_LIMIT, type PersonaPhoto } from '@/lib/contracts/persona-photos';
import { MAX_PERSONA_PHOTO_BYTES, PERSONA_PHOTO_CONTENT_TYPES } from '@/lib/contracts/upload-types';
import {
  PersonaPhotoLimitError,
  isPendingPhoto,
  useAddPersonaPhotoMutation,
  useDeletePersonaPhotoMutation,
  usePersonaPhotosQuery,
  useSetMainPersonaPhotoMutation,
} from '@/lib/persona-photos-api';
import { Card } from '@/components/ui/card';
import { SectionHeader } from '@/components/ui/section-header';
import { InlineFieldError } from '@/components/ui/form-field';
import ConfirmDialog from '@/components/ui/confirm-dialog';

const LINK_CLASS = 'inline-flex min-h-11 items-center text-sm font-semibold text-accent underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:opacity-60';
const TILE_BUTTON_CLASS = 'min-h-11 rounded-lg border border-line px-3 text-sm font-medium hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60';
const ACCEPT = PERSONA_PHOTO_CONTENT_TYPES.join(',');
const MAX_PHOTO_MB = MAX_PERSONA_PHOTO_BYTES / (1024 * 1024);

type FailedAction = 'rejected' | 'full' | 'addError' | 'setMainError' | 'removeError';

function isAcceptedType(type: string): boolean {
  return (PERSONA_PHOTO_CONTENT_TYPES as readonly string[]).includes(type);
}

function PhotoImage({ url, alt }: { url: string; alt: string }) {
  return <Image src={url} alt={alt} width={240} height={240} unoptimized className="aspect-square w-full rounded-lg object-cover" />;
}

function GalleryTile({
  photo,
  settingMain,
  removing,
  onSetMain,
  onRemove,
}: {
  photo: PersonaPhoto;
  settingMain: boolean;
  removing: boolean;
  onSetMain: (photo: PersonaPhoto) => void;
  onRemove: (photo: PersonaPhoto) => void;
}) {
  const { t } = useI18n();
  const pending = isPendingPhoto(photo);
  return (
    <li className="space-y-2" data-testid="persona-photo-tile" aria-busy={pending}>
      <div className={pending ? 'opacity-60' : undefined}>
        <PhotoImage url={photo.url} alt={t('personaPhotos.photoAlt')} />
      </div>
      {pending ? (
        <p className="text-sm text-muted-text">{t('personaPhotos.adding')}</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={TILE_BUTTON_CLASS} disabled={settingMain} onClick={() => onSetMain(photo)}>
            {t('personaPhotos.setMain')}
          </button>
          <button type="button" className={`${TILE_BUTTON_CLASS} text-destructive`} disabled={removing} onClick={() => onRemove(photo)}>
            {t('personaPhotos.remove')}
          </button>
        </div>
      )}
    </li>
  );
}

export function PersonaPhotosSection({ personaId }: { personaId: string }) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const photos = usePersonaPhotosQuery(personaId);
  const add = useAddPersonaPhotoMutation(personaId);
  const setMain = useSetMainPersonaPhotoMutation(personaId);
  const remove = useDeletePersonaPhotoMutation(personaId);
  const [removing, setRemoving] = useState<PersonaPhoto | null>(null);
  const [failed, setFailed] = useState<FailedAction | null>(null);
  const data = photos.data;
  const full = data !== undefined && data.photos.length >= data.limit;

  const pick = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    event.target.value = '';
    if (file === null) return;
    if (!isAcceptedType(file.type) || file.size > MAX_PERSONA_PHOTO_BYTES) {
      setFailed('rejected');
      return;
    }
    setFailed(null);
    add.mutate(file, { onError: (error) => setFailed(error instanceof PersonaPhotoLimitError ? 'full' : 'addError') });
  };

  const chooseMain = (photo: PersonaPhoto) => {
    setFailed(null);
    setMain.mutate(photo.id, { onError: () => setFailed('setMainError') });
  };

  const confirmRemove = () => {
    if (removing === null) return;
    const id = removing.id;
    setRemoving(null);
    setFailed(null);
    remove.mutate(id, { onError: () => setFailed('removeError') });
  };

  const failedMessage = failed === null
    ? null
    : t(`personaPhotos.${failed}`, failed === 'rejected' ? { sizeMb: MAX_PHOTO_MB } : { limit: PERSONA_PHOTO_LIMIT });

  return (
    <div className="mx-auto max-w-4xl space-y-5" data-testid="persona-photos">
      <p className="text-sm text-muted-text">{t('personaPhotos.note')}</p>
      <Card as="section" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SectionHeader size="card" title={t('personaPhotos.title')} />
          <input ref={inputRef} type="file" accept={ACCEPT} onChange={pick} className="hidden" data-testid="persona-photos-input" />
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={data === undefined || full || add.isPending}
            className={LINK_CLASS}
            data-testid="persona-photos-add"
          >
            {add.isPending ? t('personaPhotos.adding') : t('personaPhotos.add')}
          </button>
        </div>
        {photos.isPending ? <p className="text-sm text-muted-text">{t('personaPhotos.loading')}</p> : null}
        {photos.isError ? (
          <div className="flex flex-wrap items-center gap-3">
            <InlineFieldError message={t('personaPhotos.loadError')} />
            <button type="button" onClick={() => void photos.refetch()} disabled={photos.isFetching} className={LINK_CLASS}>
              {t('personaPhotos.retry')}
            </button>
          </div>
        ) : null}
        {data === undefined ? null : (
          <>
            <p className="text-sm text-muted-text" data-testid="persona-photos-count">
              {t('personaPhotos.count', { count: data.photos.length, limit: data.limit })}
            </p>
            {data.mainUrl === null ? (
              <p className="text-sm text-muted-text" data-testid="persona-photos-no-main">{t('personaPhotos.noMain')}</p>
            ) : (
              <figure className="w-40 space-y-2" data-testid="persona-photos-main">
                <PhotoImage url={data.mainUrl} alt={t('personaPhotos.mainAlt')} />
                <figcaption className="text-sm font-semibold text-ink">{t('personaPhotos.main')}</figcaption>
              </figure>
            )}
            {data.photos.length === 0 ? (
              <p className="text-sm text-muted-text" data-testid="persona-photos-empty">{t('personaPhotos.empty')}</p>
            ) : (
              <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
                {data.photos.map((photo) => (
                  <GalleryTile
                    key={photo.id}
                    photo={photo}
                    settingMain={setMain.isPending}
                    removing={remove.isPending}
                    onSetMain={chooseMain}
                    onRemove={setRemoving}
                  />
                ))}
              </ul>
            )}
          </>
        )}
        {failedMessage === null ? null : <InlineFieldError message={failedMessage} />}
      </Card>
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        onConfirm={confirmRemove}
        title={t('personaPhotos.removeConfirmTitle')}
        body={t('personaPhotos.removeConfirm')}
        tone="destructive"
        cancelLabel={t('personaPhotos.cancel')}
        confirmLabel={t('personaPhotos.removeYes')}
        pending={remove.isPending}
      />
    </div>
  );
}
