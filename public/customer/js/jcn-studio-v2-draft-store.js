
/* =========================================================
   JCN PERSONAL FIT STUDIO V2
   BROWSER DRAFT STORAGE

   Phase 1H.2 — UUID Compatibility

   Preserves:
   - Existing IndexedDB schema
   - Legacy draft IDs
   - Artwork blobs and references
   - Autosave and recovery
   - Draft versions
   - Cloud synchronization
   - Customer-scoped ownership
========================================================= */

(() => {
  'use strict';

  // =======================================================
  // 01. CONFIGURATION AND DEPENDENCIES
  // =======================================================

  const format = 1;

  const artwork =
    typeof module === 'object' && module.exports
      ? require('./jcn-studio-v2-artwork')
      : window.JCNStudioArtwork;

  const dtf =
    typeof module === 'object' && module.exports
      ? require('./jcn-studio-v2-dtf')
      : window.JCNStudioDTF;

  const sides = ['front', 'back'];
  const legacyKey = 'jcnStudioPhase2CatalogDraft';
  const sessionKeys = ['customerToken', 'customerUser'];

  const text = value =>
    typeof value === 'string' ? value : '';

  const option = (value, choices, fallback) =>
    choices.includes(value) ? value : fallback;

  const error = (name, message) =>
    Object.assign(new Error(message), { name });

  const invalid = () =>
    error(
      'DraftDataError',
      'This draft is damaged or missing artwork. Your current workspace has been kept.'
    );

  const nameOf = value =>
    text(value).trim().slice(0, 80);

  // =======================================================
  // 02. LEGACY IDENTIFIERS
  // =======================================================

  // Preserve existing 32-character hexadecimal IDs.
  // Used for artwork references, checkpoints, cloud
  // operation IDs, and existing duplicate behavior.

  const newId = () =>
    Array.from(
      globalThis.crypto.getRandomValues(new Uint8Array(16)),
      byte => byte.toString(16).padStart(2, '0')
    ).join('');

  // =======================================================
  // 03. STANDARD UUID V4 FOR NEW DRAFTS
  // =======================================================

  function newDraftId() {
    const cryptoAPI = globalThis.crypto;

    if (
      !cryptoAPI ||
      typeof cryptoAPI.getRandomValues !== 'function'
    ) {
      throw error(
        'DraftDataError',
        'Secure random draft ID generation is unavailable.'
      );
    }

    if (typeof cryptoAPI.randomUUID === 'function') {
      return cryptoAPI.randomUUID();
    }

    const bytes = cryptoAPI.getRandomValues(
      new Uint8Array(16)
    );

    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;

    const hex = Array.from(
      bytes,
      byte => byte.toString(16).padStart(2, '0')
    ).join('');

    return [
      hex.slice(0, 8),
      hex.slice(8, 12),
      hex.slice(12, 16),
      hex.slice(16, 20),
      hex.slice(20)
    ].join('-');
  }

  // =======================================================
  // 04. VALIDATE DESIGN LAYERS
  // =======================================================

  function layerSet(value, legacy) {
    if (!sides.every(side => Array.isArray(value?.[side]))) {
      throw invalid();
    }

    const ids = new Set();

    return Object.fromEntries(
      sides.map(side => [
        side,
        value[side]
          .filter(layer => !legacy || layer?.kind !== 'image')
          .map(layer => {
            if (
              !layer ||
              !['text', 'shape', 'image'].includes(layer.kind) ||
              !Number.isSafeInteger(layer.id) ||
              layer.id < 1 ||
              ids.has(layer.id)
            ) {
              throw invalid();
            }

            ids.add(layer.id);

            const transformed = {
              x: 50,
              y: 50,
              scale: 100,
              rotate: 0,
              opacity: 100
            };

            for (const key of Object.keys(transformed)) {
              if (Number.isFinite(layer[key])) {
                transformed[key] = layer[key];
              } else if (!legacy) {
                throw invalid();
              }
            }

            const entry = {
              id: layer.id,
              side,
              kind: layer.kind,
              name: text(layer.name),
              ...transformed,
              hidden: layer.hidden === true,
              locked: layer.locked === true,
              ...artwork?.appearance(layer)
            };

            if (layer.kind === 'image') {
              const {
                width,
                height
              } = layer.sourcePixels ?? {};

              if (
                !text(layer.assetId) ||
                !Number.isSafeInteger(width) ||
                !Number.isSafeInteger(height) ||
                width < 1 ||
                height < 1 ||
                width * height > 16_000_000
              ) {
                throw invalid();
              }

              return {
                ...entry,
                assetId: layer.assetId,
                sourcePixels: { width, height }
              };
            }

            const design =
              layer.kind === 'text'
                ? {
                    text: text(layer.text),
                    font: text(layer.font)
                  }
                : {
                    symbol: text(layer.symbol)
                  };

            return {
              ...entry,
              ...design,
              color: text(layer.color)
            };
          })
      ])
    );
  }

  // =======================================================
  // 05. NORMALIZE DESIGN SNAPSHOT
  // =======================================================

  function designSnapshot(value, legacy = false) {
    if (
      !value ||
      (!legacy && value.format !== format)
    ) {
      throw invalid();
    }

    const productId = text(
      value.productId ?? (legacy ? value.product : '')
    );

    const rows = legacy
      ? value.orderSelection?.variants ?? []
      : value.variants;

    if (
      !Array.isArray(rows) ||
      rows.length > 20 ||
      rows.some(row =>
        !text(row?.size) ||
        !text(row?.color) ||
        !Number.isInteger(row.quantity) ||
        row.quantity < 1
      ) ||
      rows.reduce(
        (sum, row) => sum + row.quantity,
        0
      ) > 30 ||
      new Set(
        rows.map(row =>
          JSON.stringify([
            row.size,
            row.color.toLowerCase()
          ])
        )
      ).size !== rows.length
    ) {
      throw invalid();
    }

    const variants = rows.map(
      ({ size, color, quantity }) => ({
        size,
        color,
        quantity
      })
    );

    const layers = layerSet(value.layers, legacy);

    const history = {
      undo: [],
      redo: []
    };

    if (!legacy) {
      for (const key of Object.keys(history)) {
        if (
          !Array.isArray(value.history?.[key]) ||
          value.history[key].length > 35
        ) {
          throw invalid();
        }

        history[key] = value.history[key].map(
          frame => layerSet(frame, false)
        );
      }
    }

    const fit = value.fitResult;

    return {
      format,
      productId,
      modelId: text(value.modelId),
      garmentName: text(value.garmentName),
      size: text(value.size),
      color: text(value.color),
      variants,

      step: option(
        value.step,
        ['shirt', 'design', 'review'],
        'shirt'
      ),

      placement: option(
        value.placement,
        sides,
        'front'
      ),

      angle: option(
        value.angle,
        [...sides, 'left', 'right', '360'],
        'front'
      ),

      presentation: option(
        value.presentation,
        ['split', 'garment', 'avatar', 'editor'],
        'split'
      ),

      fitMethod: option(
        value.fitMethod,
        ['manual', 'auto'],
        'manual'
      ),

      fitPreference:
        text(value.fitPreference) || 'Regular',

      fitResult:
        fit?.productId === productId &&
        text(fit?.size)
          ? {
              productId,
              size: text(fit.size),
              method: text(fit.method),
              applied: fit.applied === true
            }
          : null,

      fitGuidance: value.fitGuidance === true,

      layers,
      history,

      ...(dtf
        ? {
            printing: dtf.selection(value.printing, {
              historical: true
            })
          }
        : {})
    };
  }

  // =======================================================
  // 06. COLLECT ARTWORK REFERENCES
  // =======================================================

  function imageIds(design) {
    const array = value =>
      Array.isArray(value) ? value : [];

    const frames = [
      design?.layers,
      ...array(design?.history?.undo),
      ...array(design?.history?.redo)
    ];

    return new Set(
      frames.flatMap(frame =>
        sides.flatMap(side =>
          array(frame?.[side])
            .map(layer => layer?.assetId)
            .filter(Boolean)
        )
      )
    );
  }

  function snapshotImages(snapshot) {
    return new Set(
      [
        snapshot.current,
        ...snapshot.versions.map(
          version => version.design
        )
      ].flatMap(design => [...imageIds(design)])
    );
  }

  // =======================================================
  // 07. VERIFIED CUSTOMER OWNERSHIP
  // =======================================================

  async function identifyOwner(storage, verify) {
    const initial = sessionKeys.map(
      key => storage.getItem(key)
    );

    const unchanged = () =>
      sessionKeys.every(
        (key, index) =>
          storage.getItem(key) === initial[index]
      );

    if (initial.every(value => value === null)) {
      return {
        key: 'guest',
        unchanged
      };
    }

    let id;

    try {
      const user = JSON.parse(initial[1]);

      if (
        user?.role === 'customer' &&
        (
          typeof user.id === 'string' ||
          Number.isSafeInteger(user.id)
        )
      ) {
        id = String(user.id);
      }
    } catch {
      // Keep unrecognized sessions out of guest storage.
    }

    if (
      !initial[0] ||
      !id ||
      await verify(id, initial[0]) !== id ||
      !unchanged()
    ) {
      throw error(
        'DraftOwnerError',
        'Local designs are locked until this customer session is verified.'
      );
    }

    return {
      key: 'customer:' + id,
      unchanged
    };
  }

  // =======================================================
  // 08. AUTOSAVE ENGINE
  // =======================================================

  function autosave(
    write,
    status,
    {
      delay = 650,
      setTimer = setTimeout,
      clearTimer = clearTimeout
    } = {}
  ) {
    let pending = null;
    let running = null;
    let timer;

    function cancelTimer() {
      clearTimer(timer);
      timer = undefined;
    }

    function queue(value) {
      pending = value;
      cancelTimer();

      status('unsaved');

      timer = setTimer(() => {
        void flush();
      }, delay);
    }

    async function flush() {
      cancelTimer();

      if (running) {
        if (!await running) {
          return false;
        }

        return flush();
      }

      if (!pending) {
        return true;
      }

      const value = pending;
      pending = null;

      status('saving');

      running = (async () => {
        try {
          await write(value);

          status(
            pending ? 'unsaved' : 'saved'
          );

          return true;
        } catch (cause) {
          pending ??= value;
          status('failed', cause);

          return false;
        }
      })();

      const success = await running;
      running = null;

      if (!success) {
        cancelTimer();
      }

      return success && pending
        ? flush()
        : success;
    }

    return {
      queue,
      flush,
      dirty: () => Boolean(pending || running)
    };
  }

  // =======================================================
  // 09. INDEXEDDB REQUEST HELPER
  // =======================================================

  const request = operation =>
    new Promise((resolve, reject) => {
      operation.onsuccess = () =>
        resolve(operation.result);

      operation.onerror = () =>
        reject(operation.error);
    });

  // =======================================================
  // 10. CREATE OWNER-SCOPED DRAFT STORE
  // =======================================================

  function createStore(
    indexedDB,
    owner,
    { cloud = false } = {}
  ) {
    cloud = cloud && owner.startsWith('customer:');

    const newSync = () => ({
      revision: null,
      savedLocalRevision: 0,
      pending: null,
      conflict: false
    });

    const database = new Promise((resolve, reject) => {
      const opening = indexedDB.open(
        'jcn-studio-local-designs',
        1
      );

      opening.onupgradeneeded = () => {
        const db = opening.result;

        db.createObjectStore('drafts', {
          keyPath: ['owner', 'id']
        }).createIndex('owner', 'owner');

        db.createObjectStore('images', {
          keyPath: ['owner', 'id']
        }).createIndex('owner', 'owner');

        db.createObjectStore('sessions', {
          keyPath: 'owner'
        });
      };

      opening.onsuccess = () => {
        const db = opening.result;

        db.onversionchange = () => db.close();

        resolve(db);
      };

      opening.onerror = () =>
        reject(opening.error);

      opening.onblocked = () =>
        reject(
          error(
            'DraftStorageError',
            'Close other Studio tabs and try again.'
          )
        );
    });

    // =====================================================
    // 11. TRANSACTION MANAGEMENT
    // =====================================================

    async function transaction(mode, work) {
      const db = await database;

      const tx = db.transaction(
        ['drafts', 'images', 'sessions'],
        mode
      );

      const finished = new Promise(
        (resolve, reject) => {
          tx.oncomplete = resolve;

          tx.onabort = () =>
            reject(
              tx.error ??
              error(
                'DraftStorageError',
                'Local storage transaction stopped.'
              )
            );
        }
      );

      try {
        const result = await work(
          tx.objectStore('drafts'),
          tx.objectStore('images'),
          tx.objectStore('sessions')
        );

        await finished;

        return result;
      } catch (cause) {
        try {
          tx.abort();
        } catch {
          // The failed request may have closed the transaction.
        }

        await finished.catch(() => {});

        throw cause;
      }
    }

    function check(current, revision) {
      if (
        (current?.revision ?? null) !== revision
      ) {
        throw error(
          'DraftConflictError',
          'This draft changed in another tab. Use Save Draft to keep a new copy.'
        );
      }
    }

    // =====================================================
    // 12. ARTWORK BLOB MANAGEMENT
    // =====================================================

    function references(record) {
      const versions = Array.isArray(record.versions)
        ? record.versions
        : [];

      const ids = snapshotImages({
        current: record.current,
        versions
      });

      const pending =
        record.cloud?.pending?.snapshot;

      if (pending) {
        for (
          const id of snapshotImages(pending)
        ) {
          ids.add(id);
        }
      }

      return ids;
    }

    async function readImageIds(images, ids) {
      const assets = new Map();

      for (const assetId of ids) {
        const asset = await request(
          images.get([owner, assetId])
        );

        if (
          !(asset?.blob instanceof Blob) ||
          !asset.blob.size ||
          !/^image\/(png|jpeg|webp)$/.test(
            asset.blob.type
          )
        ) {
          throw invalid();
        }

        assets.set(assetId, asset.blob);
      }

      return assets;
    }

    const readAssets = (images, design) =>
      readImageIds(images, imageIds(design));

    async function addImages(images, ids, blobs) {
      for (const assetId of ids) {
        if (
          await request(
            images.getKey([owner, assetId])
          )
        ) {
          continue;
        }

        const blob = blobs.get(assetId);

        if (!(blob instanceof Blob)) {
          throw invalid();
        }

        await request(
          images.add({
            owner,
            id: assetId,
            blob
          })
        );
      }
    }

    async function removeUnused(
      drafts,
      images,
      candidates
    ) {
      if (!candidates.size) {
        return;
      }

      const records = await request(
        drafts.index('owner').getAll(owner)
      );

      for (const record of records) {
        for (const id of references(record)) {
          candidates.delete(id);
        }
      }

      for (const id of candidates) {
        images.delete([owner, id]);
      }
    }

    // =====================================================
    // 13. SAVE DRAFT
    // =====================================================

    const save = (
      id,
      revision,
      design,
      blobs,
      name,
      publish = true
    ) =>
      transaction(
        'readwrite',
        async (drafts, images, sessions) => {
          const current = await request(
            drafts.get([owner, id])
          );

          check(current, revision);

          if (current?.deleted) {
            throw invalid();
          }

          const nextDesign =
            designSnapshot(design);

          const kept = imageIds(nextDesign);

          await addImages(
            images,
            kept,
            blobs
          );

          const time = Date.now();

          const next = {
            owner,
            id,

            name:
              current?.name ??
              (nameOf(name) || 'Untitled design'),

            createdAt:
              current?.createdAt ?? time,

            modifiedAt: time,
            revision: (revision ?? 0) + 1,

            current: nextDesign,
            versions: current?.versions ?? [],

            returnVersionId:
              current?.returnVersionId ?? null
          };

          if (
            (cloud && publish) ||
            current?.cloud
          ) {
            next.cloud =
              current?.cloud ?? newSync();
          }

          await request(drafts.put(next));

          await request(
            sessions.put({ owner, id })
          );

          await removeUnused(
            drafts,
            images,
            new Set(
              [...imageIds(current?.current)]
                .filter(
                  assetId => !kept.has(assetId)
                )
            )
          );

          return next;
        }
      );

    // =====================================================
    // 14. DRAFT ACTIONS AND VERSION HISTORY
    // =====================================================

    function mutate(
      id,
      revision,
      action,
      value
    ) {
      return transaction(
        'readwrite',
        async (drafts, images, sessions) => {
          const row = await request(
            drafts.get([owner, id])
          );

          check(row, revision);

          if (!row || row.deleted) {
            throw invalid();
          }

          const time = Date.now();

          if (action === 'delete') {
            if (cloud && row.cloud) {
              row.deleted = true;
              row.modifiedAt = time;
              row.revision++;

              await request(
                drafts.put(row)
              );
            } else {
              await request(
                drafts.delete([owner, id])
              );
            }

            const session = await request(
              sessions.get(owner)
            );

            if (session?.id === id) {
              sessions.delete(owner);
            }

            if (!row.deleted) {
              await removeUnused(
                drafts,
                images,
                references(row)
              );
            }

            return null;
          }

          row.modifiedAt = time;
          row.revision++;

          if (cloud) {
            row.cloud ??= newSync();
          }

          if (action === 'rename') {
            row.name =
              nameOf(value) || row.name;
          } else if (action === 'duplicate') {
            // Generate a submission-compatible UUID for duplicated drafts.
            row.id = newDraftId();

            row.name = nameOf(
              row.name.slice(0, 73) + ' copy'
            );

            row.createdAt = time;
            row.revision = 1;

            if (cloud) {
              row.cloud = newSync();
            } else {
              delete row.cloud;
            }
          } else if (action === 'checkpoint') {
            const design = designSnapshot(
              row.current
            );

            await readAssets(
              images,
              design
            );

            row.versions.push({
              id: newId(),
              name:
                nameOf(value) || 'Checkpoint',
              createdAt: time,
              design
            });
          } else if (
            action === 'restore' ||
            action === 'latest'
          ) {
            const target = row.versions.find(
              version =>
                version.id === (
                  action === 'latest'
                    ? row.returnVersionId
                    : value
                )
            );

            if (!target) {
              throw invalid();
            }

            const old = {
              id: newId(),

              name: nameOf(
                'Before restoring ' +
                target.name
              ),

              createdAt: time,
              design: row.current
            };

            const restored = designSnapshot(
              target.design
            );

            await readAssets(
              images,
              restored
            );

            row.current = restored;
            row.versions.push(old);

            row.returnVersionId =
              action === 'latest'
                ? null
                : row.returnVersionId ?? old.id;

            await request(
              sessions.put({ owner, id })
            );
          }

          await request(drafts.put(row));

          return row;
        }
      );
    }

    // =====================================================
    // 15. DRAFT LISTING
    // =====================================================

    const allRows = () =>
      transaction(
        'readonly',
        async drafts =>
          (
            await request(
              drafts.index('owner').getAll(owner)
            )
          ).sort(
            (a, b) =>
              b.modifiedAt - a.modifiedAt
          )
      );

    const dirty = row =>
      row?.cloud &&
      row.cloud.savedLocalRevision < row.revision;

    // =====================================================
    // 16. CLOUD SYNCHRONIZATION
    // =====================================================

    const cloudSync = cloud
      ? {
          rows: allRows,

          async prepare(id) {
            return transaction(
              'readwrite',
              async drafts => {
                const row = await request(
                  drafts.get([owner, id])
                );

                if (
                  !dirty(row) ||
                  row.cloud.conflict
                ) {
                  return null;
                }

                if (row.cloud.pending) {
                  return row.cloud.pending;
                }

                const {
                  name,
                  current,
                  versions,
                  returnVersionId
                } = row;

                const pending = {
                  operationId: newId(),
                  localRevision: row.revision,

                  expectedRevision:
                    row.cloud.revision,

                  snapshot: row.deleted
                    ? null
                    : {
                        name,
                        current,
                        versions,
                        returnVersionId
                      }
                };

                row.cloud.pending = pending;

                await request(
                  drafts.put(row)
                );

                return pending;
              }
            );
          },

          async assets(ids) {
            return transaction(
              'readonly',
              (_drafts, images) =>
                readImageIds(images, ids)
            );
          },

          async finish(
            id,
            operationId,
            server
          ) {
            await transaction(
              'readwrite',
              async (drafts, images) => {
                const row = await request(
                  drafts.get([owner, id])
                );

                if (
                  row?.cloud?.pending
                    ?.operationId !== operationId
                ) {
                  return;
                }

                if (!server) {
                  row.cloud.conflict = true;

                  await request(
                    drafts.put(row)
                  );

                  return;
                }

                const candidates =
                  references(row);

                if (server.deleted) {
                  await request(
                    drafts.delete([owner, id])
                  );
                } else {
                  row.cloud = {
                    revision: server.revision,

                    savedLocalRevision:
                      row.cloud.pending
                        .localRevision,

                    pending: null,
                    conflict: false
                  };

                  await request(
                    drafts.put(row)
                  );
                }

                await removeUnused(
                  drafts,
                  images,
                  candidates
                );
              }
            );
          },

          async import(
            remote,
            blobs,
            expectedLocalRevision
          ) {
            return transaction(
              'readwrite',
              async (drafts, images) => {
                const existing = await request(
                  drafts.get([
                    owner,
                    remote.id
                  ])
                );

                check(
                  existing,
                  expectedLocalRevision
                );

                if (
                  existing &&
                  (
                    !existing.cloud ||
                    dirty(existing)
                  )
                ) {
                  throw invalid();
                }

                if (
                  existing?.cloud.revision >=
                  remote.revision
                ) {
                  return existing;
                }

                const {
                  id,
                  name,
                  createdAt,
                  modifiedAt,
                  versions,
                  returnVersionId
                } = remote;

                const draft = {
                  owner,
                  id,
                  name,
                  createdAt,
                  modifiedAt,

                  current: designSnapshot(
                    remote.current
                  ),

                  versions: versions.map(
                    version => ({
                      ...version,
                      design: designSnapshot(
                        version.design
                      )
                    })
                  ),

                  returnVersionId,

                  revision:
                    (existing?.revision ?? 0) + 1
                };

                await addImages(
                  images,
                  snapshotImages(draft),
                  blobs
                );

                draft.cloud = {
                  ...newSync(),

                  revision: remote.revision,

                  savedLocalRevision:
                    draft.revision
                };

                await request(
                  drafts.put(draft)
                );

                if (existing) {
                  await removeUnused(
                    drafts,
                    images,
                    references(existing)
                  );
                }

                return draft;
              }
            );
          },

          async resolve(id, revision) {
            return transaction(
              'readwrite',
              async (
                drafts,
                images,
                sessions
              ) => {
                const row = await request(
                  drafts.get([owner, id])
                );

                check(row, revision);

                if (
                  !row?.cloud?.conflict
                ) {
                  throw invalid();
                }

                let copy = null;

                if (!row.deleted) {
                  copy = {
                    ...row,

                    // Preserve existing cloud-copy behavior.
                    id: newId(),

                    revision: 1,

                    name: nameOf(
                      row.name.slice(0, 66) +
                      ' (local copy)'
                    ),

                    createdAt: Date.now(),
                    modifiedAt: Date.now(),
                    cloud: newSync()
                  };

                  await request(
                    drafts.add(copy)
                  );
                }

                const session = await request(
                  sessions.get(owner)
                );

                if (
                  copy &&
                  session?.id === id
                ) {
                  await request(
                    sessions.put({
                      owner,
                      id: copy.id
                    })
                  );
                }

                await request(
                  drafts.delete([owner, id])
                );

                await removeUnused(
                  drafts,
                  images,
                  references(row)
                );

                return copy;
              }
            );
          }
        }
      : null;

    // =====================================================
    // 17. PUBLIC DRAFT STORE METHODS
    // =====================================================

    return {
      save,
      mutate,
      cloudSync,

      list: async () =>
        (await allRows()).filter(
          row => !row.deleted
        ),

      last: () =>
        transaction(
          'readonly',
          async (
            _drafts,
            _images,
            sessions
          ) =>
            (
              await request(
                sessions.get(owner)
              )
            )?.id ?? null
        ),

      read: id =>
        transaction(
          'readonly',
          async (drafts, images) => {
            const record = await request(
              drafts.get([owner, id])
            );

            if (
              !record ||
              record.deleted
            ) {
              throw invalid();
            }

            const design =
              designSnapshot(record.current);

            return {
              record,
              design,

              assets: await readAssets(
                images,
                design
              )
            };
          }
        ),

      activate: id =>
        transaction(
          'readwrite',
          async (
            drafts,
            _images,
            sessions
          ) => {
            const row = await request(
              drafts.get([owner, id])
            );

            if (
              !row ||
              row.deleted
            ) {
              throw invalid();
            }

            await request(
              sessions.put({ owner, id })
            );
          }
        )
    };
  }

  // =======================================================
  // 18. PUBLIC API
  // =======================================================

  const drafts = Object.freeze({
    format,
    legacyKey,
    sessionKeys,

    // Existing legacy ID generator.
    newId,

    // New UUID v4 generator for submission-compatible drafts.
    newDraftId,

    designSnapshot,
    imageIds,
    identifyOwner,
    autosave,
    createStore
  });

  if (
    typeof module === 'object' &&
    module.exports
  ) {
    module.exports = drafts;
  } else {
    window.JCNStudioDrafts = drafts;
  }
})();
