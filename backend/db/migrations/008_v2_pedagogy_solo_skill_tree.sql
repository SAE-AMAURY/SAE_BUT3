-- ==============================================================================
-- Migration 008 : Contenu pédagogique & solo v2
-- (Tutoriels, Boss IA, Badges, Daily Puzzles & Streak, Skill Tree)
-- Issues #171, #174, #178, #180 — Idempotente.
-- ==============================================================================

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
