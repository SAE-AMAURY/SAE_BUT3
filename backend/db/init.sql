-- ==============================================================================
-- CodeArena Database Initialization Script
-- ==============================================================================

-- 1. Table: USER
CREATE TABLE IF NOT EXISTS "user" (
    player_id SERIAL PRIMARY KEY,
    username VARCHAR(50) NOT NULL UNIQUE,
    email VARCHAR(255) NOT NULL UNIQUE,
    password VARCHAR(255) NOT NULL,
    elo_rank INT NOT NULL DEFAULT 1000,
    selected_class_id INT,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    deleted_at TIMESTAMP,
    token_revoked_before TIMESTAMP
);

-- 1b. Table: REFRESH_TOKEN (Sessions JWT & révocation - Issue #170)
CREATE TABLE IF NOT EXISTS refresh_token (
    token_id SERIAL PRIMARY KEY,
    player_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    expires_at TIMESTAMP NOT NULL,
    revoked_at TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_refresh_token_player_id ON refresh_token (player_id);
CREATE INDEX IF NOT EXISTS idx_refresh_token_expires_at ON refresh_token (expires_at);

-- 2. Table: CLASS (sans clé étrangère requise initialement pour éviter la dépendance circulaire)
CREATE TABLE IF NOT EXISTS class (
    class_id SERIAL PRIMARY KEY,
    name VARCHAR(50) NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    base_health INT NOT NULL,
    base_range INT NOT NULL,
    base_damage INT NOT NULL,
    base_action_points INT NOT NULL DEFAULT 3,
    base_movement_points INT NOT NULL DEFAULT 3,
    role VARCHAR(50) NOT NULL DEFAULT '',
    icon VARCHAR(80) NOT NULL DEFAULT '',
    spells JSONB NOT NULL DEFAULT '[]'::jsonb,
    available_functions JSONB NOT NULL DEFAULT '[]'::jsonb,
    required_mission_id INT,
    CONSTRAINT uq_class_name UNIQUE (name),
    CONSTRAINT chk_class_stats_positive CHECK (
        base_health > 0
        AND base_range > 0
        AND base_damage > 0
        AND base_action_points > 0
    )
);

-- 2b. Évolution idempotente de la table CLASS (Issue #27)
DO $$
BEGIN
    ALTER TABLE class ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';
    ALTER TABLE class ADD COLUMN IF NOT EXISTS base_action_points INT NOT NULL DEFAULT 3;
    ALTER TABLE class ADD COLUMN IF NOT EXISTS base_movement_points INT NOT NULL DEFAULT 3;
    ALTER TABLE class ADD COLUMN IF NOT EXISTS role VARCHAR(50) NOT NULL DEFAULT '';
    ALTER TABLE class ADD COLUMN IF NOT EXISTS icon VARCHAR(80) NOT NULL DEFAULT '';
    ALTER TABLE class ADD COLUMN IF NOT EXISTS spells JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE class ADD COLUMN IF NOT EXISTS available_functions JSONB NOT NULL DEFAULT '[]'::jsonb;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'class'::regclass AND contype = 'u'
    ) THEN
        ALTER TABLE class ADD CONSTRAINT uq_class_name UNIQUE (name);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_class_stats_positive'
    ) THEN
        ALTER TABLE class
        ADD CONSTRAINT chk_class_stats_positive
        CHECK (
            base_health > 0
            AND base_range > 0
            AND base_damage > 0
            AND base_action_points > 0
        );
    END IF;

    ALTER TABLE "user" ADD COLUMN IF NOT EXISTS selected_class_id INT;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fk_user_selected_class'
    ) THEN
        ALTER TABLE "user"
        ADD CONSTRAINT fk_user_selected_class
        FOREIGN KEY (selected_class_id) REFERENCES class(class_id) ON DELETE SET NULL;
    END IF;
END $$;

-- 3. Table: MISSION_PROGRESSION
CREATE TABLE IF NOT EXISTS mission_progression (
    mission_id SERIAL PRIMARY KEY,
    description TEXT NOT NULL,
    required_wins INT NOT NULL,
    conditional_class_id INT REFERENCES class(class_id) ON DELETE SET NULL,
    CONSTRAINT uq_mission_description UNIQUE (description),
    CONSTRAINT chk_mission_required_wins_positive CHECK (required_wins > 0)
);

