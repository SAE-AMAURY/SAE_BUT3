# Modélisation des Données - CodeArena (MCD & MLD)

Ce document décrit la conception de la base de données de CodeArena, comprenant le modèle conceptuel (MCD) et le modèle logique de données relationnel (MLD).

---

## 1. Modèle Conceptuel de Données (MCD)

Le diagramme entité-association ci-dessous décrit les entités du domaine, leurs attributs et leurs cardinalités.

```mermaid
erDiagram
    USER {
        int player_id PK
        string username
        string email
        string password
        int elo_rank
        int selected_class_id FK
    }
    MATCH {
        int match_id PK
        int score_p1
        int score_p2
        string status
        int current_round
        int p1_elo_before
        int p2_elo_before
        int p1_elo_delta
        int p2_elo_delta
        jsonb map_config
        timestamp match_date
        timestamp finished_at
    }
    MATCH_ROUND {
        int round_id PK
        int round_number
        string finish_reason
        text p1_code
        text p2_code
        jsonb obstacles
        jsonb replay_log
        timestamp created_at
    }
    GAME_CLASS {
        int class_id PK
        string name
        string description
        int base_health
        int base_range
        int base_damage
        int base_action_points
        jsonb available_functions
    }
    MISSION_PROGRESSION {
        int mission_id PK
        string description
        int required_wins
    }
    SCRIPT {
        int script_id PK
        text code_content
        int round_number
        timestamp updated_at
    }

    %% Relationships
    USER ||--o{ MATCH : "Plays as P1"
    USER ||--o{ MATCH : "Plays as P2"
    USER |o--o{ MATCH : "Wins"
    MATCH ||--o{ MATCH_ROUND : "Has rounds"
    USER |o--o{ MATCH_ROUND : "Wins round"
    GAME_CLASS |o--o{ MATCH : "P1 plays with"
    GAME_CLASS |o--o{ MATCH : "P2 plays with"
    USER }o--o{ GAME_CLASS : "Unlocks (unlock_date)"
    USER }o--o{ MISSION_PROGRESSION : "Tracks (current_wins, completed, completed_at)"
    USER ||--o{ SCRIPT : "Authors"
    MATCH ||--|{ SCRIPT : "Consists of"
    GAME_CLASS ||--o{ SCRIPT : "Is selected for"
    GAME_CLASS |o--o| MISSION_PROGRESSION : "Is unlocked by"
    MISSION_PROGRESSION |o--o{ GAME_CLASS : "Requires playing with"
```

---

## 2. Modèle Logique de Données (MLD Relationnel)

Le schéma relationnel traduit les entités et relations ci-dessus dans PostgreSQL :

1. **USER** (
   <u>player_id</u> SERIAL,
   **username** VARCHAR(50) NOT NULL UNIQUE,
   **email** VARCHAR(255) NOT NULL UNIQUE,
   **password** VARCHAR(255) NOT NULL,
   **elo_rank** INT NOT NULL DEFAULT 1000,
   #selected_class_id INT NULL REFERENCES CLASS(class_id) ON DELETE SET NULL
)

2. **CLASS** (
   <u>class_id</u> SERIAL,
   **name** VARCHAR(50) NOT NULL UNIQUE,
   **description** TEXT NOT NULL DEFAULT '',
   **base_health** INT NOT NULL CHECK (> 0),
   **base_range** INT NOT NULL CHECK (> 0),
   **base_damage** INT NOT NULL CHECK (> 0),
   **base_action_points** INT NOT NULL DEFAULT 3 CHECK (> 0),
   **available_functions** JSONB NOT NULL DEFAULT '[]'::jsonb,
   #required_mission_id INT NULL REFERENCES MISSION_PROGRESSION(mission_id) ON DELETE SET NULL
)

3. **MISSION_PROGRESSION** (
   <u>mission_id</u> SERIAL,
   **description** TEXT NOT NULL UNIQUE,
   **required_wins** INT NOT NULL CHECK (required_wins > 0),
   #conditional_class_id INT NULL REFERENCES CLASS(class_id) ON DELETE SET NULL
)

