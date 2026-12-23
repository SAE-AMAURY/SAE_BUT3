import { Router } from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { pool } from '../db/pool.js';
import { authenticateToken, JWT_SECRET } from '../middleware/auth.js';
import {
  createAuthSessionService,
  signAccessToken,
} from '../services/authSessionService.js';

const router = Router();
const defaultSessionService = createAuthSessionService({
  db: pool,
  jwtSecret: JWT_SECRET,
});
const MAX_PASSWORD_LENGTH = 128;
const MAX_IDENTIFIER_LENGTH = 255;

// POST /auth/register
router.post('/register', async (req, res) => {
  const { username, email, password } = req.body ?? {};

  if (
    typeof username !== 'string' ||
    typeof email !== 'string' ||
    typeof password !== 'string'
  ) {
    return res.status(400).json({
      error:
        'Nom d’utilisateur, email et mot de passe obligatoires et valides.',
    });
  }

  const cleanUsername = username.trim();
  const cleanEmail = email.trim().toLowerCase();

  if (!cleanUsername || !cleanEmail || !password) {
    return res.status(400).json({
      error: 'Nom d’utilisateur, email et mot de passe obligatoires.',
    });
  }

  const usernameRegex = /^[a-zA-Z0-9_-]{3,30}$/;
  if (!usernameRegex.test(cleanUsername)) {
    return res.status(400).json({
      error:
        'Le nom d’utilisateur doit comporter entre 3 et 30 caractères alphanumériques (tirets autorisés).',
    });
  }

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(cleanEmail)) {
    return res.status(400).json({ error: 'Format d’email invalide.' });
  }

  if (password.length < 6) {
    return res
      .status(400)
      .json({ error: 'Le mot de passe doit comporter au moins 6 caractères.' });
  }

  if (password.length > MAX_PASSWORD_LENGTH) {
    return res.status(400).json({
      error: `Le mot de passe ne doit pas dépasser ${MAX_PASSWORD_LENGTH} caractères.`,
    });
  }

  try {
    // Check if user already exists
    const existing = await pool.query(
      'SELECT player_id FROM "user" WHERE username = $1 OR email = $2',
      [cleanUsername, cleanEmail]
    );
    if (existing.rows.length > 0) {
      return res
        .status(409)
        .json({ error: 'Nom d’utilisateur ou adresse email déjà utilisé.' });
    }

    // Hash password with bcrypt
    const saltRounds = 10;
    const hashedPassword = await bcrypt.hash(password, saltRounds);

    // Insert user with parameterized SQL query
    const insertResult = await pool.query(
      'INSERT INTO "user" (username, email, password, elo_rank) VALUES ($1, $2, $3, 1000) RETURNING player_id, username, email, elo_rank',
      [cleanUsername, cleanEmail, hashedPassword]
    );
    const newUser = insertResult.rows[0];

    // Unlock starting class 'Guerrier' by default
    await pool.query(
      `INSERT INTO player_unlock (player_id, unlocked_class_id)
       SELECT $1, class_id FROM class WHERE name = 'Guerrier'
       ON CONFLICT DO NOTHING`,
      [newUser.player_id]
    );

    // Generate JWT with unique jti
    const token = signAccessToken(newUser, {
      jwtSecret: JWT_SECRET,
      expiresIn: '24h',
    });

    return res.status(201).json({
      message: 'Compte créé avec succès.',
      token,
      user: newUser,
    });
  } catch (error) {
    console.error('Erreur inscription:', error);
    return res
      .status(500)
      .json({ error: 'Erreur interne lors de la création du compte.' });
  }
});

// POST /auth/login
router.post('/login', async (req, res) => {
  const { identifier, password } = req.body ?? {};

  if (
    typeof identifier !== 'string' ||
    typeof password !== 'string' ||
    !identifier.trim() ||
    !password
  ) {
    return res
      .status(400)
      .json({ error: 'Identifiant et mot de passe requis.' });
  }

  const cleanIdentifier = identifier.trim();

  if (
    cleanIdentifier.length > MAX_IDENTIFIER_LENGTH ||
    password.length > MAX_PASSWORD_LENGTH
  ) {
    return res
      .status(400)
      .json({ error: 'Paramètres de connexion invalides.' });
  }

  try {
    // Query user by username or email
    const result = await pool.query(
      'SELECT player_id, username, email, password, elo_rank, is_deleted FROM "user" WHERE username = $1 OR email = $1',
      [cleanIdentifier]
    );

    if (result.rows.length === 0 || result.rows[0].is_deleted) {
      return res.status(401).json({ error: 'Identifiants invalides.' });
    }

    const user = result.rows[0];
    const passwordMatch = await bcrypt.compare(password, user.password);

    if (!passwordMatch) {
      return res.status(401).json({ error: 'Identifiants invalides.' });
    }

    // Generate JWT with unique jti
    const token = signAccessToken(user, {
      jwtSecret: JWT_SECRET,
      expiresIn: '24h',
    });

    return res.json({
      message: 'Connexion réussie.',
      token,
      user: {
        player_id: user.player_id,
        username: user.username,
        email: user.email,
        elo_rank: user.elo_rank,
      },
    });
  } catch (error) {
    console.error('Erreur connexion:', error);
    return res
      .status(500)
      .json({ error: 'Erreur interne lors de la connexion.' });
  }
});

