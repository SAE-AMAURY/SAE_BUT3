import crypto from 'node:crypto';

/**
 * Catalogue, inventaire, équipement cosmétique (garantie stricte zéro P2W)
 * et validation serveur des paiements par webhook HMAC-SHA256 + idempotence
 * (Issues #193, #195).
 */
export const COSMETIC_SLOTS = Object.freeze([
  'SKIN',
  'SPELL_FX',
  'KO_FX',
  'EDITOR_THEME',
  'EMOTE_PACK',
  'FRAME',
  'TITLE',
]);

export const FORBIDDEN_GAMEPLAY_KEYS = Object.freeze([
  'hp',
  'maxHp',
  'base_health',
  'damage',
  'base_damage',
  'ap',
  'maxAp',
  'mp',
  'maxMp',
  'range',
  'base_range',
  'cooldown',
  'shield',
  'armor',
  'speed',
  'statBonus',
  'gameplayModifiers',
]);

export const COSMETIC_CATALOG = Object.freeze([
  Object.freeze({
    item_code: 'skin_neon_ronin',
    slot: 'SKIN',
    name: 'Ronin Néon',
    description: 'Apparence purement visuelle cyberpunk.',
    rarity: 'RARE',
    price_cents: 499,
    currency: 'EUR',
  }),
  Object.freeze({
    item_code: 'skin_obsidian_guard',
    slot: 'SKIN',
    name: 'Garde Obsidienne',
    description: 'Texture sombre mate sans impact stats.',
    rarity: 'EPIC',
    price_cents: 699,
    currency: 'EUR',
  }),
  Object.freeze({
    item_code: 'fx_plasma_burst',
    slot: 'SPELL_FX',
    name: 'Éclat Plasma',
    description: 'Particules cyan lors du lancement de sorts.',
    rarity: 'RARE',
    price_cents: 299,
    currency: 'EUR',
  }),
  Object.freeze({
    item_code: 'fx_pixel_shatter',
    slot: 'KO_FX',
    name: 'Fragmentation Pixel',
    description: 'Animation de KO rétro 8-bit.',
    rarity: 'EPIC',
    price_cents: 399,
    currency: 'EUR',
  }),
  Object.freeze({
    item_code: 'theme_synthwave_neon',
    slot: 'EDITOR_THEME',
    name: 'Synthwave Neon',
    description: 'Thème visuel Monaco néon rose/cyan.',
    rarity: 'COMMON',
    price_cents: 199,
    currency: 'EUR',
  }),
  Object.freeze({
    item_code: 'theme_matrix_terminal',
    slot: 'EDITOR_THEME',
    name: 'Matrix Terminal',
    description: 'Thème visuel Monaco phosphore vert.',
    rarity: 'COMMON',
    price_cents: 199,
    currency: 'EUR',
  }),
  Object.freeze({
    item_code: 'frame_holo_gold',
    slot: 'FRAME',
    name: 'Cadre Holo Or',
    description: 'Bordure de profil animée dorée.',
    rarity: 'LEGENDARY',
    price_cents: 599,
    currency: 'EUR',
  }),
  Object.freeze({
    item_code: 'title_architect',
    slot: 'TITLE',
    name: 'Titre : Architecte',
    description: 'Titre affiché sous le pseudo.',
    rarity: 'RARE',
    price_cents: 0,
    currency: 'EUR',
  }),
]);

export function getCosmeticCatalogItem(itemCode) {
  if (typeof itemCode !== 'string') return null;
  const key = itemCode.trim().toLowerCase();
  return COSMETIC_CATALOG.find((i) => i.item_code === key) || null;
}

/**
 * Vérifie formellement qu'un objet cosmétique n'altère aucune statistique de gameplay.
 */
export function assertZeroGameplayImpact(item) {
  if (!item || typeof item !== 'object') {
    throw new Error('Objet cosmétique invalide.');
  }
  const sources = [item, item.metadata || {}];
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue;
    for (const key of FORBIDDEN_GAMEPLAY_KEYS) {
      if (Object.prototype.hasOwnProperty.call(src, key)) {
        throw new Error(
          `Impact gameplay interdit détecté (${key}) sur le cosmétique ${item.item_code ?? 'inconnu'}.`
        );
      }
    }
  }
  return true;
}

/**
 * Équipe un objet cosmétique si et seulement si le joueur le possède.
 */
