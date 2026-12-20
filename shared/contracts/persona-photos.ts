import { z } from 'zod';

import { defineEndpoint } from './endpoint.js';

export const PERSONA_PHOTO_LIMIT = 20;

export const PersonaPhotoSchema = z.object({
  id: z.string(),
  url: z.string(),
  createdAt: z.string(),
});

export type PersonaPhoto = z.infer<typeof PersonaPhotoSchema>;

export const PersonaPhotosSchema = z.object({
  mainUrl: z.string().nullable(),
  photos: z.array(PersonaPhotoSchema),
  limit: z.number().int(),
});

export type PersonaPhotos = z.infer<typeof PersonaPhotosSchema>;

export const ListPersonaPhotosQuerySchema = z.strictObject({
  personaId: z.string().uuid(),
});

export const AddPersonaPhotoBodySchema = z.strictObject({
  personaId: z.string().uuid(),
  photoUploadId: z.string().uuid(),
});

export const ListPersonaPhotosResponseSchema = PersonaPhotosSchema.extend({ success: z.literal(true) });

const AddPersonaPhotoResponseSchema = z.object({ success: z.literal(true), photo: PersonaPhotoSchema });

const PersonaPhotoIdResponseSchema = z.object({ success: z.literal(true), id: z.string() });

export const listPersonaPhotos = defineEndpoint({
  method: 'GET',
  path: '/api/persona/photos',
  query: ListPersonaPhotosQuerySchema,
  response: ListPersonaPhotosResponseSchema,
});

export const addPersonaPhoto = defineEndpoint({
  method: 'POST',
  path: '/api/persona/photos',
  body: AddPersonaPhotoBodySchema,
  response: AddPersonaPhotoResponseSchema,
});

export const setPersonaMainPhoto = defineEndpoint({
  method: 'POST',
  path: '/api/persona/photos/:id/main',
  response: PersonaPhotoIdResponseSchema,
});

export const deletePersonaPhoto = defineEndpoint({
  method: 'DELETE',
  path: '/api/persona/photos/:id',
  response: PersonaPhotoIdResponseSchema,
});