// GET /auth/me (Protected route)
router.get('/me', authenticateToken, async (req, res) => {
  try {
    const userRes = await pool.query(
      'SELECT player_id, username, email, elo_rank, selected_class_id FROM "user" WHERE player_id = $1',
      [req.user.player_id]
    );

    if (userRes.rows.length === 0) {
      return res.status(404).json({ error: 'Utilisateur introuvable.' });
    }

    const user = userRes.rows[0];

    // Fetch unlocked classes
    const classesRes = await pool.query(
      `SELECT c.class_id, c.name, c.base_health, c.base_range, c.base_damage, pu.unlock_date
       FROM player_unlock pu
       JOIN class c ON pu.unlocked_class_id = c.class_id
       WHERE pu.player_id = $1`,
      [user.player_id]
    );

    return res.json({
      user,
      unlocked_classes: classesRes.rows,
    });
  } catch (error) {
    console.error('Erreur profil:', error);
    return res
      .status(500)
      .json({ error: 'Erreur lors de la récupération du profil.' });
  }
});

/**
 * Handler POST /auth/refresh (Issue #170).
 */
export function createRefreshHandler(sessionService = defaultSessionService) {
  return async (req, res) => {
    const { refreshToken } = req.body ?? {};
    if (typeof refreshToken !== 'string' || !refreshToken.trim()) {
      return res.status(400).json({ error: 'refreshToken obligatoire.' });
    }
    try {
      const rotated = await sessionService.rotateRefreshToken(refreshToken);
      if (!rotated) {
        return res
          .status(401)
          .json({ error: 'Refresh token invalide, expiré ou révoqué.' });
      }
      return res.status(200).json(rotated);
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /auth/refresh:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur interne lors du renouvellement de session.' });
    }
  };
}

/**
 * Handler POST /auth/logout (Issue #170).
 */
export function createLogoutHandler(sessionService = defaultSessionService) {
  return async (req, res) => {
    try {
      await sessionService.revokeSession({
        rawRefreshToken: req.body?.refreshToken ?? null,
        decodedAccessToken: req.user ?? null,
      });
      return res.status(200).json({ message: 'Déconnexion effectuée.' });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /auth/logout:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur interne lors de la déconnexion.' });
    }
  };
}

/**
 * Handler POST /auth/logout-all (Issue #170).
 */
export function createLogoutAllHandler(sessionService = defaultSessionService) {
  return async (req, res) => {
    try {
      await sessionService.revokeAllSessions(req.user.player_id);
      return res
        .status(200)
        .json({ message: 'Toutes les sessions ont été révoquées.' });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /auth/logout-all:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur interne lors de la révocation des sessions.' });
    }
  };
}

/**
 * Handler DELETE /auth/account et /api/account (RGPD - Issue #170).
 */
export function createDeleteAccountHandler(
  sessionService = defaultSessionService
) {
  return async (req, res) => {
    try {
      const outcome = await sessionService.anonymizeAccount(req.user.player_id);
      if (!outcome.anonymized) {
        const status = outcome.reason === 'NOT_FOUND' ? 404 : 409;
        return res
          .status(status)
          .json({ error: 'Compte introuvable ou déjà supprimé.' });
      }
      return res.status(200).json({
        message: 'Compte supprimé et données personnelles anonymisées.',
        ...outcome,
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur DELETE /account:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur interne lors de la suppression du compte.' });
    }
  };
}

router.post('/refresh', createRefreshHandler());
router.post('/logout', authenticateToken, createLogoutHandler());
router.post('/logout-all', authenticateToken, createLogoutAllHandler());
router.delete('/account', authenticateToken, createDeleteAccountHandler());

export default router;
