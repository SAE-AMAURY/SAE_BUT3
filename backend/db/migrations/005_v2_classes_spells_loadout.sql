-- ==============================================================================
-- Migration 005 : Archétypes v2.0, 20 sorts JSONB et loadouts (Issues #148/#149)
-- Idempotente : préserve les données existantes et les matchs v1.0.0.
-- ==============================================================================

ALTER TABLE class
  ADD COLUMN IF NOT EXISTS base_movement_points INT NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS role VARCHAR(50) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS icon VARCHAR(80) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS spells JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE match
  ADD COLUMN IF NOT EXISTS p1_loadout JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS p2_loadout JSONB NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_match_status'
  ) THEN
    ALTER TABLE match DROP CONSTRAINT chk_match_status;
  END IF;

  ALTER TABLE match
    ADD CONSTRAINT chk_match_status
    CHECK (status IN ('LOADOUT', 'CODING', 'SIMULATING', 'INTERMISSION', 'FINISHED', 'CANCELLED'));
END $$;

-- Upsert idempotent des 4 archétypes v2.0 (stats §5.1 + 5 sorts §5.2)
INSERT INTO class (
  name, description, role, icon,
  base_health, base_range, base_damage,
  base_action_points, base_movement_points,
  spells, available_functions, required_mission_id
) VALUES (
  'Guerrier',
  'Combattant polyvalent spécialisé dans le corps à corps et les assauts.',
  'Bruiser corps-à-corps',
  'class_warrior',
  130, 1, 18,
  6, 4,
  '[{"id":"brutal_strike","name":"Frappe Brutale","className":"Guerrier","role":"damage","icon":"spell_brutal_strike","apCost":3,"mpCost":0,"minRange":1,"maxRange":1,"cooldownTurns":0,"targeting":"enemy","lineOnly":false,"requiresLoS":true,"aoe":{"shape":"none","radius":0},"effects":[{"type":"DAMAGE","amount":32}]},{"id":"charge","name":"Charge","className":"Guerrier","role":"mobility","icon":"spell_charge","apCost":3,"mpCost":0,"minRange":1,"maxRange":3,"cooldownTurns":1,"targeting":"direction","lineOnly":true,"requiresLoS":true,"aoe":{"shape":"none","radius":0},"effects":[{"type":"DASH","maxSteps":3},{"type":"DAMAGE_IF_ADJACENT","amount":28}]},{"id":"tactical_leap","name":"Bond Tactique","className":"Guerrier","role":"mobility","icon":"spell_tactical_leap","apCost":2,"mpCost":0,"minRange":1,"maxRange":3,"cooldownTurns":2,"targeting":"cell","lineOnly":false,"requiresLoS":false,"aoe":{"shape":"none","radius":0},"effects":[{"type":"TELEPORT"}]},{"id":"whirlwind","name":"Tourbillon","className":"Guerrier","role":"damage","icon":"spell_whirlwind","apCost":4,"mpCost":0,"minRange":0,"maxRange":0,"cooldownTurns":2,"targeting":"self","lineOnly":false,"requiresLoS":false,"aoe":{"shape":"circle","radius":1},"effects":[{"type":"DAMAGE","amount":26}]},{"id":"rage","name":"Rage","className":"Guerrier","role":"utility","icon":"spell_rage","apCost":2,"mpCost":0,"minRange":0,"maxRange":0,"cooldownTurns":3,"targeting":"self","lineOnly":false,"requiresLoS":false,"aoe":{"shape":"none","radius":0},"effects":[{"type":"STATUS","status":"RAGE","damageBonus":0.25,"mpBonus":1,"durationTurns":1}]}]'::jsonb,
  '[]'::jsonb,
  NULL
)
ON CONFLICT (name) DO UPDATE SET
  role = EXCLUDED.role,
  icon = EXCLUDED.icon,
  base_movement_points = EXCLUDED.base_movement_points,
  spells = EXCLUDED.spells;

