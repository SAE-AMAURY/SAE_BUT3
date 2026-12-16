-- ==============================================================================
-- Migration 002 : Schéma multi-manches (BO3), ELO et table match_round (#51)
-- Exécution idempotente sans perte de données sur une base existante.
-- ==============================================================================

DO $$
BEGIN
    ALTER TABLE match ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'FINISHED';
    ALTER TABLE match ADD COLUMN IF NOT EXISTS current_round INT NOT NULL DEFAULT 1;
    ALTER TABLE match ADD COLUMN IF NOT EXISTS winner_id INT REFERENCES "user"(player_id) ON DELETE SET NULL;
    ALTER TABLE match ADD COLUMN IF NOT EXISTS p1_class_id INT REFERENCES class(class_id) ON DELETE SET NULL;
    ALTER TABLE match ADD COLUMN IF NOT EXISTS p2_class_id INT REFERENCES class(class_id) ON DELETE SET NULL;
    ALTER TABLE match ADD COLUMN IF NOT EXISTS p1_elo_before INT;
    ALTER TABLE match ADD COLUMN IF NOT EXISTS p2_elo_before INT;
    ALTER TABLE match ADD COLUMN IF NOT EXISTS p1_elo_delta INT NOT NULL DEFAULT 0;
    ALTER TABLE match ADD COLUMN IF NOT EXISTS p2_elo_delta INT NOT NULL DEFAULT 0;
    ALTER TABLE match ADD COLUMN IF NOT EXISTS map_config JSONB NOT NULL DEFAULT '{}'::jsonb;
    ALTER TABLE match ADD COLUMN IF NOT EXISTS finished_at TIMESTAMP;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_match_status'
    ) THEN
        ALTER TABLE match
        ADD CONSTRAINT chk_match_status
        CHECK (status IN ('CODING', 'SIMULATING', 'INTERMISSION', 'FINISHED', 'CANCELLED'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_match_current_round'
    ) THEN
        ALTER TABLE match
        ADD CONSTRAINT chk_match_current_round
        CHECK (current_round BETWEEN 1 AND 3);
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS match_round (
    round_id SERIAL PRIMARY KEY,
    match_id INT NOT NULL REFERENCES match(match_id) ON DELETE CASCADE,
    round_number INT NOT NULL,
    winner_id INT REFERENCES "user"(player_id) ON DELETE SET NULL,
    finish_reason VARCHAR(50) NOT NULL,
    p1_code TEXT NOT NULL,
    p2_code TEXT NOT NULL,
    obstacles JSONB NOT NULL DEFAULT '[]'::jsonb,
    replay_log JSONB NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_match_round_number CHECK (round_number BETWEEN 1 AND 3),
    CONSTRAINT uq_match_round UNIQUE (match_id, round_number)
);

CREATE INDEX IF NOT EXISTS idx_match_status ON match (status);
CREATE INDEX IF NOT EXISTS idx_match_round_match_id ON match_round (match_id);
