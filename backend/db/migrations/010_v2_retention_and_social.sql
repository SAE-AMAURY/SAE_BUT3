-- Lot 6A v2.0 - Rétention 3 paliers, favoris épinglés, amis, défis directs,
-- clubs et tournois à élimination directe (Issues #186-#191)

-- #186 : Rétention & purge glissante des replay_log (TOAST + reconstruction par seed)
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

-- #187 : Replays favoris / épinglés (exemptés de purge, quota gratuit 5 matchs)
CREATE TABLE IF NOT EXISTS pinned_match (
    player_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE,
    match_id INT NOT NULL REFERENCES match(match_id) ON DELETE CASCADE,
    label VARCHAR(100) NOT NULL DEFAULT '',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (player_id, match_id)
);

CREATE INDEX IF NOT EXISTS idx_pinned_match_match_id
    ON pinned_match (match_id);

-- #188 : Système d'amis, demandes et blocages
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

-- #189 : Défis directs entre amis (et revanche en 1 clic)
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

-- #191 : Groupes / Clubs et tournois à élimination directe (4/8/16 joueurs)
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
