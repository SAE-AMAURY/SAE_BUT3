-- ==============================================================================
-- Migration 004 : Versioning moteur (engine_version) sur la table match (#145)
-- Exécution idempotente sans perte de données sur une base existante.
-- ==============================================================================

DO $$
BEGIN
    ALTER TABLE match
    ADD COLUMN IF NOT EXISTS engine_version VARCHAR(20) NOT NULL DEFAULT '1.0.0';
END $$;
