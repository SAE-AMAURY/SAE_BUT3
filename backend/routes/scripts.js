import { Router } from 'express';
import { pool } from '../db/pool.js';
import { authenticateToken } from '../middleware/auth.js';
import {
  DEFAULT_SCRIPT_LANGUAGE,
  getSystemPresets,
  normalizeScriptLanguage,
} from '../services/scriptPresets.js';

const MAX_SCRIPT_LENGTH = 50000;
const MAX_SCRIPT_NAME_LENGTH = 100;
const MAX_SCRIPT_DESC_LENGTH = 300;
const SCRIPT_COLUMNS =
  'script_id, match_id, player_id, class_id, code_content, round_number, updated_at';
const INVENTORY_COLUMNS =
  'script_id, match_id, player_id, class_id, name, language, is_preset, description, code_content, round_number, updated_at';

/**
 * Valide un identifiant entier strictement positif (ou null/undefined).
 */
function parseOptionalPositiveInt(value) {
  if (value === undefined || value === null) {
    return { valid: true, value: null };
  }
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0 || String(num) !== String(value)) {
    return { valid: false, value: null };
  }
  return { valid: true, value: num };
}

/**
 * Formate une ligne SQL de la table `script` pour l'API REST.
 * Préserve la forme v1 exacte si les colonnes d'inventaire v2 sont absentes.
 */
export function formatScriptRow(row) {
  const formatted = {
    script_id: row.script_id,
    player_id: row.player_id,
    match_id: row.match_id ?? null,
    class_id: row.class_id ?? null,
    code_content: row.code_content,
    round_number: row.round_number ?? 1,
    updated_at: row.updated_at ?? null,
  };

  if (
    row.name !== undefined ||
    row.language !== undefined ||
    row.is_preset !== undefined ||
    row.description !== undefined
  ) {
    formatted.name = row.name ?? 'Brouillon';
    formatted.language = row.language ?? DEFAULT_SCRIPT_LANGUAGE;
    formatted.is_preset = Boolean(row.is_preset);
    formatted.description = row.description ?? '';
  }

  return formatted;
}

/**
 * Vérifie si le joueur est actuellement engagé dans un match RANKED actif.
 */
export async function isPlayerInActiveRankedMatch(db, playerId) {
  if (!db || typeof db.query !== 'function') {
    return false;
  }
  const res = await db.query(
    `SELECT 1
     FROM match
     WHERE (player_1_id = $1 OR player_2_id = $1)
       AND mode = 'RANKED'
       AND status IN ('LOADOUT', 'CODING', 'SIMULATING', 'INTERMISSION')
     LIMIT 1`,
    [playerId]
  );
  return res.rows.length > 0;
}

function isExplicitlyRankedQuery(req) {
  const rawMode = req?.query?.mode ?? req?.headers?.['x-match-mode'];
  return (
    typeof rawMode === 'string' && rawMode.trim().toUpperCase() === 'RANKED'
  );
}

function sendRankedInventoryBlocked(res) {
  return res.status(403).json({
    error:
      'Le chargement de l’inventaire de scripts est interdit en mode RANKED.',
    code: 'INVENTORY_BLOCKED_IN_RANKED',
  });
}

async function fetchLatestScriptForPlayer(db, playerId) {
  const result = await db.query(
    `SELECT ${SCRIPT_COLUMNS}
     FROM script
     WHERE player_id = $1
     ORDER BY updated_at DESC, script_id DESC
     LIMIT 1`,
    [playerId]
  );
  return result.rows[0] ?? null;
}

/**
 * Construit le handler Express pour sauvegarder ou mettre à jour un script (Issue #22).
 */
