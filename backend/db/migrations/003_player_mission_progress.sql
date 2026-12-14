-- ==============================================================================
-- Migration 003 : Progression des missions par joueur et verrouillage de classes (#60)
-- Exécution idempotente sans perte de données sur une base existante.
-- ==============================================================================

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_mission_required_wins_positive'
    ) THEN
        ALTER TABLE mission_progression
        ADD CONSTRAINT chk_mission_required_wins_positive CHECK (required_wins > 0);
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS player_mission_progress (
    player_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    mission_id INT NOT NULL REFERENCES mission_progression(mission_id) ON DELETE CASCADE,
    current_wins INT NOT NULL DEFAULT 0,
    completed BOOLEAN NOT NULL DEFAULT FALSE,
    completed_at TIMESTAMP,
    PRIMARY KEY (player_id, mission_id),
    CONSTRAINT chk_player_mission_wins_non_negative CHECK (current_wins >= 0)
);

CREATE INDEX IF NOT EXISTS idx_player_mission_progress_mission_id
    ON player_mission_progress (mission_id);

INSERT INTO mission_progression (description, required_wins, conditional_class_id) VALUES
('Remporter 3 victoires en duel', 3, NULL),
('Remporter 5 victoires avec la classe Guerrier', 5, (SELECT class_id FROM class WHERE name = 'Guerrier'))
ON CONFLICT (description) DO NOTHING;

UPDATE class
SET required_mission_id = (
    SELECT mission_id FROM mission_progression WHERE description = 'Remporter 3 victoires en duel'
)
WHERE name = 'Tank'
  AND required_mission_id IS NULL;

UPDATE class
SET required_mission_id = (
    SELECT mission_id FROM mission_progression WHERE description = 'Remporter 5 victoires avec la classe Guerrier'
)
WHERE name = 'Sniper'
  AND required_mission_id IS NULL;