4. **PLAYER_UNLOCK** (
   <u>#player_id</u> INT REFERENCES USER(player_id) ON DELETE CASCADE,
   <u>#unlocked_class_id</u> INT REFERENCES CLASS(class_id) ON DELETE CASCADE,
   **unlock_date** TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
   PRIMARY KEY (player_id, unlocked_class_id)
)

5. **PLAYER_MISSION_PROGRESS** (
   <u>#player_id</u> INT NOT NULL REFERENCES USER(player_id) ON DELETE CASCADE,
   <u>#mission_id</u> INT NOT NULL REFERENCES MISSION_PROGRESSION(mission_id) ON DELETE CASCADE,
   **current_wins** INT NOT NULL DEFAULT 0 CHECK (current_wins >= 0),
   **completed** BOOLEAN NOT NULL DEFAULT FALSE,
   **completed_at** TIMESTAMP NULL,
   PRIMARY KEY (player_id, mission_id)
)

5. **MATCH** (
   <u>match_id</u> SERIAL,
   #player_1_id INT NOT NULL REFERENCES USER(player_id) ON DELETE CASCADE,
   #player_2_id INT NOT NULL REFERENCES USER(player_id) ON DELETE CASCADE,
   **score_p1** INT NOT NULL DEFAULT 0,
   **score_p2** INT NOT NULL DEFAULT 0,
   **status** VARCHAR(20) NOT NULL DEFAULT 'FINISHED' CHECK (status IN ('CODING', 'SIMULATING', 'INTERMISSION', 'FINISHED', 'CANCELLED')),
   **current_round** INT NOT NULL DEFAULT 1 CHECK (current_round BETWEEN 1 AND 3),
   #winner_id INT NULL REFERENCES USER(player_id) ON DELETE SET NULL,
   #p1_class_id INT NULL REFERENCES CLASS(class_id) ON DELETE SET NULL,
   #p2_class_id INT NULL REFERENCES CLASS(class_id) ON DELETE SET NULL,
   **p1_elo_before** INT NULL,
   **p2_elo_before** INT NULL,
   **p1_elo_delta** INT NOT NULL DEFAULT 0,
   **p2_elo_delta** INT NOT NULL DEFAULT 0,
   **map_config** JSONB NOT NULL DEFAULT '{}'::jsonb,
   **match_date** TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
   **finished_at** TIMESTAMP NULL
)

6. **MATCH_ROUND** (
   <u>round_id</u> SERIAL,
   #match_id INT NOT NULL REFERENCES MATCH(match_id) ON DELETE CASCADE,
   **round_number** INT NOT NULL CHECK (round_number BETWEEN 1 AND 3),
   #winner_id INT NULL REFERENCES USER(player_id) ON DELETE SET NULL,
   **finish_reason** VARCHAR(50) NOT NULL,
   **p1_code** TEXT NOT NULL,
   **p2_code** TEXT NOT NULL,
   **obstacles** JSONB NOT NULL DEFAULT '[]'::jsonb,
   **replay_log** JSONB NOT NULL,
   **created_at** TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
   UNIQUE (match_id, round_number)
)

7. **SCRIPT** (
   <u>script_id</u> SERIAL,
   #match_id INT NULL REFERENCES MATCH(match_id) ON DELETE CASCADE,
   #player_id INT NOT NULL REFERENCES USER(player_id) ON DELETE CASCADE,
   #class_id INT NULL REFERENCES CLASS(class_id) ON DELETE SET NULL,
   **code_content** TEXT NOT NULL,
   **round_number** INT NOT NULL DEFAULT 1 CHECK (round_number > 0),
   **updated_at** TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)

---

## 3. Gestion des dépendances circulaires

Une dépendance réflexive existe entre `CLASS` et `MISSION_PROGRESSION` :
- Une classe peut nécessiter la complétion d'une mission pour être débloquée (`class.required_mission_id`).
- Une mission peut exiger de jouer avec une classe spécifique (`mission_progression.conditional_class_id`).

Pour éviter tout blocage à la création, la table `CLASS` est d'abord instanciée, puis `MISSION_PROGRESSION`, et la contrainte de clé étrangère `fk_class_mission` est ajoutée dynamiquement par un bloc `ALTER TABLE` sécurisé dans `backend/db/init.sql`.