export function createSaveScriptHandler(db = pool) {
  return async (req, res) => {
    const { code_content, class_id, script_id, match_id, round_number } =
      req.body ?? {};

    if (typeof code_content !== 'string' || !code_content.trim()) {
      return res
        .status(400)
        .json({ error: 'Le contenu du script est obligatoire.' });
    }

    if (code_content.length > MAX_SCRIPT_LENGTH) {
      return res.status(400).json({
        error: `Le script dépasse la taille maximale autorisée (${MAX_SCRIPT_LENGTH} caractères).`,
      });
    }

    const parsedScriptId = parseOptionalPositiveInt(script_id);
    const parsedClassId = parseOptionalPositiveInt(class_id);
    const parsedMatchId = parseOptionalPositiveInt(match_id);
    const parsedRound =
      round_number === undefined
        ? { valid: true, value: 1 }
        : parseOptionalPositiveInt(round_number);

    if (
      !parsedScriptId.valid ||
      !parsedClassId.valid ||
      !parsedMatchId.valid ||
      !parsedRound.valid
    ) {
      return res.status(400).json({ error: 'Paramètres de script invalides.' });
    }

    const playerId = req.user.player_id;

    try {
      if (parsedScriptId.value !== null) {
        const updated = await db.query(
          `UPDATE script
           SET code_content = $1,
               class_id = COALESCE($2, class_id),
               updated_at = CURRENT_TIMESTAMP
           WHERE script_id = $3 AND player_id = $4
           RETURNING ${SCRIPT_COLUMNS}`,
          [code_content, parsedClassId.value, parsedScriptId.value, playerId]
        );

        if (updated.rows.length === 0) {
          return res.status(404).json({ error: 'Script introuvable.' });
        }

        return res.status(200).json({
          message: 'Script mis à jour avec succès.',
          script: formatScriptRow(updated.rows[0]),
        });
      }

      if (parsedMatchId.value === null) {
        const existingDraft = await db.query(
          `SELECT script_id
           FROM script
           WHERE player_id = $1 AND match_id IS NULL
           ORDER BY updated_at DESC, script_id DESC
           LIMIT 1`,
          [playerId]
        );

        if (existingDraft.rows.length > 0) {
          const updatedDraft = await db.query(
            `UPDATE script
             SET code_content = $1,
                 class_id = COALESCE($2, class_id),
                 updated_at = CURRENT_TIMESTAMP
             WHERE script_id = $3 AND player_id = $4
             RETURNING ${SCRIPT_COLUMNS}`,
            [
              code_content,
              parsedClassId.value,
              existingDraft.rows[0].script_id,
              playerId,
            ]
          );

          return res.status(200).json({
            message: 'Script mis à jour avec succès.',
            script: formatScriptRow(updatedDraft.rows[0]),
          });
        }
      }

      const inserted = await db.query(
        `INSERT INTO script (match_id, player_id, class_id, code_content, round_number, updated_at)
         VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)
         RETURNING ${SCRIPT_COLUMNS}`,
        [
          parsedMatchId.value,
          playerId,
          parsedClassId.value,
          code_content,
          parsedRound.value,
        ]
      );

      return res.status(201).json({
        message: 'Script sauvegardé avec succès.',
        script: formatScriptRow(inserted.rows[0]),
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur sauvegarde script:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur interne lors de la sauvegarde du script.' });
    }
  };
}

/**
 * Construit le handler Express pour récupérer le dernier script du joueur connecté (Issue #23).
 */
export function createGetLatestScriptHandler(db = pool) {
  return async (req, res) => {
    try {
      const latest = await fetchLatestScriptForPlayer(db, req.user.player_id);
      if (!latest) {
        return res.status(404).json({ error: 'Aucun script sauvegardé.' });
      }
      return res.status(200).json({ script: formatScriptRow(latest) });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur récupération dernier script:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la récupération du script.' });
    }
  };
}

/**
 * Construit le handler Express pour récupérer un script par ID ou alias latest/me (Issue #23).
 */
export function createGetScriptByIdHandler(db = pool) {
  return async (req, res) => {
    const rawId = req.params?.id;
    const playerId = req.user.player_id;

    try {
      if (rawId === 'latest' || rawId === 'me') {
        const latest = await fetchLatestScriptForPlayer(db, playerId);
        if (!latest) {
          return res.status(404).json({ error: 'Aucun script sauvegardé.' });
        }
        return res.status(200).json({ script: formatScriptRow(latest) });
      }

      const parsedId = parseOptionalPositiveInt(rawId);
      if (!parsedId.valid || parsedId.value === null) {
        return res
          .status(400)
          .json({ error: 'Identifiant de script invalide.' });
      }

      const byScriptId = await db.query(
        `SELECT ${SCRIPT_COLUMNS}
         FROM script
         WHERE script_id = $1 AND player_id = $2`,
        [parsedId.value, playerId]
      );

      if (byScriptId.rows.length > 0) {
        return res
          .status(200)
          .json({ script: formatScriptRow(byScriptId.rows[0]) });
      }

      if (parsedId.value === playerId) {
        const latest = await fetchLatestScriptForPlayer(db, playerId);
        if (latest) {
          return res.status(200).json({ script: formatScriptRow(latest) });
        }
      }

      return res.status(404).json({ error: 'Script introuvable.' });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur récupération script:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la récupération du script.' });
    }
  };
}

/**
 * Liste l'inventaire des scripts nommés du joueur + presets système (#156).
 * Bloqué en mode RANKED ou pendant un match RANKED actif.
 */
export function createListScriptInventoryHandler(db = pool) {
  return async (req, res) => {
    const playerId = req.user.player_id;

    try {
      if (
        isExplicitlyRankedQuery(req) ||
        (await isPlayerInActiveRankedMatch(db, playerId))
      ) {
        return sendRankedInventoryBlocked(res);
      }

      const parsedClassId = parseOptionalPositiveInt(req.query?.class_id);
      if (!parsedClassId.valid) {
        return res.status(400).json({ error: 'Paramètre class_id invalide.' });
      }

      let languageFilter = null;
      if (req.query?.language !== undefined && req.query.language !== '') {
        try {
          languageFilter = normalizeScriptLanguage(req.query.language, null);
        } catch {
          return res.status(400).json({ error: 'Langage non supporté.' });
        }
      }

      const conditions = ['player_id = $1', 'match_id IS NULL'];
      const params = [playerId];
      if (parsedClassId.value !== null) {
        params.push(parsedClassId.value);
        conditions.push(`class_id = $${params.length}`);
      }
      if (languageFilter !== null) {
        params.push(languageFilter);
        conditions.push(`language = $${params.length}`);
      }

      const result = await db.query(
        `SELECT ${INVENTORY_COLUMNS}
         FROM script
         WHERE ${conditions.join(' AND ')}
         ORDER BY updated_at DESC, script_id DESC`,
        params
      );

      const includePresets = req.query?.include_presets !== 'false';
      const presets = includePresets
        ? getSystemPresets({
            className: req.query?.class_name ?? null,
            language: languageFilter,
          })
        : [];

      return res.status(200).json({
        scripts: result.rows.map(formatScriptRow),
        presets,
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur GET /scripts/inventory:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la récupération de l’inventaire.' });
    }
  };
}

/**
 * Retourne les presets système et personnels du joueur (#156).
 * Bloqué en mode RANKED ou pendant un match RANKED actif.
 */
export function createGetScriptPresetsHandler(db = pool) {
  return async (req, res) => {
    const playerId = req.user.player_id;

    try {
      if (
        isExplicitlyRankedQuery(req) ||
        (await isPlayerInActiveRankedMatch(db, playerId))
      ) {
        return sendRankedInventoryBlocked(res);
      }

      let languageFilter = null;
      if (req.query?.language !== undefined && req.query.language !== '') {
        try {
          languageFilter = normalizeScriptLanguage(req.query.language, null);
        } catch {
          return res.status(400).json({ error: 'Langage non supporté.' });
        }
      }

      const params = [playerId];
      const conditions = [
        'player_id = $1',
        'match_id IS NULL',
        'is_preset = TRUE',
      ];
      if (languageFilter !== null) {
        params.push(languageFilter);
        conditions.push(`language = $${params.length}`);
      }

      const playerPresetsRes = await db.query(
        `SELECT ${INVENTORY_COLUMNS}
         FROM script
         WHERE ${conditions.join(' AND ')}
         ORDER BY updated_at DESC, script_id DESC`,
        params
      );

      return res.status(200).json({
        system_presets: getSystemPresets({
          className: req.query?.class_name ?? null,
          language: languageFilter,
        }),
        player_presets: playerPresetsRes.rows.map(formatScriptRow),
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur GET /scripts/presets:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la récupération des presets.' });
    }
  };
}

/**
 * Crée un script nommé dans l'inventaire du joueur (#156).
 */
export function createCreateInventoryScriptHandler(db = pool) {
  return async (req, res) => {
    const { name, code_content, class_id, language, is_preset, description } =
      req.body ?? {};

    if (typeof name !== 'string' || !name.trim()) {
      return res
        .status(400)
        .json({ error: 'Le nom du script est obligatoire.' });
    }
    const cleanName = name.trim();
    if (cleanName.length > MAX_SCRIPT_NAME_LENGTH) {
      return res.status(400).json({
        error: `Le nom du script ne doit pas dépasser ${MAX_SCRIPT_NAME_LENGTH} caractères.`,
      });
    }

    if (typeof code_content !== 'string' || !code_content.trim()) {
      return res
        .status(400)
        .json({ error: 'Le contenu du script est obligatoire.' });
    }
    if (code_content.length > MAX_SCRIPT_LENGTH) {
      return res.status(400).json({
        error: `Le script dépasse la taille maximale autorisée (${MAX_SCRIPT_LENGTH} caractères).`,
      });
    }

    const parsedClassId = parseOptionalPositiveInt(class_id);
    if (!parsedClassId.valid) {
      return res.status(400).json({ error: 'Paramètre class_id invalide.' });
    }

    let safeLanguage;
    try {
      safeLanguage = normalizeScriptLanguage(language, DEFAULT_SCRIPT_LANGUAGE);
    } catch {
      return res.status(400).json({ error: 'Langage non supporté.' });
    }

    const cleanDesc =
      typeof description === 'string'
        ? description.trim().slice(0, MAX_SCRIPT_DESC_LENGTH)
        : '';

    try {
      const inserted = await db.query(
        `INSERT INTO script (
           match_id, player_id, class_id, name, language,
           is_preset, description, code_content, round_number, updated_at
         )
         VALUES (NULL, $1, $2, $3, $4, $5, $6, $7, 1, CURRENT_TIMESTAMP)
         RETURNING ${INVENTORY_COLUMNS}`,
        [
          req.user.player_id,
          parsedClassId.value,
          cleanName,
          safeLanguage,
          Boolean(is_preset),
          cleanDesc,
          code_content,
        ]
      );

      return res.status(201).json({
        message: 'Script ajouté à l’inventaire.',
        script: formatScriptRow(inserted.rows[0]),
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /scripts/inventory:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la création du script.' });
    }
  };
}

/**
 * Met à jour un script de l'inventaire du joueur (#156).
 */
export function createUpdateInventoryScriptHandler(db = pool) {
  return async (req, res) => {
    const parsedId = parseOptionalPositiveInt(req.params?.id);
    if (!parsedId.valid || parsedId.value === null) {
      return res.status(400).json({ error: 'Identifiant de script invalide.' });
    }

    const { name, code_content, class_id, language, is_preset, description } =
      req.body ?? {};

    let cleanName = null;
    if (name !== undefined) {
      if (
        typeof name !== 'string' ||
        !name.trim() ||
        name.trim().length > MAX_SCRIPT_NAME_LENGTH
      ) {
        return res.status(400).json({ error: 'Nom de script invalide.' });
      }
      cleanName = name.trim();
    }

    if (code_content !== undefined) {
      if (
        typeof code_content !== 'string' ||
        !code_content.trim() ||
        code_content.length > MAX_SCRIPT_LENGTH
      ) {
        return res.status(400).json({ error: 'Contenu de script invalide.' });
      }
    }

    const parsedClassId = parseOptionalPositiveInt(class_id);
    if (!parsedClassId.valid) {
      return res.status(400).json({ error: 'Paramètre class_id invalide.' });
    }

    let safeLanguage = null;
    if (language !== undefined) {
      try {
        safeLanguage = normalizeScriptLanguage(language, null);
      } catch {
        return res.status(400).json({ error: 'Langage non supporté.' });
      }
    }

    const cleanDesc =
      description === undefined
        ? null
        : typeof description === 'string'
          ? description.trim().slice(0, MAX_SCRIPT_DESC_LENGTH)
          : '';

    const hasPresetFlag = typeof is_preset === 'boolean';

    try {
      const updated = await db.query(
        `UPDATE script
         SET name = COALESCE($1, name),
             code_content = COALESCE($2, code_content),
             class_id = COALESCE($3, class_id),
             language = COALESCE($4, language),
             is_preset = COALESCE($5, is_preset),
             description = COALESCE($6, description),
             updated_at = CURRENT_TIMESTAMP
         WHERE script_id = $7 AND player_id = $8
         RETURNING ${INVENTORY_COLUMNS}`,
        [
          cleanName,
          code_content ?? null,
          parsedClassId.value,
          safeLanguage,
          hasPresetFlag ? is_preset : null,
          cleanDesc,
          parsedId.value,
          req.user.player_id,
        ]
      );

      if (updated.rows.length === 0) {
        return res.status(404).json({ error: 'Script introuvable.' });
      }

      return res.status(200).json({
        message: 'Script mis à jour avec succès.',
        script: formatScriptRow(updated.rows[0]),
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur PUT /scripts/:id:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la mise à jour du script.' });
    }
  };
}

/**
 * Supprime un script appartenant au joueur (#156).
 */
export function createDeleteInventoryScriptHandler(db = pool) {
  return async (req, res) => {
    const parsedId = parseOptionalPositiveInt(req.params?.id);
    if (!parsedId.valid || parsedId.value === null) {
      return res.status(400).json({ error: 'Identifiant de script invalide.' });
    }

    try {
      const deleted = await db.query(
        `DELETE FROM script
         WHERE script_id = $1 AND player_id = $2
         RETURNING script_id`,
        [parsedId.value, req.user.player_id]
      );

      if (deleted.rows.length === 0) {
        return res.status(404).json({ error: 'Script introuvable.' });
      }

      return res.status(200).json({
        message: 'Script supprimé.',
        script_id: deleted.rows[0].script_id,
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur DELETE /scripts/:id:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la suppression du script.' });
    }
  };
}

const router = Router();
router.use(authenticateToken);

router.get('/inventory', createListScriptInventoryHandler());
router.post('/inventory', createCreateInventoryScriptHandler());
router.get('/presets', createGetScriptPresetsHandler());
router.post('/', createSaveScriptHandler());
router.get('/', createGetLatestScriptHandler());
router.get('/:id', createGetScriptByIdHandler());
router.put('/:id', createUpdateInventoryScriptHandler());
router.delete('/:id', createDeleteInventoryScriptHandler());

export default router;
