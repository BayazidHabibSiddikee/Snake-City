import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MINIMAP_MAP_ZOOM,
  PERSISTENT_MARKER_ARRIVAL_RADIUS,
  PERSISTENT_MARKER_MAX_LABEL_LENGTH,
  PERSISTENT_MARKER_STORAGE_KEY,
  buildMinimapPersistentMarker,
  clampMarkerToPlayableWorld,
  clearSavedPersistentMarker,
  computePersistentMarkerProximity,
  computeRelativeBearing,
  formatMarkerDistanceReadout,
  formatPersistentMarkerCaption,
  formatPinBadgeText,
  hasReachedPersistentMarker,
  isClickNearMinimapMarker,
  loadPersistentMarker,
  minimapPixelToWorld,
  resolveMarkerDestinationLabel,
  sanitizeMarkerLabel,
  savePersistentMarker,
  worldToMinimapPixel,
  type StorageLike,
} from '../src/minimapMarker.ts';
import { WORLD_LANDMARKS } from '../src/terrain.ts';
import { WORLD_PLAY_RADIUS } from '../src/types.ts';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

describe('Minimap Persistent Marker (src/minimapMarker.ts)', () => {
  it('round-trips minimap pixel clicks to world coordinates across arbitrary headings', () => {
    const headings = [0, Math.PI / 4, Math.PI / 2, Math.PI, -Math.PI * 0.72, 2.31];
    for (const heading of headings) {
      const clickX = 102;
      const clickY = 48;
      const world = minimapPixelToWorld({
        canvasWidth: 148,
        canvasHeight: 148,
        headX: 25,
        headZ: -40,
        heading,
        pixelX: clickX,
        pixelY: clickY,
        mapZoom: MINIMAP_MAP_ZOOM,
      });
      assert.ok(world, `Expected valid world point for heading=${heading}`);

      const projected = worldToMinimapPixel({
        canvasWidth: 148,
        canvasHeight: 148,
        headX: 25,
        headZ: -40,
        heading,
        worldX: world.x,
        worldZ: world.z,
        mapZoom: MINIMAP_MAP_ZOOM,
      });
      assert.equal(projected.isClamped, false);
      assert.ok(Math.abs(projected.pixelX - clickX) < 1e-6, 'pixelX should round-trip exactly');
      assert.ok(Math.abs(projected.pixelY - clickY) < 1e-6, 'pixelY should round-trip exactly');
    }
  });

  it('rejects clicks outside the circular radar disc and clamps world positions inside playable bounds', () => {
    const cornerClick = minimapPixelToWorld({
      canvasWidth: 148,
      canvasHeight: 148,
      headX: 0,
      headZ: 0,
      heading: 0,
      pixelX: 2,
      pixelY: 2,
    });
    assert.equal(cornerClick, null);

    const clamped = clampMarkerToPlayableWorld(WORLD_PLAY_RADIUS * 2, 0);
    assert.ok(Math.hypot(clamped.x, clamped.z) <= WORLD_PLAY_RADIUS - 2 + 1e-6);
  });

  it('detects right-clicks on an existing marker (both on-radar and rim-clamped) for manual removal', () => {
    const base = {
      canvasWidth: 148,
      canvasHeight: 148,
      headX: 10,
      headZ: -15,
      heading: 0.9,
      mapZoom: MINIMAP_MAP_ZOOM,
    };

    const nearMarker = { x: 42, z: -55 };
    const projectedNear = worldToMinimapPixel({ ...base, worldX: nearMarker.x, worldZ: nearMarker.z });
    assert.equal(
      isClickNearMinimapMarker({
        ...base,
        pixelX: projectedNear.pixelX + 5,
        pixelY: projectedNear.pixelY - 4,
        marker: nearMarker,
      }),
      true,
    );
    assert.equal(
      isClickNearMinimapMarker({
        ...base,
        pixelX: projectedNear.pixelX + 32,
        pixelY: projectedNear.pixelY + 25,
        marker: nearMarker,
      }),
      false,
    );

    const farMarker = { x: 240, z: 220 };
    const projectedFar = worldToMinimapPixel({ ...base, worldX: farMarker.x, worldZ: farMarker.z });
    assert.equal(projectedFar.isClamped, true);
    assert.equal(
      isClickNearMinimapMarker({
        ...base,
        pixelX: projectedFar.pixelX,
        pixelY: projectedFar.pixelY,
        marker: farMarker,
      }),
      true,
    );
  });

  it('auto-clears only once the player enters the destination arrival radius', () => {
    const marker = { x: 80, z: -60 };
    assert.equal(hasReachedPersistentMarker(marker, 80, -60 + PERSISTENT_MARKER_ARRIVAL_RADIUS + 4), false);
    assert.equal(hasReachedPersistentMarker(marker, 80, -60 + PERSISTENT_MARKER_ARRIVAL_RADIUS), true);
    assert.equal(hasReachedPersistentMarker(marker, 82, -58), true);
  });

  it('persists across reloads in storage, clears cleanly, and formats radar caption', () => {
    const storage = createMemoryStorage();
    assert.equal(loadPersistentMarker(storage), null);

    const saved = savePersistentMarker(
      { x: 64.25, z: -92.5, createdAt: 1700000000000, initialDistance: 120 },
      storage,
    );
    assert.equal(saved, true);
    assert.ok(storage.getItem(PERSISTENT_MARKER_STORAGE_KEY));

    const loaded = loadPersistentMarker(storage);
    assert.ok(loaded);
    assert.equal(loaded.x, 64.25);
    assert.equal(loaded.z, -92.5);
    assert.equal(loaded.initialDistance, 120);

    const snap = buildMinimapPersistentMarker(loaded, 64.25, -12.5);
    assert.ok(snap);
    assert.equal(Math.round(snap.distance), 80);
    assert.equal(snap.distanceMeters, 80);
    assert.ok(snap.proximityFrac > 0 && snap.proximityFrac < 1);
    assert.ok(snap.destinationLabel.length > 0);
    assert.equal(formatPersistentMarkerCaption(snap), '📍 PIN · 80m ×');

    clearSavedPersistentMarker(storage);
    assert.equal(loadPersistentMarker(storage), null);
  });

  it('dynamically updates distance readout, pin badge text, and proximity progress as the snake approaches', () => {
    const landmark = WORLD_LANDMARKS[0];
    const pin = {
      x: landmark.x + 2,
      z: landmark.z - 2,
      createdAt: 1700000000000,
      initialDistance: 100,
    };

    const farSnap = buildMinimapPersistentMarker(pin, pin.x, pin.z + 90)!;
    const midSnap = buildMinimapPersistentMarker(pin, pin.x, pin.z + 45)!;
    const nearSnap = buildMinimapPersistentMarker(pin, pin.x, pin.z + PERSISTENT_MARKER_ARRIVAL_RADIUS + 2)!;

    assert.equal(farSnap.distanceMeters, 90);
    assert.equal(midSnap.distanceMeters, 45);
    assert.ok(midSnap.proximityFrac > farSnap.proximityFrac);
    assert.ok(nearSnap.proximityFrac > midSnap.proximityFrac);
    assert.equal(computePersistentMarkerProximity(PERSISTENT_MARKER_ARRIVAL_RADIUS, 100), 1);

    assert.equal(formatMarkerDistanceReadout(48), '48m');
    assert.equal(formatMarkerDistanceReadout(PERSISTENT_MARKER_ARRIVAL_RADIUS + 2), 'ARRIVING');
    assert.equal(formatPinBadgeText(48), '48m');
    assert.equal(formatPinBadgeText(PERSISTENT_MARKER_ARRIVAL_RADIUS + 2), 'NEAR');

    assert.equal(resolveMarkerDestinationLabel(landmark.x + 4, landmark.z - 3), landmark.name);
    assert.equal(resolveMarkerDestinationLabel(0, 0), 'Central Valley');
    assert.equal(resolveMarkerDestinationLabel(-220, -220), 'North-West Peaks');
  });

  it('sanitizes short marker labels, persists them, and computes compass target bearings', () => {
    assert.equal(sanitizeMarkerLabel('   '), undefined);
    assert.equal(sanitizeMarkerLabel('  Jade   Cache\n '), 'Jade Cache');
    const longLabel = 'Ancient Golden Sovereign Citadel';
    const sanitizedLong = sanitizeMarkerLabel(longLabel);
    assert.ok(sanitizedLong && sanitizedLong.length <= PERSISTENT_MARKER_MAX_LABEL_LENGTH);

    const storage = createMemoryStorage();
    savePersistentMarker(
      {
        x: 0,
        z: 50,
        createdAt: 1700000000000,
        initialDistance: 50,
        label: '  Jade   Cache  ',
      },
      storage,
    );
    const loaded = loadPersistentMarker(storage);
    assert.ok(loaded);
    assert.equal(loaded.label, 'Jade Cache');

    // Player at origin facing +Z (heading = 0) with marker due ahead (+Z) -> bearing 0
    const aheadSnap = buildMinimapPersistentMarker(loaded, 0, 0, 0)!;
    assert.equal(aheadSnap.destinationLabel, 'Jade Cache');
    assert.ok(Math.abs(aheadSnap.bearing) < 1e-6);
    assert.equal(formatPersistentMarkerCaption(aheadSnap), '📍 Jade Cache · 50m ×');
    assert.equal(formatPinBadgeText(aheadSnap.distanceMeters, aheadSnap.arrivalRadius, aheadSnap.label), 'Jade Cache · 50m');

    // Player rotated +90deg (heading = PI/2) while marker is still at (0, 50) -> relative bearing +PI/2
    const turnedBearing = computeRelativeBearing(0, 0, Math.PI / 2, 0, 50);
    assert.ok(Math.abs(turnedBearing - Math.PI / 2) < 1e-6);

    // Player facing opposite direction (heading = PI) -> |bearing| == PI
    const behindBearing = computeRelativeBearing(0, 0, Math.PI, 0, 50);
    assert.ok(Math.abs(Math.abs(behindBearing) - Math.PI) < 1e-6);
  });
});