INSERT INTO class (
  name, description, role, icon,
  base_health, base_range, base_damage,
  base_action_points, base_movement_points,
  spells, available_functions, required_mission_id
) VALUES (
  'Tank',
  'Unité blindée conçue pour encaisser les dégâts et contrôler la zone.',
  'Bastion contrôle / survie',
  'class_tank',
  170, 1, 14,
  6, 3,
  '[{"id":"shield","name":"Bouclier","className":"Tank","role":"defense","icon":"spell_shield","apCost":2,"mpCost":0,"minRange":0,"maxRange":0,"cooldownTurns":2,"targeting":"self","lineOnly":false,"requiresLoS":false,"aoe":{"shape":"none","radius":0},"effects":[{"type":"STATUS","status":"SHIELD","ratio":0.5,"durationTurns":1}]},{"id":"shield_bash","name":"Heurt de Pavois","className":"Tank","role":"control","icon":"spell_shield_bash","apCost":3,"mpCost":0,"minRange":1,"maxRange":1,"cooldownTurns":1,"targeting":"enemy","lineOnly":false,"requiresLoS":true,"aoe":{"shape":"none","radius":0},"effects":[{"type":"DAMAGE","amount":20},{"type":"PUSH","distance":1}]},{"id":"grapple","name":"Grappin","className":"Tank","role":"control","icon":"spell_grapple","apCost":3,"mpCost":0,"minRange":2,"maxRange":5,"cooldownTurns":2,"targeting":"enemy","lineOnly":true,"requiresLoS":true,"aoe":{"shape":"none","radius":0},"effects":[{"type":"DAMAGE","amount":12},{"type":"PULL","distance":2}]},{"id":"reactive_armor","name":"Armure Réactive","className":"Tank","role":"defense","icon":"spell_reactive_armor","apCost":3,"mpCost":0,"minRange":0,"maxRange":0,"cooldownTurns":3,"targeting":"self","lineOnly":false,"requiresLoS":false,"aoe":{"shape":"none","radius":0},"effects":[{"type":"STATUS","status":"THORNS","reflectRatio":0.4,"durationTurns":1}]},{"id":"anchor","name":"Ancrage","className":"Tank","role":"defense","icon":"spell_anchor","apCost":2,"mpCost":0,"minRange":0,"maxRange":0,"cooldownTurns":2,"targeting":"self","lineOnly":false,"requiresLoS":false,"aoe":{"shape":"none","radius":0},"effects":[{"type":"STATUS","status":"ANCHORED","durationTurns":2},{"type":"HEAL","amount":15}]}]'::jsonb,
  '[]'::jsonb,
  NULL
)
ON CONFLICT (name) DO UPDATE SET
  role = EXCLUDED.role,
  icon = EXCLUDED.icon,
  base_movement_points = EXCLUDED.base_movement_points,
  spells = EXCLUDED.spells;

INSERT INTO class (
  name, description, role, icon,
  base_health, base_range, base_damage,
  base_action_points, base_movement_points,
  spells, available_functions, required_mission_id
) VALUES (
  'Sniper',
  'Tireur à longue portée expert en lignes de vue et contrôle de distance.',
  'Tireur distance / LoS',
  'class_sniper',
  100, 4, 18,
  6, 3,
  '[{"id":"precise_shot","name":"Tir Précis","className":"Sniper","role":"distance","icon":"spell_precise_shot","apCost":3,"mpCost":0,"minRange":2,"maxRange":5,"cooldownTurns":0,"targeting":"enemy","lineOnly":false,"requiresLoS":true,"aoe":{"shape":"none","radius":0},"effects":[{"type":"DAMAGE","amount":26}]},{"id":"piercing_snipe","name":"Snipe Perforant","className":"Sniper","role":"distance","icon":"spell_piercing_snipe","apCost":4,"mpCost":0,"minRange":3,"maxRange":7,"cooldownTurns":2,"targeting":"enemy","lineOnly":true,"requiresLoS":true,"aoe":{"shape":"none","radius":0},"effects":[{"type":"DAMAGE","amount":42,"shieldPenetration":0.5}]},{"id":"disengage","name":"Recul","className":"Sniper","role":"mobility","icon":"spell_disengage","apCost":2,"mpCost":0,"minRange":1,"maxRange":2,"cooldownTurns":2,"targeting":"direction","lineOnly":true,"requiresLoS":false,"aoe":{"shape":"none","radius":0},"effects":[{"type":"DASH","maxSteps":2}]},{"id":"slow_trap","name":"Piège à Ralentissement","className":"Sniper","role":"control","icon":"spell_slow_trap","apCost":2,"mpCost":0,"minRange":1,"maxRange":4,"cooldownTurns":2,"targeting":"cell","lineOnly":false,"requiresLoS":true,"aoe":{"shape":"none","radius":0},"effects":[{"type":"SUMMON","entityType":"TRAP","spellId":"slow_trap","ttlRounds":4,"maxPerPlayer":2,"mpPenalty":2}]},{"id":"lob_shot","name":"Tir en Cloche","className":"Sniper","role":"distance","icon":"spell_lob_shot","apCost":3,"mpCost":0,"minRange":3,"maxRange":6,"cooldownTurns":2,"targeting":"enemy_or_cell","lineOnly":false,"requiresLoS":false,"aoe":{"shape":"none","radius":0},"effects":[{"type":"DAMAGE","amount":26}]}]'::jsonb,
  '[]'::jsonb,
  NULL
)
ON CONFLICT (name) DO UPDATE SET
  role = EXCLUDED.role,
  icon = EXCLUDED.icon,
  base_movement_points = EXCLUDED.base_movement_points,
  spells = EXCLUDED.spells;