-- 3b. Évolution idempotente de la table MISSION_PROGRESSION (Issues #60 & #102)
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

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_mission_required_wins_positive'
    ) THEN
        ALTER TABLE mission_progression
        ADD CONSTRAINT chk_mission_required_wins_positive CHECK (required_wins > 0);
    END IF;
END $$;

-- 4. Contrainte clé étrangère vers MISSION_PROGRESSION
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fk_class_mission'
    ) THEN
        ALTER TABLE class
        ADD CONSTRAINT fk_class_mission
        FOREIGN KEY (required_mission_id) REFERENCES mission_progression(mission_id) ON DELETE SET NULL;
    END IF;
END $$;

-- 5. Table: PLAYER_UNLOCK (Association utilisateurs / classes débloquées)
CREATE TABLE IF NOT EXISTS player_unlock (
    player_id INT REFERENCES "user"(player_id) ON DELETE CASCADE,
    unlocked_class_id INT REFERENCES class(class_id) ON DELETE CASCADE,
    unlock_date TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (player_id, unlocked_class_id)
);

-- 5b. Table: PLAYER_MISSION_PROGRESS (Suivi de progression des missions par joueur - Issue #60)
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

-- 6. Table: MATCH
CREATE TABLE IF NOT EXISTS match (
    match_id SERIAL PRIMARY KEY,
    player_1_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    player_2_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    score_p1 INT NOT NULL DEFAULT 0,
    score_p2 INT NOT NULL DEFAULT 0,
    status VARCHAR(20) NOT NULL DEFAULT 'FINISHED',
    current_round INT NOT NULL DEFAULT 1,
    winner_id INT REFERENCES "user"(player_id) ON DELETE SET NULL,
    p1_class_id INT REFERENCES class(class_id) ON DELETE SET NULL,
    p2_class_id INT REFERENCES class(class_id) ON DELETE SET NULL,
    p1_elo_before INT,
    p2_elo_before INT,
    p1_elo_delta INT NOT NULL DEFAULT 0,
    p2_elo_delta INT NOT NULL DEFAULT 0,
    map_config JSONB NOT NULL DEFAULT '{}'::jsonb,
    engine_version VARCHAR(20) NOT NULL DEFAULT '1.0.0',
    mode VARCHAR(20) NOT NULL DEFAULT 'RANKED',
    p1_loadout JSONB NOT NULL DEFAULT '[]'::jsonb,
    p2_loadout JSONB NOT NULL DEFAULT '[]'::jsonb,
    match_date TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    finished_at TIMESTAMP,
    CONSTRAINT chk_match_status CHECK (
        status IN ('LOADOUT', 'CODING', 'SIMULATING', 'INTERMISSION', 'FINISHED', 'CANCELLED')
    ),
    CONSTRAINT chk_match_mode CHECK (
        mode IN ('OFFLINE', 'CASUAL', 'RANKED')
    ),
    CONSTRAINT chk_match_current_round CHECK (current_round BETWEEN 1 AND 3)
);

-- 6b. Évolution idempotente de la table MATCH (Issue #51)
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
    ALTER TABLE match ADD COLUMN IF NOT EXISTS engine_version VARCHAR(20) NOT NULL DEFAULT '1.0.0';
    ALTER TABLE match ADD COLUMN IF NOT EXISTS mode VARCHAR(20) NOT NULL DEFAULT 'RANKED';
    ALTER TABLE match ADD COLUMN IF NOT EXISTS p1_loadout JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE match ADD COLUMN IF NOT EXISTS p2_loadout JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE match ADD COLUMN IF NOT EXISTS finished_at TIMESTAMP;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_match_status'
    ) THEN
        ALTER TABLE match
        ADD CONSTRAINT chk_match_status
        CHECK (status IN ('LOADOUT', 'CODING', 'SIMULATING', 'INTERMISSION', 'FINISHED', 'CANCELLED'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_match_mode'
    ) THEN
        ALTER TABLE match
        ADD CONSTRAINT chk_match_mode
        CHECK (mode IN ('OFFLINE', 'CASUAL', 'RANKED'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_match_current_round'
    ) THEN
        ALTER TABLE match
        ADD CONSTRAINT chk_match_current_round
        CHECK (current_round BETWEEN 1 AND 3);
    END IF;
END $$;

-- 6c. Table: MATCH_ROUND (Manches et replays JSONB - Issue #51)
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
CREATE INDEX IF NOT EXISTS idx_match_mode ON match (mode);
CREATE INDEX IF NOT EXISTS idx_match_round_match_id ON match_round (match_id);

-- 7. Table: SCRIPT
CREATE TABLE IF NOT EXISTS script (
    script_id SERIAL PRIMARY KEY,
    match_id INT REFERENCES match(match_id) ON DELETE CASCADE,
    player_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    class_id INT REFERENCES class(class_id) ON DELETE SET NULL,
    name VARCHAR(100) NOT NULL DEFAULT 'Brouillon',
    language VARCHAR(32) NOT NULL DEFAULT 'python',
    is_preset BOOLEAN NOT NULL DEFAULT FALSE,
    description TEXT NOT NULL DEFAULT '',
    code_content TEXT NOT NULL,
    round_number INT NOT NULL DEFAULT 1,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_round CHECK (round_number > 0),
    CONSTRAINT chk_script_language CHECK (language IN ('python', 'javascript'))
);

-- 7b. Évolution idempotente de la table SCRIPT (Issues #22, #23 & #156)
DO $$
BEGIN
    ALTER TABLE script ALTER COLUMN match_id DROP NOT NULL;
    ALTER TABLE script ALTER COLUMN class_id DROP NOT NULL;
    ALTER TABLE script ALTER COLUMN round_number SET DEFAULT 1;
    ALTER TABLE script ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP;
    ALTER TABLE script ADD COLUMN IF NOT EXISTS name VARCHAR(100) NOT NULL DEFAULT 'Brouillon';
    ALTER TABLE script ADD COLUMN IF NOT EXISTS language VARCHAR(32) NOT NULL DEFAULT 'python';
    ALTER TABLE script ADD COLUMN IF NOT EXISTS is_preset BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE script ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_script_language'
    ) THEN
        ALTER TABLE script
        ADD CONSTRAINT chk_script_language
        CHECK (language IN ('python', 'javascript'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_script_player_class ON script (player_id, class_id);

-- 8. Tables Pédagogie & Solo v2 (Issues #171, #174, #178, #180)
CREATE TABLE IF NOT EXISTS player_tutorial_progress (
    player_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    level_id VARCHAR(64) NOT NULL,
    completed BOOLEAN NOT NULL DEFAULT FALSE,
    best_rounds INT,
    submitted_code TEXT,
    completed_at TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (player_id, level_id)
);

CREATE TABLE IF NOT EXISTS player_boss_progress (
    player_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    boss_id VARCHAR(64) NOT NULL,
    defeated BOOLEAN NOT NULL DEFAULT FALSE,
    attempts INT NOT NULL DEFAULT 0,
    best_rounds INT,
    defeated_at TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (player_id, boss_id)
);

CREATE TABLE IF NOT EXISTS player_badge (
    player_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    badge_code VARCHAR(64) NOT NULL,
    label VARCHAR(120) NOT NULL,
    earned_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (player_id, badge_code)
);

CREATE TABLE IF NOT EXISTS player_daily_puzzle_attempt (
    player_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    puzzle_date DATE NOT NULL,
    puzzle_id VARCHAR(64) NOT NULL,
    solved BOOLEAN NOT NULL DEFAULT FALSE,
    rounds_used INT,
    line_count INT,
    solved_at TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (player_id, puzzle_date)
);

CREATE TABLE IF NOT EXISTS player_puzzle_streak (
    player_id INT PRIMARY KEY REFERENCES "user"(player_id) ON DELETE CASCADE,
    current_streak INT NOT NULL DEFAULT 0,
    best_streak INT NOT NULL DEFAULT 0,
    last_solved_date DATE,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ==============================================================================
-- Seed Data (Jeu de données de test - Issue #8)
-- ==============================================================================

-- Classes initiales (Issue #27)
INSERT INTO class (
    name,
    description,
    base_health,
    base_range,
    base_damage,
    base_action_points,
    available_functions,
    required_mission_id
) VALUES
(
    'Guerrier',
    'Combattant polyvalent spécialisé dans le corps à corps et les assauts rapides.',
    100,
    1,
    25,
    3,
    '[{"name":"move","signature":"move(direction)","ap_cost":1,"description":"Déplace le bot sur une case adjacente."},{"name":"attack","signature":"attack(target)","ap_cost":2,"description":"Attaque une cible ennemie à portée."},{"name":"scan","signature":"scan()","ap_cost":0,"description":"Analyse la grille pour repérer ennemis et obstacles."},{"name":"wait","signature":"wait()","ap_cost":0,"description":"Passe le tour sans agir."},{"name":"charge","signature":"charge(direction)","ap_cost":3,"description":"Fonce vers un ennemi proche et inflige des dégâts renforcés."}]'::jsonb,
    NULL
),
(
    'Tank',
    'Unité lourdement blindée conçue pour encaisser les dégâts et contrôler la zone.',
    160,
    1,
    15,
    2,
    '[{"name":"move","signature":"move(direction)","ap_cost":1,"description":"Déplace le bot sur une case adjacente."},{"name":"attack","signature":"attack(target)","ap_cost":2,"description":"Attaque une cible ennemie à portée."},{"name":"scan","signature":"scan()","ap_cost":0,"description":"Analyse la grille pour repérer ennemis et obstacles."},{"name":"wait","signature":"wait()","ap_cost":0,"description":"Passe le tour sans agir."},{"name":"shield","signature":"shield()","ap_cost":2,"description":"Active un bouclier réduisant les dégâts reçus au tour suivant."}]'::jsonb,
    NULL
),
(
    'Sniper',
    'Tireur de précision à très longue portée doté de dégâts élevés mais fragile.',
    70,
    4,
    35,
    3,
    '[{"name":"move","signature":"move(direction)","ap_cost":1,"description":"Déplace le bot sur une case adjacente."},{"name":"attack","signature":"attack(target)","ap_cost":2,"description":"Attaque une cible ennemie à portée."},{"name":"scan","signature":"scan()","ap_cost":0,"description":"Analyse la grille pour repérer ennemis et obstacles."},{"name":"wait","signature":"wait()","ap_cost":0,"description":"Passe le tour sans agir."},{"name":"snipe","signature":"snipe(target)","ap_cost":3,"description":"Tir de précision à portée maximale infligeant de lourds dégâts."}]'::jsonb,
    NULL
)
ON CONFLICT (name) DO UPDATE SET
    description = EXCLUDED.description,
    base_health = EXCLUDED.base_health,
    base_range = EXCLUDED.base_range,
    base_damage = EXCLUDED.base_damage,
    base_action_points = EXCLUDED.base_action_points,
    available_functions = EXCLUDED.available_functions;

-- Missions initiales
INSERT INTO mission_progression (description, required_wins, conditional_class_id) VALUES
('Remporter 3 victoires en duel', 3, NULL),
('Remporter 5 victoires avec la classe Guerrier', 5, (SELECT class_id FROM class WHERE name = 'Guerrier'))
ON CONFLICT (description) DO NOTHING;

-- Verrouillage des classes débloquables via mission (Issue #60)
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

-- Utilisateur de test initial (Mot de passe: password123, hash bcrypt)
INSERT INTO "user" (username, email, password, elo_rank) VALUES
('testplayer', 'test@codearena.local', '$2b$10$PjB5K4g6v5g7k4.sZ3HbeevhKkJ8qI1l2bM3R9v4.K3HjOQ8bX7vL', 1000)
ON CONFLICT (username) DO NOTHING;

-- Déblocage de la classe Guerrier par défaut pour l'utilisateur test
INSERT INTO player_unlock (player_id, unlocked_class_id)
SELECT u.player_id, c.class_id
FROM "user" u, class c
WHERE u.username = 'testplayer' AND c.name = 'Guerrier'
ON CONFLICT DO NOTHING;

-- 9. Tables Anti-triche S6 (Issues #184, #185)
CREATE TABLE IF NOT EXISTS match_edit_telemetry (
    telemetry_id SERIAL PRIMARY KEY,
    match_id INT REFERENCES match(match_id) ON DELETE SET NULL,
    player_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    round_number INT NOT NULL DEFAULT 1,
    mode VARCHAR(20) NOT NULL DEFAULT 'RANKED',
    keystroke_count INT NOT NULL DEFAULT 0,
    backspace_count INT NOT NULL DEFAULT 0,
    paste_attempts INT NOT NULL DEFAULT 0,
    burst_insert_events INT NOT NULL DEFAULT 0,
    max_burst_chars INT NOT NULL DEFAULT 0,
    blur_count INT NOT NULL DEFAULT 0,
    blur_total_ms INT NOT NULL DEFAULT 0,
    edit_duration_ms INT NOT NULL DEFAULT 0,
    final_code_length INT NOT NULL DEFAULT 0,
    suspicion_score INT NOT NULL DEFAULT 0,
    signals JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_telemetry_mode CHECK (mode IN ('OFFLINE', 'CASUAL', 'RANKED')),
    CONSTRAINT chk_telemetry_score CHECK (suspicion_score BETWEEN 0 AND 100)
);

CREATE TABLE IF NOT EXISTS anticheat_review_queue (
    review_id SERIAL PRIMARY KEY,
    player_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    match_id INT REFERENCES match(match_id) ON DELETE SET NULL,
    source_type VARCHAR(30) NOT NULL,
    suspicion_score INT NOT NULL,
    severity VARCHAR(16) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    signals JSONB NOT NULL DEFAULT '[]'::jsonb,
    reviewer_note TEXT,
    reviewed_by INT REFERENCES "user"(player_id) ON DELETE SET NULL,
    auto_banned BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    reviewed_at TIMESTAMP,
    CONSTRAINT chk_review_source_type CHECK (source_type IN ('EDIT_TELEMETRY', 'AST_PLAGIARISM', 'COMBINED')),
    CONSTRAINT chk_review_score CHECK (suspicion_score BETWEEN 0 AND 100),
    CONSTRAINT chk_review_severity CHECK (severity IN ('LOW', 'MEDIUM', 'HIGH')),
    CONSTRAINT chk_review_status CHECK (status IN ('PENDING', 'IN_REVIEW', 'DISMISSED', 'CONFIRMED'))
);

CREATE TABLE IF NOT EXISTS submission_ast_fingerprint (
    fingerprint_id SERIAL PRIMARY KEY,
    match_id INT REFERENCES match(match_id) ON DELETE SET NULL,
    player_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    round_number INT NOT NULL DEFAULT 1,
    mode VARCHAR(20) NOT NULL DEFAULT 'RANKED',
    ast_hash VARCHAR(64) NOT NULL,
    node_count INT NOT NULL DEFAULT 0,
    normalized_tokens JSONB NOT NULL DEFAULT '[]'::jsonb,
    shingles JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_ast_fp_mode CHECK (mode IN ('OFFLINE', 'CASUAL', 'RANKED'))
);

CREATE INDEX IF NOT EXISTS idx_telemetry_player_match
    ON match_edit_telemetry (player_id, match_id);

CREATE INDEX IF NOT EXISTS idx_review_queue_status_score
    ON anticheat_review_queue (status, suspicion_score DESC);

CREATE INDEX IF NOT EXISTS idx_ast_fp_hash
    ON submission_ast_fingerprint (ast_hash);

CREATE INDEX IF NOT EXISTS idx_ast_fp_player_match
    ON submission_ast_fingerprint (player_id, match_id);

-- 10. Rétention 3 paliers, favoris épinglés & Social (Issues #186-#191)
DO $$
BEGIN
    ALTER TABLE match_round ALTER COLUMN replay_log DROP NOT NULL;
    ALTER TABLE match_round ADD COLUMN IF NOT EXISTS replay_purged_at TIMESTAMP;
    ALTER TABLE match_round ALTER COLUMN replay_log SET STORAGE EXTENDED;
END $$;

CREATE INDEX IF NOT EXISTS idx_match_finished_at
    ON match (finished_at DESC);

CREATE INDEX IF NOT EXISTS idx_match_round_unpurged
    ON match_round (match_id)
    WHERE replay_log IS NOT NULL;

CREATE TABLE IF NOT EXISTS pinned_match (
    player_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    match_id INT NOT NULL REFERENCES match(match_id) ON DELETE CASCADE,
    label VARCHAR(100) NOT NULL DEFAULT '',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (player_id, match_id)
);

CREATE INDEX IF NOT EXISTS idx_pinned_match_match_id
    ON pinned_match (match_id);

CREATE TABLE IF NOT EXISTS friendship (
    friendship_id SERIAL PRIMARY KEY,
    requester_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    addressee_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_friendship_not_self CHECK (requester_id <> addressee_id),
    CONSTRAINT chk_friendship_status CHECK (status IN ('PENDING', 'ACCEPTED', 'BLOCKED')),
    CONSTRAINT uq_friendship_pair UNIQUE (requester_id, addressee_id)
);

CREATE INDEX IF NOT EXISTS idx_friendship_addressee
    ON friendship (addressee_id, status);

CREATE TABLE IF NOT EXISTS friend_challenge (
    challenge_id SERIAL PRIMARY KEY,
    challenger_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    opponent_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    mode VARCHAR(20) NOT NULL DEFAULT 'CASUAL',
    map_config JSONB NOT NULL DEFAULT '{}'::jsonb,
    modifiers JSONB NOT NULL DEFAULT '{}'::jsonb,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    parent_match_id INT REFERENCES match(match_id) ON DELETE SET NULL,
    match_id INT REFERENCES match(match_id) ON DELETE SET NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    responded_at TIMESTAMP,
    CONSTRAINT chk_challenge_not_self CHECK (challenger_id <> opponent_id),
    CONSTRAINT chk_challenge_mode CHECK (mode IN ('OFFLINE', 'CASUAL')),
    CONSTRAINT chk_challenge_status CHECK (status IN ('PENDING', 'ACCEPTED', 'DECLINED', 'CANCELLED', 'COMPLETED'))
);

CREATE INDEX IF NOT EXISTS idx_friend_challenge_opponent
    ON friend_challenge (opponent_id, status);

CREATE TABLE IF NOT EXISTS club (
    club_id SERIAL PRIMARY KEY,
    name VARCHAR(80) NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    invite_code VARCHAR(24) NOT NULL UNIQUE,
    owner_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS club_member (
    club_id INT NOT NULL REFERENCES club(club_id) ON DELETE CASCADE,
    player_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    role VARCHAR(20) NOT NULL DEFAULT 'MEMBER',
    joined_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (club_id, player_id),
    CONSTRAINT chk_club_member_role CHECK (role IN ('OWNER', 'ADMIN', 'MEMBER'))
);

CREATE TABLE IF NOT EXISTS tournament (
    tournament_id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    club_id INT REFERENCES club(club_id) ON DELETE SET NULL,
    creator_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    bracket_size INT NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'OPEN',
    bracket JSONB NOT NULL DEFAULT '{}'::jsonb,
    winner_id INT REFERENCES "user"(player_id) ON DELETE SET NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    started_at TIMESTAMP,
    finished_at TIMESTAMP,
    CONSTRAINT chk_tournament_size CHECK (bracket_size IN (4, 8, 16)),
    CONSTRAINT chk_tournament_status CHECK (status IN ('OPEN', 'IN_PROGRESS', 'FINISHED', 'CANCELLED'))
);

CREATE TABLE IF NOT EXISTS tournament_participant (
    tournament_id INT NOT NULL REFERENCES tournament(tournament_id) ON DELETE CASCADE,
    player_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    seed INT,
    joined_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (tournament_id, player_id)
);

-- 11. Cosmétiques zéro P2W, Boutique HMAC & Classes Privées B2B (Issues #193, #195, #196)
CREATE TABLE IF NOT EXISTS cosmetic_item (
    item_code VARCHAR(64) PRIMARY KEY,
    slot VARCHAR(32) NOT NULL,
    name VARCHAR(100) NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    rarity VARCHAR(20) NOT NULL DEFAULT 'COMMON',
    price_cents INT NOT NULL DEFAULT 0,
    currency VARCHAR(3) NOT NULL DEFAULT 'EUR',
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_cosmetic_slot CHECK (slot IN ('SKIN', 'SPELL_FX', 'KO_FX', 'EDITOR_THEME', 'EMOTE_PACK', 'FRAME', 'TITLE')),
    CONSTRAINT chk_cosmetic_rarity CHECK (rarity IN ('COMMON', 'RARE', 'EPIC', 'LEGENDARY')),
    CONSTRAINT chk_cosmetic_price CHECK (price_cents >= 0)
);

CREATE TABLE IF NOT EXISTS player_cosmetic_inventory (
    player_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    item_code VARCHAR(64) NOT NULL REFERENCES cosmetic_item(item_code) ON DELETE CASCADE,
    source VARCHAR(32) NOT NULL DEFAULT 'SHOP',
    acquired_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (player_id, item_code)
);

CREATE TABLE IF NOT EXISTS player_cosmetic_loadout (
    player_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    slot VARCHAR(32) NOT NULL,
    item_code VARCHAR(64) NOT NULL REFERENCES cosmetic_item(item_code) ON DELETE CASCADE,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (player_id, slot),
    CONSTRAINT chk_cosmetic_loadout_slot CHECK (slot IN ('SKIN', 'SPELL_FX', 'KO_FX', 'EDITOR_THEME', 'EMOTE_PACK', 'FRAME', 'TITLE'))
);

INSERT INTO cosmetic_item (item_code, slot, name, description, rarity, price_cents, currency) VALUES
('skin_neon_ronin', 'SKIN', 'Ronin Néon', 'Apparence purement visuelle cyberpunk.', 'RARE', 499, 'EUR'),
('skin_obsidian_guard', 'SKIN', 'Garde Obsidienne', 'Texture sombre mate sans impact stats.', 'EPIC', 699, 'EUR'),
('fx_plasma_burst', 'SPELL_FX', 'Éclat Plasma', 'Particules cyan lors du lancement de sorts.', 'RARE', 299, 'EUR'),
('fx_pixel_shatter', 'KO_FX', 'Fragmentation Pixel', 'Animation de KO rétro 8-bit.', 'EPIC', 399, 'EUR'),
('theme_synthwave_neon', 'EDITOR_THEME', 'Synthwave Neon', 'Thème visuel Monaco néon rose/cyan.', 'COMMON', 199, 'EUR'),
('theme_matrix_terminal', 'EDITOR_THEME', 'Matrix Terminal', 'Thème visuel Monaco phosphore vert.', 'COMMON', 199, 'EUR'),
('frame_holo_gold', 'FRAME', 'Cadre Holo Or', 'Bordure de profil animée dorée.', 'LEGENDARY', 599, 'EUR'),
('title_architect', 'TITLE', 'Titre : Architecte', 'Titre affiché sous le pseudo.', 'RARE', 0, 'EUR')
ON CONFLICT (item_code) DO NOTHING;

CREATE TABLE IF NOT EXISTS shop_order (
    order_id SERIAL PRIMARY KEY,
    player_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    item_code VARCHAR(64) NOT NULL REFERENCES cosmetic_item(item_code) ON DELETE RESTRICT,
    amount_cents INT NOT NULL,
    currency VARCHAR(3) NOT NULL DEFAULT 'EUR',
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    idempotency_key VARCHAR(120) NOT NULL UNIQUE,
    provider_ref VARCHAR(120),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    paid_at TIMESTAMP,
    CONSTRAINT chk_shop_order_amount CHECK (amount_cents >= 0),
    CONSTRAINT chk_shop_order_status CHECK (status IN ('PENDING', 'PAID', 'FAILED', 'REFUNDED'))
);

CREATE TABLE IF NOT EXISTS payment_webhook_event (
    event_id VARCHAR(120) PRIMARY KEY,
    provider VARCHAR(40) NOT NULL DEFAULT 'stripe',
    event_type VARCHAR(64) NOT NULL,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    processed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS classroom (
    classroom_id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    teacher_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    invite_code VARCHAR(24) NOT NULL UNIQUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS classroom_member (
    classroom_id INT NOT NULL REFERENCES classroom(classroom_id) ON DELETE CASCADE,
    player_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    role VARCHAR(20) NOT NULL DEFAULT 'STUDENT',
    joined_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (classroom_id, player_id),
    CONSTRAINT chk_classroom_role CHECK (role IN ('TEACHER', 'STUDENT'))
);

CREATE TABLE IF NOT EXISTS classroom_assignment (
    assignment_id SERIAL PRIMARY KEY,
    classroom_id INT NOT NULL REFERENCES classroom(classroom_id) ON DELETE CASCADE,
    title VARCHAR(120) NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    week_number INT NOT NULL DEFAULT 1,
    ast_constraints JSONB NOT NULL DEFAULT '{}'::jsonb,
    due_at TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_assignment_week CHECK (week_number BETWEEN 1 AND 52)
);

CREATE TABLE IF NOT EXISTS classroom_submission (
    submission_id SERIAL PRIMARY KEY,
    assignment_id INT NOT NULL REFERENCES classroom_assignment(assignment_id) ON DELETE CASCADE,
    player_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    code_content TEXT NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'SUBMITTED',
    score INT,
    submitted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_submission_status CHECK (status IN ('SUBMITTED', 'PASSED', 'NEEDS_REVISION')),
    CONSTRAINT uq_classroom_submission UNIQUE (assignment_id, player_id)
);

CREATE INDEX IF NOT EXISTS idx_shop_order_player
    ON shop_order (player_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_classroom_assignment_classroom
    ON classroom_assignment (classroom_id, week_number);