export async function equipCosmeticItem(db, { playerId, itemCode }) {
  const itemRes = await db.query(
    `SELECT item_code, slot, metadata
     FROM cosmetic_item
     WHERE item_code = $1 AND active = TRUE`,
    [itemCode]
  );
  const item = itemRes.rows?.[0];
  if (!item) {
    return {
      ok: false,
      statusCode: 404,
      error: 'Objet cosmétique introuvable.',
    };
  }
  assertZeroGameplayImpact(item);

  const invRes = await db.query(
    `SELECT item_code
     FROM player_cosmetic_inventory
     WHERE player_id = $1 AND item_code = $2`,
    [playerId, itemCode]
  );
  if (!invRes.rows?.[0]) {
    return {
      ok: false,
      statusCode: 403,
      code: 'NOT_OWNED',
      error: 'Vous ne possédez pas cet objet cosmétique.',
    };
  }

  await db.query(
    `INSERT INTO player_cosmetic_loadout (player_id, slot, item_code, updated_at)
     VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
     ON CONFLICT (player_id, slot) DO UPDATE SET
       item_code = EXCLUDED.item_code,
       updated_at = CURRENT_TIMESTAMP`,
    [playerId, item.slot, item.item_code]
  );

  return {
    ok: true,
    equipped: { slot: item.slot, item_code: item.item_code },
    gameplayImpact: false,
  };
}

/**
 * Calcule une signature HMAC-SHA256 hexadécimale sur la charge utile brute.
 */
export function computeWebhookSignature(rawBody, secret) {
  if (typeof secret !== 'string' || !secret) {
    throw new Error('Secret HMAC de webhook manquant.');
  }
  const payload =
    typeof rawBody === 'string' || Buffer.isBuffer(rawBody)
      ? rawBody
      : JSON.stringify(rawBody ?? {});
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

/**
 * Vérifie une signature HMAC-SHA256 en temps constant (timingSafeEqual).
 */
export function verifyWebhookSignature(rawBody, signatureHeader, secret) {
  if (
    typeof signatureHeader !== 'string' ||
    !signatureHeader.trim() ||
    typeof secret !== 'string' ||
    !secret
  ) {
    return false;
  }
  const provided = signatureHeader.trim().replace(/^sha256=/i, '');
  if (!/^[0-9a-f]{64}$/i.test(provided)) {
    return false;
  }
  const expected = computeWebhookSignature(rawBody, secret);
  const a = Buffer.from(provided, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Traite de manière idempotente un webhook de paiement signé par HMAC-SHA256.
 */
export async function processShopWebhookEvent(
  db,
  { rawBody, signature, secret, event }
) {
  if (!verifyWebhookSignature(rawBody, signature, secret)) {
    return {
      ok: false,
      statusCode: 401,
      code: 'INVALID_WEBHOOK_SIGNATURE',
      error: 'Signature webhook invalide.',
    };
  }

  const eventId =
    typeof event?.id === 'string' && event.id.trim() ? event.id.trim() : null;
  const eventType =
    typeof event?.type === 'string' && event.type.trim()
      ? event.type.trim()
      : null;
  const orderId = Number(event?.order_id ?? event?.data?.order_id);

  if (!eventId || !eventType || !Number.isInteger(orderId) || orderId <= 0) {
    return {
      ok: false,
      statusCode: 400,
      code: 'INVALID_WEBHOOK_PAYLOAD',
      error: 'Payload webhook incomplet.',
    };
  }

  const seenRes = await db.query(
    `SELECT event_id FROM payment_webhook_event WHERE event_id = $1`,
    [eventId]
  );
  if (seenRes.rows?.[0]) {
    return {
      ok: true,
      idempotentDuplicate: true,
      eventId,
      orderId,
    };
  }

  await db.query(
    `INSERT INTO payment_webhook_event (event_id, event_type, payload)
     VALUES ($1, $2, $3::jsonb)`,
    [eventId, eventType, JSON.stringify(event)]
  );

  if (eventType === 'payment.succeeded') {
    const orderRes = await db.query(
      `UPDATE shop_order
       SET status = 'PAID',
           provider_ref = COALESCE($2, provider_ref),
           paid_at = COALESCE(paid_at, CURRENT_TIMESTAMP)
       WHERE order_id = $1
       RETURNING order_id, player_id, item_code, status`,
      [orderId, event?.provider_ref ?? null]
    );
    const order = orderRes.rows?.[0];
    if (!order) {
      return {
        ok: false,
        statusCode: 404,
        error: 'Commande introuvable.',
      };
    }

    await db.query(
      `INSERT INTO player_cosmetic_inventory (player_id, item_code, source)
       VALUES ($1, $2, 'SHOP')
       ON CONFLICT (player_id, item_code) DO NOTHING`,
      [order.player_id, order.item_code]
    );

    return {
      ok: true,
      idempotentDuplicate: false,
      eventId,
      orderId: order.order_id,
      unlockedItem: order.item_code,
      status: 'PAID',
    };
  }

  if (eventType === 'payment.failed') {
    await db.query(
      `UPDATE shop_order SET status = 'FAILED' WHERE order_id = $1`,
      [orderId]
    );
  }

  return {
    ok: true,
    idempotentDuplicate: false,
    eventId,
    orderId,
    status: eventType,
  };
}