INSERT INTO class (
  name, description, role, icon,
  base_health, base_range, base_damage,
  base_action_points, base_movement_points,
  spells, available_functions, required_mission_id
) VALUES (
  'Technomancien',
  'Spécialiste tactique combinant téléportation, entrave et leurres.',
  'Mobilité / contrôle / combo',
  'class_techno',
  110, 3, 14,
  7, 4,
  '[{"id":"arc_discharge","name":"Décharge","className":"Technomancien","role":"damage","icon":"spell_arc_discharge","apCost":2,"mpCost":0,"minRange":1,"maxRange":3,"cooldownTurns":0,"targeting":"enemy","lineOnly":false,"requiresLoS":true,"aoe":{"shape":"none","radius":0},"effects":[{"type":"DAMAGE","amount":16}]},{"id":"short_blink","name":"Téléportation Courte","className":"Technomancien","role":"mobility","icon":"spell_short_blink","apCost":3,"mpCost":0,"minRange":1,"maxRange":3,"cooldownTurns":2,"targeting":"cell","lineOnly":false,"requiresLoS":false,"aoe":{"shape":"none","radius":0},"effects":[{"type":"TELEPORT"}]},{"id":"hamstring","name":"Entrave","className":"Technomancien","role":"control","icon":"spell_hamstring","apCost":2,"mpCost":0,"minRange":1,"maxRange":4,"cooldownTurns":2,"targeting":"enemy","lineOnly":false,"requiresLoS":true,"aoe":{"shape":"none","radius":0},"effects":[{"type":"DAMAGE","amount":10},{"type":"STATUS","status":"MP_DEBUFF","amount":2,"durationTurns":1}]},{"id":"overload","name":"Surcharge","className":"Technomancien","role":"damage","icon":"spell_overload","apCost":4,"mpCost":0,"minRange":1,"maxRange":4,"cooldownTurns":3,"targeting":"enemy","lineOnly":false,"requiresLoS":true,"aoe":{"shape":"none","radius":0},"effects":[{"type":"STATUS","status":"POISON","amount":18,"durationTurns":2}]},{"id":"holo_decoy","name":"Leurre / Clone","className":"Technomancien","role":"utility","icon":"spell_holo_decoy","apCost":3,"mpCost":0,"minRange":1,"maxRange":3,"cooldownTurns":3,"targeting":"cell","lineOnly":false,"requiresLoS":true,"aoe":{"shape":"none","radius":0},"effects":[{"type":"SUMMON","entityType":"DECOY","spellId":"holo_decoy","ttlRounds":2,"maxPerPlayer":1,"hp":1}]}]'::jsonb,
  '[]'::jsonb,
  NULL
)
ON CONFLICT (name) DO UPDATE SET
  role = EXCLUDED.role,
  icon = EXCLUDED.icon,
  base_movement_points = EXCLUDED.base_movement_points,
  spells = EXCLUDED.spells;
