import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import {
  ListPersonaPhotosResponseSchema,
  addPersonaPhoto,
  deletePersonaPhoto,
  setPersonaMainPhoto,
  type PersonaPhoto,
  type PersonaPhotos,
} from './contracts/persona-photos';
import { HttpStatusError } from './errors';
import { uploadPersonaPhoto } from './persona-photo-client';

const PERSONA_PHOTOS_QUERY_KEY = 'persona-photos';
const PENDING_PREFIX = 'pending:';
const LIMIT_CODE = 'PERSONA_PHOTO_LIMIT_REACHED';

export class PersonaPhotoLimitError extends Error {
  constructor() {
    super('The persona photo gallery is full.');
    this.name = 'PersonaPhotoLimitError';
  }
}

export function isPendingPhoto(photo: PersonaPhoto): boolean {
  return photo.id.startsWith(PENDING_PREFIX);
}

async function readJson<T>(response: Response, schema: z.ZodType<T>, what: string): Promise<T> {
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 409 && z.object({ code: z.literal(LIMIT_CODE) }).safeParse(body).success) throw new PersonaPhotoLimitError();
    throw new HttpStatusError(`${what} failed with status ${response.status}`, response.status);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new Error(`${what} returned an unexpected payload.`);
  return parsed.data;
}

async function fetchPhotos(personaId: string): Promise<PersonaPhotos> {
  const response = await fetch(`/api/persona/photos?${new URLSearchParams({ personaId }).toString()}`);
  const { success: _success, ...photos } = await readJson(response, ListPersonaPhotosResponseSchema, 'Persona photos request');
  return photos;
}

async function postPhoto(personaId: string, file: File): Promise<PersonaPhoto> {
  const photoUploadId = await uploadPersonaPhoto(file);
  const response = await fetch('/api/persona/photos', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ personaId, photoUploadId }),
  });
  return (await readJson(response, addPersonaPhoto.response, 'Persona photo add')).photo;
}

async function postMain(photoId: string): Promise<void> {
  const response = await fetch(`/api/persona/photos/${encodeURIComponent(photoId)}/main`, { method: 'POST' });
  await readJson(response, setPersonaMainPhoto.response, 'Persona main photo');
}

async function deletePhoto(photoId: string): Promise<void> {
  const response = await fetch(`/api/persona/photos/${encodeURIComponent(photoId)}`, { method: 'DELETE' });
  await readJson(response, deletePersonaPhoto.response, 'Persona photo delete');
}

function photosKey(personaId: string): [string, string] {
  return [PERSONA_PHOTOS_QUERY_KEY, personaId];
}

export function usePersonaPhotosQuery(personaId: string) {
  return useQuery({
    queryKey: photosKey(personaId),
    queryFn: () => fetchPhotos(personaId),
    staleTime: 5 * 60_000,
  });
}

type Snapshot = { snapshot: PersonaPhotos | undefined };

export function useAddPersonaPhotoMutation(personaId: string) {
  const queryClient = useQueryClient();
  const key = photosKey(personaId);
  return useMutation<PersonaPhoto, Error, File, Snapshot & { pending: PersonaPhoto }>({
    mutationKey: [...key, 'add'],
    mutationFn: (file) => postPhoto(personaId, file),
    onMutate: async (file) => {
      await queryClient.cancelQueries({ queryKey: key });
      const snapshot = queryClient.getQueryData<PersonaPhotos>(key);
      const pending = { id: `${PENDING_PREFIX}${crypto.randomUUID()}`, url: URL.createObjectURL(file), createdAt: new Date().toISOString() };
      if (snapshot !== undefined) queryClient.setQueryData<PersonaPhotos>(key, { ...snapshot, photos: [...snapshot.photos, pending] });
      return { snapshot, pending };
    },
    onSuccess: (photo, _file, context) => {
      const current = queryClient.getQueryData<PersonaPhotos>(key);
      if (current !== undefined) {
        queryClient.setQueryData<PersonaPhotos>(key, {
          ...current,
          photos: current.photos.map((entry) => (entry.id === context.pending.id ? photo : entry)),
        });
      }
    },
    onError: (_error, _file, context) => {
      if (context?.snapshot !== undefined) queryClient.setQueryData(key, context.snapshot);
    },
    onSettled: async (_photo, _error, _file, context) => {
      if (context !== undefined) URL.revokeObjectURL(context.pending.url);
      await queryClient.invalidateQueries({ queryKey: key });
    },
  });
}

function swapMain(photos: PersonaPhotos, photoId: string): PersonaPhotos {
  const chosen = photos.photos.find((photo) => photo.id === photoId);
  if (chosen === undefined) return photos;
  const previousMain = photos.mainUrl;
  return {
    ...photos,
    mainUrl: chosen.url,
    photos: previousMain === null
      ? photos.photos.filter((photo) => photo.id !== photoId)
      : photos.photos.map((photo) => (photo.id === photoId ? { ...photo, url: previousMain } : photo)),
  };
}

export function useSetMainPersonaPhotoMutation(personaId: string) {
  const queryClient = useQueryClient();
  const key = photosKey(personaId);
  return useMutation<void, Error, string, Snapshot>({
    mutationKey: [...key, 'main'],
    mutationFn: postMain,
    onMutate: async (photoId) => {
      await queryClient.cancelQueries({ queryKey: key });
      const snapshot = queryClient.getQueryData<PersonaPhotos>(key);
      if (snapshot !== undefined) queryClient.setQueryData<PersonaPhotos>(key, swapMain(snapshot, photoId));
      return { snapshot };
    },
    onError: (_error, _photoId, context) => {
      if (context?.snapshot !== undefined) queryClient.setQueryData(key, context.snapshot);
    },
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: key }),
        queryClient.invalidateQueries({ queryKey: ['personas'] }),
      ]);
    },
  });
}

export function useDeletePersonaPhotoMutation(personaId: string) {
  const queryClient = useQueryClient();
  const key = photosKey(personaId);
  return useMutation<void, Error, string, Snapshot>({
    mutationKey: [...key, 'delete'],
    mutationFn: deletePhoto,
    onMutate: async (photoId) => {
      await queryClient.cancelQueries({ queryKey: key });
      const snapshot = queryClient.getQueryData<PersonaPhotos>(key);
      if (snapshot !== undefined) {
        queryClient.setQueryData<PersonaPhotos>(key, { ...snapshot, photos: snapshot.photos.filter((photo) => photo.id !== photoId) });
      }
      return { snapshot };
    },
    onError: (_error, _photoId, context) => {
      if (context?.snapshot !== undefined) queryClient.setQueryData(key, context.snapshot);
    },
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: key });
    },
  });
}
