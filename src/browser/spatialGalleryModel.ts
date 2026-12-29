import type { SpatialTabCard } from './spatialWorkspace';
export const GALLERY_WING_SIZE = 8;
export interface GalleryWing { index: number; count: number; cards: SpatialTabCard[]; }
export function galleryWing(cards: readonly SpatialTabCard[], requested: number): GalleryWing {
  const count = Math.max(1, Math.ceil(cards.length / GALLERY_WING_SIZE));
  const index = Math.max(0, Math.min(count - 1, Number.isFinite(requested) ? Math.floor(requested) : 0));
  return {index, count, cards: cards.slice(index * GALLERY_WING_SIZE, (index + 1) * GALLERY_WING_SIZE)};
}
export function selectedGalleryWing(cards: readonly SpatialTabCard[]): number {
  return Math.floor(Math.max(0, cards.findIndex(card => card.selected)) / GALLERY_WING_SIZE);
}
export function galleryScreenPosition(index: number): {x:number;y:number;z:number} {
  const safe = Math.max(0, Math.min(GALLERY_WING_SIZE - 1, Math.floor(index)));
  return {x:(safe % 4 - 1.5) * 2.65, y:safe < 4 ? 3.65 : 1.95, z:-2.9};
}
