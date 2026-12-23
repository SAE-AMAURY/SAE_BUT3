-- ==============================================================================
-- Migration 007 : Sessions JWT (refresh/révocation) et conformité RGPD (#170)
-- Idempotente : peut être rejouée sans perte de données.
-- ==============================================================================

-- 1. Colonnes de suppression anonymisée et révocation sur "user"
ALTER TABLE "user"
  ADD COLUMN IF NOT EXISTS is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP,
  ADD COLUMN IF NOT EXISTS token_revoked_before TIMESTAMP;

-- 2. Table des refresh tokens (hash SHA-256 uniquement, jamais en clair)
CREATE TABLE IF NOT EXISTS refresh_token (
  token_id SERIAL PRIMARY KEY,
  player_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
  token_hash VARCHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMP NOT NULL,
  revoked_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_refresh_token_player_id
  ON refresh_token (player_id);
CREATE INDEX IF NOT EXISTS idx_refresh_token_expires_at
  ON refresh_token (expires_at);
