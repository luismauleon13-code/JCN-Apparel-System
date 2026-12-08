
/*
 * JCN Personal Fit Studio V2
 * DTF sizing and preview placement
 *
 * Physical placement is permitted only when
 * verified garment calibration is available.
 */

(() => {
  const version = 'jcn-dtf-d536t3-v1';

  const formats = Object.freeze([
    ['pocket-3', 'Pocket Size', 3, 3, 5000, 'Front / Back'],
    ['pocket-3-5', 'Pocket Size', 3.5, 3.5, 5500, 'Front / Back'],
    ['across-chest', 'Across Chest', 4, 12, 8000, 'Front chest'],
    ['smaller-than-a4', 'Smaller than A4', 8.2, 6, 9000, 'Front / Back'],
    ['a4', 'A4', 8.2, 11.6, 10000, 'Front / Back'],
    ['side-print', 'Side Print', 4, 15, 11000, 'Side panel'],
    ['a3', 'A3', 11.6, 16.5, 15000, 'Front / Back'],
    ['a2', 'A2', 16, 20, 18000, 'Front / Back']
  ].map(([id, name, widthIn, heightIn, unitCents, location]) =>
    Object.freeze({
      id,
      name,
      widthIn,
      heightIn,
      unitCents,
      location
    })
  ));

  const find = id => formats.find(format => format.id === id);

  const eligible = (format, side) => Boolean(
    format &&
    (side === 'front' || side === 'back') &&
    format.id !== 'side-print' &&
    (format.id !== 'across-chest' || side === 'front')
  );

  const chart = Object.freeze({
    left: 0,
    top: 0,
    right: 100,
    bottom: 100
  });

  const epsilon = 1e-8;

  const clamp = (value, min, max) =>
    Math.max(min, Math.min(max, value));

  const fits = (box, area = chart) =>
    box.left >= area.left - epsilon &&
    box.top >= area.top - epsilon &&
    box.right <= area.right + epsilon &&
    box.bottom <= area.bottom + epsilon;

  function selection(value, { historical = false } = {}) {
    if (value === undefined) {
      return { version, front: null, back: null };
    }

    if (
      !value ||
      Object.keys(value).length !== 3 ||
      !['version', 'front', 'back'].every(key =>
        Object.hasOwn(value, key)
      ) ||
      ['front', 'back'].some(side =>
        value[side] !== null &&
        !eligible(find(value[side]), side)
      )
    ) {
      throw Object.assign(
        new Error(
          'Choose a supported DTF print type for each selected side.'
        ),
        { status: 400 }
      );
    }

    if (
      value.version !== version &&
      !(
        historical &&
        typeof value.version === 'string' &&
        /^jcn-dtf-[a-z0-9-]{1,60}$/.test(value.version)
      )
    ) {
      throw Object.assign(
        new Error(
          'The DTF rate version changed. Reselect the print type.'
        ),
        { status: 409 }
      );
    }

    return {
      version: value.version,
      front: value.front,
      back: value.back
    };
  }

  /*
   * PREVIEW PLACEMENT PRESETS
   *
   * Coordinates are normalized 0..100.
   * These are visual draft positions only,
   * not verified physical shirt measurements.
   *
   * Left chest refers to the wearer's left:
   * normally the viewer's right on a front view.
   * Actual model UV orientation must be checked.
   */
  const draftPlacements = Object.freeze({
    'left-chest': Object.freeze({
      x: 66,
      y: 32
    }),

    'right-chest': Object.freeze({
      x: 34,
      y: 32
    }),

    'center-chest': Object.freeze({
      x: 50,
      y: 36
    }),

    'full-front': Object.freeze({
      x: 50,
      y: 52
    }),

    'upper-back': Object.freeze({
      x: 50,
      y: 32
    }),

    'full-back': Object.freeze({
      x: 50,
      y: 52
    })
  });


function defaultPlacement(format, side = 'front') {
  if (!format) return 'center-chest';

  if (side === 'back') {
    if (format.id.startsWith('pocket-')) {
      return 'upper-back';
    }

    return 'full-back';
  }

  switch (format.id) {
    case 'pocket-3':
    case 'pocket-3-5':
      return 'left-chest';

    case 'across-chest':
    case 'smaller-than-a4':
      return 'center-chest';

    case 'a4':
    case 'a3':
    case 'a2':
      return 'full-front';

    default:
      return 'center-chest';
  }
}


  function draftGuide(format, side = 'front', placement = null) {
    if (!format) return null;

    const scale =
      92 /
      Math.max(
        ...formats.map(item =>
          Math.max(item.widthIn, item.heightIn)
        )
      );

    const width = format.widthIn * scale;
    const height = format.heightIn * scale;

    const name = placement || defaultPlacement(format, side);

    const target =
      draftPlacements[name] ||
      draftPlacements['center-chest'];

    const halfWidth = width / 2;
    const halfHeight = height / 2;

    const x = clamp(
      target.x,
      halfWidth,
      100 - halfWidth
    );

    const y = clamp(
      target.y,
      halfHeight,
      100 - halfHeight
    );

    return {
      left: x - halfWidth,
      top: y - halfHeight,
      right: x + halfWidth,
      bottom: y + halfHeight,
      verified: false
    };
  }

  /*
   * Fit selected artwork into the target placement.
   *
   * Important:
   * - preserves aspect ratio
   * - keeps group geometry
   * - moves the group to the target frame center
   * - does not resize the editor canvas
   */
  function fitArtwork(items, frame, { physical = true } = {}) {
    if (!items.length) {
      return { reason: 'Select artwork first.' };
    }

    if (
      items.some(({ layer }) =>
        !layer || layer.locked || layer.hidden
      )
    ) {
      return {
        reason: 'Unlock and show the selected artwork first.'
      };
    }

    if (
      !frame ||
      (physical && frame.verified !== true)
    ) {
      return {
        reason:
          'Physical print-area calibration is unavailable. You can fit a draft guide only.'
      };
    }

    if (
      !['left', 'top', 'right', 'bottom'].every(key =>
        Number.isFinite(frame[key])
      ) ||
      frame.right <= frame.left ||
      frame.bottom <= frame.top ||
      !fits(frame)
    ) {
      return {
        reason:
          'The print format exceeds the valid print zone.'
      };
    }

    if (
      items.some(item =>
        !item.box ||
        !['left', 'right', 'top', 'bottom'].every(key =>
          Number.isFinite(item.box[key])
        )
      )
    ) {
      return {
        reason: 'Artwork dimensions are unavailable.'
      };
    }

    const bounds = {
      left: Math.min(...items.map(i => i.box.left)),
      right: Math.max(...items.map(i => i.box.right)),
      top: Math.min(...items.map(i => i.box.top)),
      bottom: Math.max(...items.map(i => i.box.bottom))
    };

    const sourceWidth = bounds.right - bounds.left;
    const sourceHeight = bounds.bottom - bounds.top;

    if (sourceWidth <= 0 || sourceHeight <= 0) {
      return {
        reason: 'Artwork dimensions are invalid.'
      };
    }

    const frameWidth = frame.right - frame.left;
    const frameHeight = frame.bottom - frame.top;

    const factor = Math.min(
      frameWidth / sourceWidth,
      frameHeight / sourceHeight
    );

    if (
      !Number.isFinite(factor) ||
      items.some(({ layer }) =>
        layer.scale * factor < 20 ||
        layer.scale * factor > 300
      )
    ) {
      return {
        reason:
          'This format exceeds the artwork scale limits. Adjust the artwork or choose a closer format.'
      };
    }

    // Original artwork-group center
    const sourceX = (bounds.left + bounds.right) / 2;
    const sourceY = (bounds.top + bounds.bottom) / 2;

    // Target DTF placement center
    const targetX = (frame.left + frame.right) / 2;
    const targetY = (frame.top + frame.bottom) / 2;

    // Scale artwork and move its center to the
    // selected DTF placement.
    const transforms = items.map(({ layer }) => ({
      id: layer.id,
      scale: layer.scale * factor,
      x: targetX + (layer.x - sourceX) * factor,
      y: targetY + (layer.y - sourceY) * factor
    }));

    return {
      physical,
      transforms
    };
  }

  /*
   * Production calibration validation.
   * Do not weaken these checks.
   */
  function calibratedPlacement(area, product, type, side) {
    const m = area?.measurement;
    const safe = area?.safeArea?.frame;
    const frame = area?.placements?.[type?.id]?.frame;

    if (
      !m ||
      !product ||
      !type ||
      !eligible(type, side) ||
      area.calibrationStatus === 'preview_only' ||
      m.status !== 'verified' ||
      typeof m.source !== 'string' ||
      !m.source.trim() ||
      m.productId !== product.id ||
      m.modelId !== product.modelId ||
      m.chart !== product.model?.chart ||
      m.side !== side ||
      !Array.isArray(m.sizes) ||
      !m.sizes.includes(product.size) ||
      !Array.isArray(m.colors) ||
      !m.colors.includes(product.color) ||
      !Number.isFinite(m.widthCm) ||
      m.widthCm <= 0 ||
      !Number.isFinite(m.heightCm) ||
      m.heightCm <= 0 ||
      !frame?.verified ||
      !safe ||
      !fits(frame, safe) ||
      !fits(safe)
    ) {
      return null;
    }

    const widthCm =
      (frame.right - frame.left) / 100 * m.widthCm;

    const heightCm =
      (frame.bottom - frame.top) / 100 * m.heightCm;

    if (
      Math.abs(widthCm - type.widthIn * 2.54) > 0.02 ||
      Math.abs(heightCm - type.heightIn * 2.54) > 0.02
    ) {
      return null;
    }

    return frame;
  }

  const dtf = Object.freeze({
    version,
    formats,
    find,
    eligible,
    selection,
    chart,
    fits,
    draftPlacements,
    defaultPlacement,
    draftGuide,
    fitArtwork,
    calibratedPlacement
  });

  if (typeof module === 'object' && module.exports) {
    module.exports = dtf;
  } else {
    window.JCNStudioDTF = dtf;
  }
})();
