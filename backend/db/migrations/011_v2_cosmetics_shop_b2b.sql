-- Lot 6B v2.0 - Cosmétiques zéro P2W, boutique sécurisée (HMAC + idempotence)
-- et espaces classes privés B2B (Issues #193, #195, #196)

-- #193 : Catalogue, inventaire et équipement cosmétique (zéro impact gameplay)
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

-- #195 : Commandes boutique & journal d'événements webhook (idempotence)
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

-- #196 : Espaces Classes Privés B2B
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
