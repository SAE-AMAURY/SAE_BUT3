import jwt from 'jsonwebtoken';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { isTokenRevoked } from '../services/authSessionService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const DEFAULT_DEV_JWT_SECRET = 'codearena_dev_secret_key_change_in_production';
const INSECURE_JWT_SECRETS = new Set([
  DEFAULT_DEV_JWT_SECRET,
  'codearena_super_secret_jwt_key_a_changer_en_production',
]);
const MIN_PROD_JWT_SECRET_LENGTH = 32;

/**
 * Valide et résout le secret JWT en refusant les secrets faibles ou par défaut en production.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function resolveJwtSecret(env = process.env) {
  const rawSecret =
    typeof env.JWT_SECRET === 'string' ? env.JWT_SECRET.trim() : '';

  if (env.NODE_ENV === 'production') {
    if (
      !rawSecret ||
      rawSecret.length < MIN_PROD_JWT_SECRET_LENGTH ||
      INSECURE_JWT_SECRETS.has(rawSecret)
    ) {
      throw new Error(
        `JWT_SECRET invalide pour la production : définissez un secret aléatoire d'au moins ${MIN_PROD_JWT_SECRET_LENGTH} caractères.`
      );
    }
    return rawSecret;
  }

  return rawSecret || DEFAULT_DEV_JWT_SECRET;
}

const JWT_SECRET = resolveJwtSecret();

export function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token =
    authHeader && authHeader.startsWith('Bearer ')
      ? authHeader.split(' ')[1]
      : null;

  if (!token) {
    return res
      .status(401)
      .json({ error: 'Accès non autorisé : Token manquant' });
  }

  jwt.verify(token, JWT_SECRET, (err, decoded) => {
    if (err) {
      return res
        .status(403)
        .json({ error: 'Accès interdit : Token invalide ou expiré' });
    }
    if (isTokenRevoked(decoded)) {
      return res.status(403).json({ error: 'Accès interdit : Token révoqué' });
    }
    req.user = decoded;
    next();
  });
}

export function optionalAuthenticateToken(req, res, next) {
  const authHeader = req.headers?.['authorization'];
  const token =
    authHeader && authHeader.startsWith('Bearer ')
      ? authHeader.split(' ')[1]
      : null;

  if (!token) {
    req.user = null;
    return next();
  }

  jwt.verify(token, JWT_SECRET, (err, decoded) => {
    req.user = err || isTokenRevoked(decoded) ? null : decoded;
    return next();
  });
}

export { JWT_SECRET };
