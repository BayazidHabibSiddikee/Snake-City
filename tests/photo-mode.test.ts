import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  PHOTO_CAMERA_PRESETS,
  PHOTO_FILTER_PRESETS,
  PHOTO_MAX_ALTITUDE_Y,
  PHOTO_MAX_FOV,
  PHOTO_MAX_ROAM_RADIUS,
  PHOTO_MAX_ROLL_DEG,
  PHOTO_MIN_FOV,
  applyPhotoCameraPreset,
  applyPhotoLookDelta,
  clampPhotoFov,
  clampPhotoPitch,
  clampPhotoRoll,
  computeDofShaderParams,
  computeFilterShaderParams,
  computeYawPitchFromLookAt,
  createDefaultPhotoModeState,
  formatPhotoCaptureStamp,
  initializePhotoCameraFromPose,
  stepPhotoFreeCamera,
} from '../src/photoMode.ts';

describe('Cinematic Photo Mode', () => {
  it('seeds camera pose and Euler YXZ look angles seamlessly from active camera', () => {
    const base = createDefaultPhotoModeState();
    const subject = { x: 10, y: 20, z: 30, isHuman: true };
    const seeded = initializePhotoCameraFromPose(
      base,
      { x: 10, y: 24, z: 42 },
      { x: 10, y: 21.45, z: 30 },
      54,
      subject,
    );

    assert.equal(seeded.active, true);
    assert.equal(seeded.uiHidden, false);
    assert.equal(seeded.presetId, 'free');
    assert.equal(seeded.fov, 54);
    assert.equal(seeded.roll, 0);
    // Looking straight toward -Z yields yaw ~ 0 and negative pitch
    assert.ok(Math.abs(seeded.yaw) < 0.001);
    assert.ok(seeded.pitch < -0.15 && seeded.pitch > -0.35);
    // Distance from (10,24,42) to (10,21.45,30) ~ 12.27m
    assert.ok(seeded.focusDistance > 12.0 && seeded.focusDistance < 12.6);

    const lookLeft = computeYawPitchFromLookAt({ x: 0, y: 10, z: 0 }, { x: -10, y: 10, z: 0 });
    assert.ok(Math.abs(lookLeft.yaw - Math.PI / 2) < 0.001);
  });

  it('applies all 5 camera presets with safe ground clearance and updated subject focus', () => {
    const base = initializePhotoCameraFromPose(
      createDefaultPhotoModeState(),
      { x: 0, y: 30, z: 20 },
      { x: 0, y: 25, z: 0 },
      50,
      { x: 0, y: 24, z: 0, isHuman: false },
    );

    const mockGround = (x: number, z: number) => 18 + Math.sin(x * 0.05) * 4 + Math.cos(z * 0.05) * 3;
    const subject = { x: 40, y: 26, z: -25, heading: 0.85, isHuman: true };

    for (const meta of PHOTO_CAMERA_PRESETS) {
      const next = applyPhotoCameraPreset(base, meta.id, subject, mockGround);
      assert.equal(next.presetId, meta.id);
      if (meta.id !== 'free') {
        const floor = mockGround(next.pos.x, next.pos.z);
        assert.ok(next.pos.y >= floor + 0.74, `Preset ${meta.id} clipped below terrain`);
        assert.ok(next.pos.y <= PHOTO_MAX_ALTITUDE_Y);
        assert.ok(next.focusDistance >= 1.5 && next.focusDistance <= 140);
      }
    }
  });

  it('advances 6-DOF free camera along local camera basis with fast boost and world bounds', () => {
    let cam = createDefaultPhotoModeState();
    cam = {
      ...cam,
      active: true,
      pos: { x: 0, y: 30, z: 0 },
      yaw: 0,
      pitch: 0,
      moveSpeed: 20,
    };

    const flatGround = () => 10;

    // Move forward (-Z when yaw=0, pitch=0)
    const movedFwd = stepPhotoFreeCamera(
      cam,
      { forward: true, backward: false, left: false, right: false, up: false, down: false, fast: false },
      0.5,
      flatGround,
    );
    assert.ok(Math.abs(movedFwd.pos.z - -10) < 0.001);
    assert.ok(Math.abs(movedFwd.pos.x) < 0.001);

    // Move up with Shift boost (2.4x speed)
    const movedFastUp = stepPhotoFreeCamera(
      cam,
      { forward: false, backward: false, left: false, right: false, up: true, down: false, fast: true },
      0.5,
      flatGround,
    );
    assert.ok(Math.abs(movedFastUp.pos.y - (30 + 20 * 2.4 * 0.5)) < 0.001);

    // Clamp against terrain floor & radial world play boundary
    const farEdge: typeof cam = {
      ...cam,
      pos: { x: PHOTO_MAX_ROAM_RADIUS + 40, y: 2, z: 0 },
    };
    const clamped = stepPhotoFreeCamera(
      farEdge,
      { forward: false, backward: false, left: false, right: true, up: false, down: true, fast: true },
      1.0,
      () => 15,
    );
    assert.ok(Math.hypot(clamped.pos.x, clamped.pos.z) <= PHOTO_MAX_ROAM_RADIUS + 0.01);
    assert.ok(clamped.pos.y >= 15.65 - 0.001);
  });

  it('clamps look pitch, Dutch roll, and FOV bounds accurately', () => {
    let cam = { ...createDefaultPhotoModeState(), active: true };
    cam = applyPhotoLookDelta(cam, 100, -10000);
    assert.ok(cam.pitch <= Math.PI * 0.46 + 0.0001);

    assert.equal(clampPhotoFov(10), PHOTO_MIN_FOV);
    assert.equal(clampPhotoFov(120), PHOTO_MAX_FOV);
    assert.ok(Math.abs(clampPhotoRoll(1.5) - (PHOTO_MAX_ROLL_DEG * Math.PI) / 180) < 0.0001);
    assert.ok(clampPhotoPitch(-5) >= -Math.PI * 0.46 - 0.0001);
  });

  it('computes Depth of Field f-stop, filter blend uniforms, and altitude capture stamp', () => {
    const base = createDefaultPhotoModeState();
    const dofOn = computeDofShaderParams({ ...base, dofEnabled: true, aperture: 1, focusDistance: 24 });
    assert.equal(dofOn.enabled, true);
    assert.equal(dofOn.fStopLabel, 'f/1.2');
    assert.ok(dofOn.maxBlurPx > 15);

    const dofOff = computeDofShaderParams({ ...base, dofEnabled: false });
    assert.equal(dofOff.enabled, false);
    assert.equal(dofOff.maxBlurPx, 0);
    assert.equal(dofOff.fStopLabel, 'DOF Off');

    assert.equal(PHOTO_FILTER_PRESETS.length, 7);
    const inkZero = computeFilterShaderParams({ ...base, filterId: 'noir_inkwash', filterIntensity: 0 });
    assert.equal(inkZero.saturation, 1.0);
    assert.equal(inkZero.tintStrength, 0);

    const inkFull = computeFilterShaderParams({
      ...base,
      filterId: 'noir_inkwash',
      filterIntensity: 1,
      exposure: 1.8,
      letterbox: true,
    });
    assert.ok(inkFull.saturation < 0.15);
    assert.equal(inkFull.exposure, 1.55);
    assert.equal(inkFull.letterbox, 1);

    const stamp = formatPhotoCaptureStamp(
      {
        level: 12,
        stageTitle: 'Ascended Human',
        realmName: 'Dou Di',
        altitudeMeters: 640,
        zoneName: 'Crown of Humanity',
      },
      'imperial_gold',
    );
    assert.equal(stamp.titleLine, 'SERPENT PEAKS · ASCENDED HUMAN');
    assert.ok(stamp.detailLine.includes('640m Altitude'));
    assert.ok(stamp.detailLine.includes('Imperial Gold'));
    assert.equal(stamp.filename, 'serpent-peaks-lv12-640m-crown-of-humanity.png');
  });
});
