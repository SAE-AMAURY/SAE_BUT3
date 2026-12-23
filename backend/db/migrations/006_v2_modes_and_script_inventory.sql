-- ==============================================================================
-- Migration 006 : Modes de partie (OFFLINE / CASUAL / RANKED)
-- et inventaire de scripts nommés par classe (Issues #154 & #156)
-- Idempotente : peut être rejouée sans perte de données.
-- ==============================================================================

-- 1. Table MATCH : mode de partie (#154)
ALTER TABLE match
  ADD COLUMN IF NOT EXISTS mode VARCHAR(20) NOT NULL DEFAULT 'RANKED';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_match_mode'
  ) THEN
    ALTER TABLE match
      ADD CONSTRAINT chk_match_mode
      CHECK (mode IN ('OFFLINE', 'CASUAL', 'RANKED'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_match_mode ON match (mode);

-- 2. Table SCRIPT : inventaire nommé, langage et presets (#156)
ALTER TABLE script
  ADD COLUMN IF NOT EXISTS name VARCHAR(100) NOT NULL DEFAULT 'Brouillon',
  ADD COLUMN IF NOT EXISTS language VARCHAR(32) NOT NULL DEFAULT 'python',
  ADD COLUMN IF NOT EXISTS is_preset BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_script_language'
  ) THEN
    ALTER TABLE script
      ADD CONSTRAINT chk_script_language
      CHECK (language IN ('python', 'javascript'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_script_player_class
  ON script (player_id, class_id);
