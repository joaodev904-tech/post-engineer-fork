export function collectPersonaStoragePaths(persona: { photo_path: string | null }, galleryPaths: readonly string[]): string[] {
  const main = typeof persona.photo_path === 'string' && persona.photo_path.length > 0 ? [persona.photo_path] : [];
  return [...main, ...galleryPaths];
}
