-- ==============================================================================
-- Migration 001 : Contrainte d'unicité idempotente sur mission_progression
-- Garantit l'absence de doublons lors de la réexécution sur une BDD existante (#102)
-- ==============================================================================

DO $$
BEGIN
    DELETE FROM mission_progression mp
    USING mission_progression dup
    WHERE mp.description = dup.description
      AND mp.mission_id > dup.mission_id;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'uq_mission_description'
    ) THEN
        ALTER TABLE mission_progression
        ADD CONSTRAINT uq_mission_description UNIQUE (description);
    END IF;
END $$;
