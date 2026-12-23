import crypto from 'node:crypto';
import { Router } from 'express';
import { pool } from '../db/pool.js';
import { authenticateToken } from '../middleware/auth.js';
import {
  COSMETIC_CATALOG,
  assertZeroGameplayImpact,
  equipCosmeticItem,
  getCosmeticCatalogItem,
  processShopWebhookEvent,
} from '../services/cosmeticsService.js';

function getWebhookSecret() {
  return (
    process.env.SHOP_WEBHOOK_SECRET ||
    (process.env.NODE_ENV !== 'production' ? 'dev-hmac-webhook-key' : '')
  );
}

/**
 * #193 (PUBLIC) : GET /api/cosmetics/catalog
 */
export function createGetCosmeticsCatalogHandler(db = pool) {
  return async (req, res) => {
    try {
      const result = await db.query(
        `SELECT item_code, slot, name, description, rarity, price_cents, currency, metadata
         FROM cosmetic_item
         WHERE active = TRUE
         ORDER BY slot ASC, price_cents ASC`
      );
      const items =
        Array.isArray(result.rows) && result.rows.length > 0
          ? result.rows
          : COSMETIC_CATALOG;
      for (const item of items) {
        assertZeroGameplayImpact(item);
      }
      return res.status(200).json({
        gameplayImpact: false,
        items,
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur GET /api/cosmetics/catalog:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la récupération du catalogue.' });
    }
  };
}

/**
 * #193 : GET /api/cosmetics/inventory
 */
export function createGetCosmeticInventoryHandler(db = pool) {
  return async (req, res) => {
    const playerId = Number(req.user.player_id);
    try {
      const [invRes, loadoutRes] = await Promise.all([
        db.query(
          `SELECT ci.item_code, ci.slot, ci.name, ci.rarity, pci.source, pci.acquired_at
           FROM player_cosmetic_inventory pci
           INNER JOIN cosmetic_item ci ON ci.item_code = pci.item_code
           WHERE pci.player_id = $1
           ORDER BY pci.acquired_at DESC`,
          [playerId]
        ),
        db.query(
          `SELECT slot, item_code, updated_at
           FROM player_cosmetic_loadout
           WHERE player_id = $1`,
          [playerId]
        ),
      ]);
      return res.status(200).json({
        gameplayImpact: false,
        inventory: invRes.rows || [],
        equipped: loadoutRes.rows || [],
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur GET /api/cosmetics/inventory:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la récupération de l’inventaire.' });
    }
  };
}

/**
 * #193 : POST /api/cosmetics/equip
 */
export function createEquipCosmeticHandler(db = pool) {
  return async (req, res) => {
    const itemCode =
      typeof req.body?.item_code === 'string' ? req.body.item_code.trim() : '';
    if (!itemCode) {
      return res.status(400).json({ error: 'item_code obligatoire.' });
    }
    try {
      const result = await equipCosmeticItem(db, {
        playerId: Number(req.user.player_id),
        itemCode,
      });
      if (!result.ok) {
        return res.status(result.statusCode).json({
          error: result.error,
          ...(result.code ? { code: result.code } : {}),
        });
      }
      return res.status(200).json(result);
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/cosmetics/equip:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de l’équipement cosmétique.' });
    }
  };
}

/**
 * #195 : POST /api/shop/checkout
 * Le prix est TOUJOURS lu côté serveur (le client ne peut jamais envoyer un montant).
 */
export function createShopCheckoutHandler(db = pool) {
  return async (req, res) => {
    const itemCode =
      typeof req.body?.item_code === 'string' ? req.body.item_code.trim() : '';
    if (!itemCode) {
      return res.status(400).json({ error: 'item_code obligatoire.' });
    }
    const playerId = Number(req.user.player_id);
    const idempotencyKey =
      typeof req.headers?.['idempotency-key'] === 'string' &&
      req.headers['idempotency-key'].trim()
        ? req.headers['idempotency-key'].trim().slice(0, 120)
        : typeof req.body?.idempotency_key === 'string' &&
            req.body.idempotency_key.trim()
          ? req.body.idempotency_key.trim().slice(0, 120)
          : `ord_${crypto.randomBytes(8).toString('hex')}`;

    try {
      const itemRes = await db.query(
        `SELECT item_code, price_cents, currency, active
         FROM cosmetic_item
         WHERE item_code = $1`,
        [itemCode]
      );
      const item = itemRes.rows?.[0] ?? getCosmeticCatalogItem(itemCode);
      if (!item || item.active === false) {
        return res.status(404).json({ error: 'Article introuvable.' });
      }
      assertZeroGameplayImpact(item);

      const orderRes = await db.query(
        `INSERT INTO shop_order (player_id, item_code, amount_cents, currency, status, idempotency_key)
         VALUES ($1, $2, $3, $4, 'PENDING', $5)
         ON CONFLICT (idempotency_key) DO UPDATE SET
           item_code = shop_order.item_code
         RETURNING order_id, player_id, item_code, amount_cents, currency, status, idempotency_key`,
        [
          playerId,
          item.item_code,
          Number(item.price_cents),
          item.currency || 'EUR',
          idempotencyKey,
        ]
      );

      return res.status(201).json({
        order: orderRes.rows?.[0],
        priceVerifiedServerSide: true,
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/shop/checkout:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la création de la commande.' });
    }
  };
}

/**
 * #195 (HMAC-SHA256) : POST /api/shop/webhook
 */
export function createShopWebhookHandler(
  db = pool,
  { secretProvider = getWebhookSecret } = {}
) {
  return async (req, res) => {
    const signature =
      req.headers?.['x-codearena-signature'] ??
      req.headers?.['x-webhook-signature'] ??
      '';
    const rawBody =
      typeof req.rawBody === 'string' || Buffer.isBuffer(req.rawBody)
        ? req.rawBody
        : JSON.stringify(req.body ?? {});

    try {
      const outcome = await processShopWebhookEvent(db, {
        rawBody,
        signature,
        secret: secretProvider(),
        event: req.body,
      });
      if (!outcome.ok) {
        return res.status(outcome.statusCode).json({
          error: outcome.error,
          ...(outcome.code ? { code: outcome.code } : {}),
        });
      }
      return res.status(200).json(outcome);
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/shop/webhook:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors du traitement du webhook.' });
    }
  };
}

const router = Router();

router.get('/cosmetics/catalog', createGetCosmeticsCatalogHandler());
router.get(
  '/cosmetics/inventory',
  authenticateToken,
  createGetCosmeticInventoryHandler()
);
router.post(
  '/cosmetics/equip',
  authenticateToken,
  createEquipCosmeticHandler()
);
router.post('/shop/checkout', authenticateToken, createShopCheckoutHandler());
router.post('/shop/webhook', createShopWebhookHandler());

export default router;
