-- Lot 5 v2.0 - Anti-triche S6 : Télémétrie d'édition, file de revue modération
-- et empreintes AST normalisées pour détection de plagiat (Issues #184, #185)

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
