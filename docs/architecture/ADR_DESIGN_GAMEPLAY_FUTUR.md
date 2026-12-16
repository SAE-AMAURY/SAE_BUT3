# ADR — Vision Produit, Game Design & Architecture Future (CodeArena v2.0 / S6)

- **Statut :** Proposé / Exploration v2.0 (S6)
- **Date :** 2026-12-16
- **Base de référence :** [Contrats techniques v1.0 — CodeArena (`v1-contracts.md`)](./v1-contracts.md)
- **Portée :** Produit, Pédagogie, Game Design, Moteur, Architecture, Anti-triche, Monétisation, Soutenance

---

## 1. Contexte & Positionnement Produit (« Méga Pédagogie Gamifiée++ »)

### 1.1 Socle existant (v1.0)
La v1.0 de CodeArena pose des bases techniques solides :
- **Moteur & Sandbox :** Grille symétrique `10x6`, pool unique `3 PA`, 3 classes (*Guerrier*, *Tank*, *Sniper*) dotées chacune d'une compétence unique (`charge`, `shield`, `snipe`), ligne de vue (LoS) et Mort Subite, exécutés en parité stricte JS / Python dans une sandbox Docker isolée (`--network none`).
- **Compétitif temps réel :** Matchmaking ELO (`K=32`, plancher `100`), BO3 en temps réel via Socket.io (`CODING → SIMULATING → INTERMISSION → ADAPTATION`), persistance PostgreSQL (`match`, `match_round`, `player_mission_progress`) et classements.

### 1.2 Ambition v2.0 (S6)
Faire passer CodeArena d'un « prototype d'arène de bots » à une **plateforme d'apprentissage de la programmation et de l'algorithmique par le jeu tactique**, structurée autour de 4 piliers :
1. **Accessibilité immédiate (« Zéro friction ») :** comprendre le concept dès l'arrivée sur la page d'accueil sans compte, puis réussir ses premiers combats guidés en moins de 5 minutes.
2. **Méga Pédagogie Gamifiée++ :** apprendre les fondamentaux algorithmiques (conditions, boucles, géométrie sur grille, gestion de ressources, pathfinding, contre-stratégie) via une vraie progression solo, des tutoriels et des boss.
3. **Profondeur tactique inspirée de Dofus :** cartes plus grandes, séparation **PA / PM**, classes équilibrées à **5+ sorts** avec choix de **2 à 3 sorts** en début de match et éléments d'arène dynamiques.
4. **Écosystème compétitif, social & viable économiquement :** inspiration *Chess.com* (social, défis, analyse, puzzles), séparation claire *Offline / Casual / Ranked*, intégrité anti-triche (chantier S6) et monétisation cosmétique non *Pay-to-Win*.

---

## 2. Expérience Visiteur (Landing Page Non Connectée) & Conversion

L'utilisateur qui découvre CodeArena sans être connecté doit immédiatement **voir**, **comprendre** et **avoir envie d'essayer**.

### 2.1 Preview Live en Boucle
- **Arène spectateur automatique dès l'accueil :** deux bots pré-programmés (ex. *Guerrier aggro* vs *Sniper kiting*) s'affrontent en boucle sur une sélection variée de replays/simulations précalculées ou tournant côté client/serveur léger.
- **Vue Split-Screen pédagogique :**
  - À gauche/centre : le Canvas animé avec déplacements, ligne de vue, sorts, icônes de classe et jauge de PV/PA/PM.
  - À droite : l'extrait de code Python des deux bots avec **surlignage en temps réel de l'action exécutée** (ex. `game.snipe(enemy)` mis en évidence au moment du tir) pour matérialiser instantanément le lien *Code → Action*.
- **Enchaînement continu :** à la fin d'un match de démonstration, transition fluide vers un nouveau duel (autre paire de classes, autre carte, autre stratégie) ou bouton « Voir le duel suivant ».

### 2.2 Navigation Publique Dédiée
Barre de navigation visiteur claire et orientée conversion :
1. **« Découvrir CodeArena / Qui sommes-nous ? »** :
   - Présentation du projet, de son objectif pédagogique (« apprendre à coder en affrontant d'autres programmes »), du fonctionnement en 3 étapes (*1. Choisir sa classe et ses sorts · 2. Coder son bot · 3. Observer et adapter en BO3*) et de l'équipe.
2. **« Les Classes »** :
   - Vitrine interactive de toutes les classes du jeu : archétype, PV, base PA/PM, **icône dédiée**, description des **5 sorts disponibles** et aperçu visuel/animé des compétences.
3. **« Leaderboard »** :
   - Classement public consultable sans connexion (déjà compatible avec l'endpoint `GET /api/leaderboard` dont l'authentification est optionnelle en v1.0) pour stimuler l'aspect compétitif dès la visite.

### 2.3 Call-To-Action (CTA) Principal
- Bouton principal très visible : **« Débuter l'aventure »** (au-dessus de la ligne de flottaison et sous la preview live).
- **Tunnel d'onboarding direct :** clic sur « Débuter l'aventure » → création de compte rapide → lancement automatique du **Tutoriel niveau 1**.

---

## 3. Parcours Pédagogique & Mode Solo / PVE

### 3.1 Tutoriel d'Onboarding (5 à 10 niveaux progressifs)
Avant d'affronter de vrais joueurs, le débutant suit une séquence courte et gratifiante face à des bots d'entraînement statiques puis semi-statiques :

| Palier | Cible pédagogique | Adversaire | Aide fournie au joueur |
|---|---|---|---|
| **Niveaux 1–2** | Syntaxe de base, appels `game.move()`, `game.attack()` | Bot immobile (mannequin) | **Script à trous / pré-rempli** à compléter (1 à 3 lignes) |
| **Niveaux 3–4** | Conditions `if/else`, calcul de distance, gestion **PA / PM** | Bot statique qui riposte à portée | Snippets cliquables + indicateur visuel de portée |
| **Niveaux 5–6** | Ligne de vue (LoS) et contournement d'obstacles | Bot derrière un mur | Visualisation de la LoS et du chemin sur le Canvas |
| **Niveaux 7–8** | Boucles, ciblage et combinaison de sorts de classe | Bot patrouilleur prévisible | Exemples commentés et debug log |
| **Niveaux 9–10** | Mini-duel complet avec adaptation | Bot IA équilibré | Code libre avec aide API latérale |

- **Principe clé :** proposer des **programmes préfaits / guidés** dès les premiers niveaux pour supprimer l'angoisse de la page blanche tout en laissant le joueur modifier les paramètres puis la logique complète.

### 3.2 Campagne Solo & Déblocage des Classes par Boss
- **Remplacement/enrichissement des missions passives v1.0 :** au lieu de simples compteurs de victoires génériques, chaque classe verrouillée est gardée par un **Boss solo qui incarne cette classe**.
  - Exemple : pour débloquer le *Tank*, le joueur doit vaincre le **Boss Tank** (bot IA calibré qui utilise son bouclier, bloque les couloirs et punit au corps-à-corps) ; pour débloquer le *Sniper*, vaincre le **Boss Sniper** (bot qui garde ses distances et exploite la LoS longue portée).
- **Valeur pédagogique :** battre un Boss valide une compétence tactique précise (ex. contourner un bouclier, fermer la distance sous tir longue portée, utiliser la mort subite ou les drops).
- **Récompense :** déblocage immédiat de la classe en base (`player_unlock`) + badge de maîtrise.

---

## 4. Modes Multijoueur, Modificateurs & Inventaire de Scripts

### 4.1 Séparation des 3 Modes de Jeu

| Critère | Offline (Solo / IA / Entraînement) | Casual (Multijoueur Non Classé) | Ranked (Multijoueur Classé ELO) |
|---|---|---|---|
| **Adversaire** | Bots IA, Tutoriel, Boss, propre bot (miroir) | Joueurs humains (ou défis amicaux) | Joueurs humains via matchmaking ELO |
| **Impact ELO** | Aucun | Aucun | Oui (K=32 ou système saisonnier) |
| **Inventaire de scripts préfaits** | ✅ Autorisé (bibliothèque perso + presets) | ✅ Autorisé (expérimentation libre) | ❌ **Interdit** (départ vierge/squelette de classe) |
| **Copier-coller dans Monaco** | ✅ Autorisé | ✅ Autorisé | ❌ **Désactivé** (`paste` bloqué côté éditeur) |
| **Visibilité du code adverse** | ✅ Visible directement (apprentissage / bots / miroir) | ⏳ Masqué en match, visible dans l'historique post-match | ❌ **Jamais visible** (ni en match, ni dans l'historique / replays) |
| **Modificateurs de partie** | ✅ Libres / paramétrables | ✅ Rotation / vote / défis custom | ✅ Rotation encadrée ou saisonnière (selon règles) |
| **Contrôle anti-triche IA** | Non nécessaire | Léger / informatif | 🔒 **Strict (chantier S6)** + API polymorphe par seed à haut ELO |

### 4.2 Inventaire de Scripts Préfaits
- En **Offline** et en **Casual**, le joueur dispose d'un **inventaire de scripts sauvegardés** (ses propres stratégies nommées + des modèles de départ selon la classe).
- En **Ranked**, l'inventaire est inaccessible : chaque manche exige une **écriture et une adaptation en direct** face à la stratégie observée chez l'adversaire (le cœur du gameplay BO3).

### 4.3 Modificateurs de Partie (Mutators)
Pour renouveler la méta, éviter les scripts « copier-coller universels » et stimuler la créativité algorithmique :
- **Modificateurs de stats / arène :** PV doublés (*HP Buff*), PA/PM boostés (*Turbo*), Mort Subite accélérée, changements/rotations de cartes entre les manches du BO3.
- **Modificateurs de contraintes de code (haut niveau) :**
  - *« Sans boucle `for` »* (oblige à raisonner par état/tick ou récursion/itérateurs selon autorisation).
  - *« Sans `while` »*, *« Code minimaliste (≤ 25 lignes) »*, *« Sans variable globale »*.
- **Intérêt double :** gamification intense + excellent rempart naturel contre les scripts copiés ou générés aveuglément.

### 4.4 Chantier S6 : Intégrité Compétitive & Anti-Triche IA
En mode Ranked, la désactivation du copier-coller dans l'éditeur constitue une première barrière ergonomique, mais elle ne suffit pas face à l'usage d'un LLM sur un second écran ou via recopie manuelle. Un **chantier dédié en S6** étudiera :
- **Obfuscation / Polymorphisme d'API à haut ELO selon la `map_seed` :** au-delà d'un palier ELO élevé, les noms des fonctions de base et capacités disponibles (`move`, `attack`, sorts, accesseurs) sont renommés de façon déterministe à partir de la seed de la carte. Le mapping exact du match est affiché dans la documentation en jeu et l'autocomplétion du joueur. Double intérêt : ajouter une vraie couche d'adaptation/lecture à haut niveau et casser net les scripts pré-mâchés ainsi que les prompts LLM génériques.
- L'analyse de télémétrie d'édition et de patterns comportementaux (vitesse/rythme de frappe, changements de fenêtre, structure soudaine entre manches).
- La détection statistique de styles/patterns suspects.
- L'équilibrage entre prévention par le game design (timers courts, API polymorphe selon la seed, modificateurs) et contrôle a posteriori.
*(Voir propositions détaillées en Section 10.3.)*

---

## 5. Refonte du Game Design Tactique (Inspiration Dofus)

La v1.0 (`10x6`, `3 PA` uniques, 1 compétence) est volontairement minimaliste. Pour offrir un vrai jeu tactique riche en décisions, la v2.0 opère une refonte inspirée des **Tactical RPG au tour par tour (type Dofus)** :

### 5.1 Agrandissement des Cartes & Lisibilité
- **Dimensions cibles :** passer de `10x6` à des grilles de **`14x10` à `16x12`** (avec plusieurs gabarits symétriques : arène ouverte, couloirs, piliers centraux, diagonales).
- **Pourquoi :** avec plus d'espace, la portée, le placement, le kiting, le blocage de ligne de vue et le contrôle de zone prennent tout leur sens.

### 5.2 Séparation PA (Points d'Action) / PM (Points de Mouvement)
- **Fini le dilemme binaire « bouger OU attaquer » de la v1.0 :**
  - **PM (Points de Mouvement)** : dédiés exclusivement aux déplacements (1 PM = 1 case orthogonale, sauf modificateur/sort). Base augmentée (ex. **3 à 5 PM** selon la classe).
  - **PA (Points d'Action)** : dédiés exclusivement aux sorts et attaques. Base augmentée (ex. **6 à 8 PA** selon la classe) permettant de **combiner 2 à 3 actions/sorts dans un même tour** (ex. *Sort utilitaire 2 PA + Sort offensif 4 PA*).
- **Impact algorithmique :** le bot du joueur doit désormais planifier une **séquence d'actions** (*approcher → lancer un sort → se replier à couvert avec les PM restants*).

### 5.3 Système de Classes Équilibrées, Loadout de Sorts & Identité Visuelle
- **Kit étendu :** chaque classe possède **au moins 5 sorts distincts** couvrant différents rôles (dégâts directs, zone/distance, mobilité, défense/survie, contrôle/utilitaire).
- **Loadout pré-match (Deckbuilding léger) :** au début de la partie (ou avant la Manche 1), le joueur **sélectionne 2 ou 3 sorts parmi les 5** de sa classe (en plus d'une attaque/action de base si conservée), afin d'adapter son build à la carte et au match-up.
- **Identité visuelle in-game :** chaque classe possède son **icône et sprite distinctif sur le Canvas**, et chaque sort dispose d'une **icône dédiée** affichée dans le HUD, les logs visuels et le sélecteur pré-match.
- **Note de conception :** une phase de **recherche et d'équilibrage numérique** (playtests + simulations automatisées Bot vs Bot) est prévue avant le gel des valeurs finales.

#### Proposition de base de travail — 4 Archétypes & Kits de 5 Sorts (À affiner en playtest)

| Classe | Rôle | Base PV / PA / PM | Exemples des 5 sorts (le joueur en choisit 2–3 en début de match) |
|---|---|---|---|
| **Guerrier** *(Corps-à-corps / Pression)* | Bruiser mobile | `130 PV · 6 PA · 4 PM` | 1. **Frappe Brutale** (3 PA, CaC, gros dégâts)<br>2. **Charge** (3 PA, dash 2–3 cases + impact)<br>3. **Bond Tactique** (2 PA, saut par-dessus un obstacle)<br>4. **Tourbillon** (4 PA, AoE 1 case autour de soi)<br>5. **Rage** (2 PA, +dégâts / +1 PM ce tour) |
| **Tank** *(Contrôle / Survie)* | Bastion d'attrition | `170 PV · 6 PA · 3 PM` | 1. **Bouclier** (2 PA, -50% dégâts reçus)<br>2. **Heurt de Pavois** (3 PA, dégâts + repousse de 1 case)<br>3. **Grappin / Attraction** (3 PA, attire la cible de 2 cases)<br>4. **Armure Réactive** (3 PA, renvoie une part des dégâts au CaC)<br>5. **Ancrage** (2 PA, immunité déplacement + léger soin) |
| **Sniper** *(Distance / LoS)* | Contrôle de ligne | `100 PV · 6 PA · 3 PM` | 1. **Tir Précis** (3 PA, longue portée, LoS stricte)<br>2. **Snipe Perforant** (4 PA, très longue portée, gros dégâts)<br>3. **Recul / Disengage** (2 PA, repousse ou recule de 2 cases)<br>4. **Piège à Ralentissement** (2 PA, pose une case -2 PM)<br>5. **Tir en Cloche** (3 PA, ignore les obstacles sur portée moyenne, portée min 3) |
| **Technomancien / Assassin** *(Nouvelle 4e classe — Mobilité / Contrôle)* | Trickster / Combo | `110 PV · 7 PA · 4 PM` | 1. **Décharge** (2 PA, dégâts moyens spamables)<br>2. **Téléportation Courte** (3 PA, swap ou blink à portée 3)<br>3. **Entrave (-PM)** (2 PA, retire 2 PM à la cible au prochain tour)<br>4. **Surcharge** (4 PA, dégâts différés / poison sur 2 tours)<br>5. **Leurre / Clone** (3 PA, bloque 1 tir ou 1 ligne de vue) |

### 5.4 Éléments Dynamiques & Aléatoires sur la Carte
Pour casser les scripts purement statiques et récompenser la prise d'information (`game.get_map_events()` / `game.get_pickups()`) :
- **Drops / Power-ups apparaissant en cours de partie :**
  - Orbe de soin (`+PV`), Boost d'énergie (`+2 PA` ou `+1 PM` au prochain tour), Chargeur offensif (`+25%` dégâts sur la prochaine attaque), Bouclier temporaire.
- **Téléporteurs / Cases spéciales :**
  - Paires de portails reliés (permettent des contournements sur grandes cartes, avec cooldown d'utilisation par portail).
  - Cases tactiques (ex. case surélevée `+1 portée`, zone dangereuse).

---

## 6. Fonctionnalités Sociales (Inspiration Chess.com)

Transformer CodeArena en véritable communauté d'apprentissage et de compétition :
- **Système d'amis :** ajout par pseudo, statut en ligne / en match / disponible.
- **Défis directs (Matchs amicaux) :** inviter un ami sur une partie configurée (choix de la carte, Casual/Custom, activation de modificateurs, revanche en 1 clic).
- **Profils publics & Partage :** URL publique du profil, statistiques par classe, meilleurs replays épinglés partageables par lien.
- **Mode Spectateur / Replays communautaires :** observer les meilleurs duels du classement ou les « matchs de la semaine ».
- **Groupes / Clubs / Tournois :** créer une équipe (promo d'école, groupe d'amis) avec mini-classement interne et tournois à élimination directe.
- **Interactions encadrées :** émotes/réactions tactiques en fin de manche ou d'intermède.

---

## 7. Politique de Rétention de l'Historique des Matchs (BDD)

La table `match_round` stocke des replays complets (`replay_log JSONB`). À grande échelle (cartes plus grandes + 5 sorts + plus de tours), un seul BO3 peut peser plusieurs centaines de Ko à >1 Mo en base.

### Arbitrage recommandé : Rétention à 3 Paliers
1. **Métadonnées conservées indéfiniment** (`match`, scores BO3, vainqueur, deltas ELO, classes jouées, date) : coût négligeable, garantit un historique et un graphe ELO complets à vie.
2. **Replays détaillés (`replay_log`) à durée glissante :**
   - En mode **Ranked / Casual** : conservation complète pendant **30 à 90 jours** (ou les **50 derniers matchs** par joueur), puis purge automatisée des `replay_log` anciens.
   - **Replays favoris / épinglés :** possibilité pour un joueur de **sauvegarder/épingler** ses meilleurs matchs (ex. 5 matchs gratuits, davantage avec cosmétique/pack) pour les conserver sans expiration.
3. **Matchs d'entraînement (Offline / Solo) :** non persistés à long terme en base (ou conservés uniquement sur les 5–10 derniers essais locaux) pour éviter de saturer PostgreSQL.

*(Voir Section 10.5 pour une optimisation technique permettant de reconstruire d'anciens replays à coût quasi nul.)*

---

## 8. Modèle Économique & Cosmétiques (Éthique / Non Pay-to-Win)

**Règle d'or :** aucun achat ne doit donner un avantage en combat (pas de PA/PM en plus, pas de sort exclusif payant, pas de priorité ELO). Toutes les classes et sorts restent 100 % débloquables gratuitement par la progression.

### Pistes de Monétisation Cosmétique (B2C)
- **Skins de Bots sur le Canvas :** apparences alternatives pour chaque classe (Cyber-Chevalier, Samouraï Néon, Mecha-Golem, Drone Fantôme), animations de déplacement et effets d'élimination (KO).
- **Effets de Sorts :** particules et animations visuelles personnalisées pour `charge`, `snipe`, `bouclier`, etc.
- **Thèmes d'Éditeur de Code (Monaco Editor) :** packs visuels exclusifs (ex. *Synthwave Neon*, *Matrix Terminal*, *Pastel Retro*, *High Contrast Gold*) + polices/sons de frappe optionnels — un levier très pertinent pour un jeu de programmation !
- **Émotes & Expressions en jeu :** icônes animées affichées au-dessus du bot lors de l'intermède ou sur une belle action.
- **Personnalisation de Profil :** cadres d'avatar, bannières de victoire, titres honorifiques.

---

## 9. Stratégie de Présentation & Soutenance (« Revoir la pres »)

Pour les présentations de projet (soutenance SAÉ / jury / démonstration), il est essentiel de **ne pas mélanger** ce qui fonctionne déjà en production/démo v1.0 et la vision future v2.0/S6, tout en racontant une histoire claire et convaincante.

### Structure recommandée pour la présentation
1. **Le Problème & La Promesse (1 min) :** apprendre la programmation est souvent abstrait ; CodeArena le transforme en duel tactique immédiat et compétitif.
2. **Démo Live du Socle v1.0 (3–4 min) :**
   - Montrer ce qui **tourne réellement aujourd'hui** : inscription/connexion, sélection de classe, éditeur Monaco, exécution isolée en sandbox Docker, duel BO3 temps réel via Socket.io, replay Canvas (LoS, Mort Subite, compétences), ELO & Leaderboard.
3. **Architecture & Défis Techniques Relevés (2–3 min) :**
   - Sécurité de la sandbox (`--network none`, quotas CPU/RAM, timeouts).
   - Parité stricte Moteur JS ↔ Juge Python + contrat `v1-contracts.md`.
   - Temps réel multi-manches résilient (timers serveur, reconnexion, transactions PostgreSQL anti-deadlock).
4. **Vision Produit v2.0 / S6 — Ce Document ADR (2 min) :**
   - Présenter la transition vers la **Méga Pédagogie Gamifiée++** (Preview visiteur, Tutoriel/Boss, PA/PM & 5 sorts façon Dofus, Modes Casual/Ranked, Social *Chess.com*, Anti-triche S6 et Cosmétiques non-P2W).
   - Appuyer avec 2–3 maquettes visuelles (landing avec live preview, HUD PA/PM + 5 sorts) pour projeter le jury.

---

## 10. Propositions d'Améliorations & Angles Morts (« Ce à quoi on n'a peut-être pas pensé »)

Cette section rassemble les risques cachés, les opportunités fortes et les solutions architecturales pour verrouiller la v2.0 dès la phase de design.

### 10.1 Transformer la RNG (Drops / Téléporteurs) en « Hasard Équitable »
Un piège classique des jeux compétitifs est qu'un drop de soin apparaisse juste à côté du Joueur 1 et donne une victoire injuste.
- **Symétrie ou Axe Médian :** les drops apparaissent soit **en miroir par paires** (un côté J1, un côté J2), soit **sur la diagonale/ligne centrale équidistante** des deux spawns.
- **Télégraphage (Annonce anticipée) :** afficher la future zone de drop (`upcoming_drops`) **1 à 2 tours avant son activation** et l'exposer dans l'API du bot (`game.get_upcoming_drops()`). Ainsi, le hasard devient un **objectif stratégique programmable** (course au contrôle de zone) et non de la loterie.
- **Déterminisme strict (`map_seed`) :** toute génération aléatoire utilise un PRNG seedé par match/round pour garder des simulations 100 % reproductibles.

### 10.2 Validation AST Réelle pour les Modificateurs Algorithmiques
Pour un modificateur comme *« Pas de boucle `for` »* ou *« Limite de complexité »*, une simple recherche de texte (`code.includes("for")`) produit des faux positifs (dans les commentaires/chaînes) et se contourne facilement.
- **Solution :** analyser le code côté Backend/Juge via le module standard **`ast.parse()` de Python** avant l'exécution pour vérifier structurellement :
  - Interdiction exacte des nœuds `ast.For`, `ast.While`, `ast.ListComp`, etc.
  - Comptage réel des instructions (hors commentaires et lignes vides).
  - Protection bonus contre le contournement via `exec()` / `eval()` / `__import__()` (à bloquer systématiquement dans l'AST en plus de la sandbox Docker).

### 10.3 Anti-Triche IA en S6 : Ne pas compter uniquement sur le blocage Copier-Coller
Bloquer `Ctrl+V` dans Monaco décourage le tricheur occasionnel, mais n'empêche ni un script d'automatisation clavier, ni de recopier du code généré sur un second écran.
- **Approche recommandée — Défense en Profondeur (3 couches) :**
  1. **Design « LLM-résistant » (le plus efficace) :**
     - **Phase d'adaptation courte (90–120 s)** entre les manches avec **API propriétaire éphémère/spécifique** (`game.enemy`, `game.cast(...)`) et **modificateurs variables** : le temps d'expliquer le contexte complet du match à un LLM et de recopier sans faute de syntaxe devient pénalisant face à un joueur qui maîtrise son code.
     - **Obfuscation / Polymorphisme d'API à haut ELO par `map_seed` (garde-fous techniques) :**
       - *Génération déterministe par seed :* dériver une table d'alias depuis `(map_seed, engine_version)` avec des noms lisibles mais imprévisibles ou suffixes courts (ex. `game.stride_b4()`, `game.cast_k9()`), pour rester agréable pour un humain tout en cassant les scripts pré-écrits et les connaissances a priori des LLM.
       - *Synchronisation HUD & Monaco :* injecter automatiquement ce mapping dans le panneau d'aide API (avec sélection/copie désactivée en Ranked pour éviter de copier-coller la doc dans un prompt externe) et dans l'autocomplétion Monaco de la partie.
       - *Reproductibilité & Replays :* archiver le mapping (ou le recalculer depuis `map_seed + engine_version`) côté serveur pour que les vieux matchs restent rejouables et vérifiables.
       - *Calibration du seuil ELO :* n'activer ce modificateur qu'au-delà d'un palier élevé (ex. `ELO >= 1400` ou ligue Diamant+) pour ne jamais pénaliser l'apprentissage des débutants.
     - **Système de « Delta / Diff en adaptation »** : en manche 2/3, encourager l'ajustement du code existant plutôt que la réécriture totale.
  2. **Télémétrie comportementale non-intrusive (Score de suspicion) :**
     - Mesurer côté éditeur : rafales de frappe anormalement régulières/rapides (macro d'auto-type), pertes de focus (`blur` / `visibilitychange`) corrélées à des blocs entiers tapés linéairement sans correction, saut brutal de style/complexité entre deux parties d'un même joueur.
     - **Important :** ne jamais bannir automatiquement sur un signal unique (risque de faux positif pour les joueurs qui utilisent un autre écran pour lire la doc) ; alimenter une **file de revue / score de confiance** ou demander une vérification sur des parties anormales.
  3. **Comparaison inter-joueurs (Plagiat) :**
     - Empreinte structurelle (normalisation AST) entre soumissions Ranked d'un même tournoi ou créneau pour repérer les clones exacts.

### 10.4 Accélérateurs « Méga Pédagogie » à Fort Impact
Pour aller encore plus loin sur l'axe apprentissage :
1. **Debug Visuel & Time-Travel (`game.log(...)`) :**
   - Permettre au joueur d'écrire `game.log("distance =", d)` dans son bot.
   - Dans le replay Canvas, afficher à côté de chaque tour les logs émis par le bot à ce tick exact + un inspecteur d'état (*« Tour 7 : 4 PA restants, pourquoi mon bot n'a pas tiré ? → `LINE_OF_SIGHT_BLOCKED` »*). C'est l'outil pédagogique n°1 pour comprendre ses erreurs.
2. **« Game Review » Automatisé (façon Chess.com) :**
   - À la fin d'un match, générer un résumé automatique calculé directement depuis le `replay_log` :
     - *« 14 PA gaspillés sur le match »*, *« 3 attaques bloquées par un mur »*, *« Tu as terminé 2 tours avec des PM inutilisés loin de la cible »*.
   - Donner **1 conseil actionnable** avec un lien vers le niveau de tutoriel correspondant.
3. **Puzzles Quotidiens (*Daily Coding Puzzles*) :**
   - Sur le modèle des puzzles d'échecs : une situation figée (« Tu es Sniper à 5 PV, l'ennemi a un Bouclier, gagne en 2 tours avec le minimum de lignes »).
   - Jouable en 3 minutes en solo sans attendre de matchmaking, énorme levier de rétention quotidienne.
4. **Pont Débutant Absolue (« Code à Blocs / Snippets Assistés → Python ») :**
   - Avant d'écrire du Python pur dans les tout premiers niveaux du tutoriel, proposer des blocs d'actions/conditions pré-câblés qui affichent en temps réel le code Python équivalent généré en face.
5. **Arbre de Notions Informatiques (Skill Tree) :**
   - Relier chaque Boss / Tutoriel / Puzzle à une notion claire : *Variables*, *Conditions*, *Boucles*, *Fonctions*, *Distance de Manhattan*, *Ligne de vue (LoS — Line of Sight)*, *Machine à états*, *Pathfinding / plus court chemin sur grille (BFS — Breadth-First Search, A\*)*. L'étudiant voit sa fiche de compétences progresser visuellement.

### 10.5 Stockage BDD « Replay par Seed + Versioning Moteur »
Plutôt que de choisir entre *tout supprimer* ou *saturer PostgreSQL* avec des JSONB de 1 Mo :
- **Versionner le moteur (`engine_version`) :** enregistrer le numéro de version du moteur (ex. `"2.1.0"`) sur chaque `match`. Ainsi, un patch d'équilibrage ultérieur ne corrompt jamais l'interprétation d'un ancien match.
- **Compression / Purge intelligente à coût quasi nul :**
  - Si un match est déterministe (`map_seed` + `p1_code` + `p2_code` + `loadout` + `engine_version`), les anciens replays (> 30 jours) peuvent être purgés de leur colonne `replay_log` volumineuse tout en conservant `p1_code`, `p2_code` et `map_seed` (quelques Ko seulement) — permettant soit de consulter les codes historiques, soit de recalculer le replay à la demande si la version moteur correspond encore.
- **Indexation PostgreSQL & TOAST :** séparer les gros `replay_log` dans `match_round` (déjà bien isolés en v1.0) et éviter de les `SELECT` dans les listes d'historique (`/api/matches/history` ne lit que les métadonnées).

### 10.6 Mécaniques Clés d'Équilibrage « Dofus-like »
Lors de la conception des 5 sorts par classe, penser dès le début aux leviers mathématiques qui évitent qu'une classe domine toutes les autres :
- **Portée minimale (`minRange`) et Cooldown (`cooldownTurns`) :** indispensables pour éviter qu'un Sniper spamme son sort le plus fort au corps-à-corps ou à chaque tour sans contrepartie.
- **Sorts « en cloche » vs « LoS stricte » et « en ligne » :** obligent à se positionner sur les axes (comme dans Dofus) plutôt que de toujours rester dans un coin.
- **Statuts structurants :**
  - Poussée (`push`) avec **dégâts de collision** contre un obstacle/bord (synergie énorme avec le placement sur cartes à obstacles).
  - Entrave (`-1` ou `-2 PM`), Poison/Brûlure (DoT), Bouclier/Réduction.
- **Simulateur de Balance Automatisé (CI / Script offline) :** faire tourner un tournoi automatique de bots de référence (Aggro, Kiter, Tanky, Hybrid) sur 500 matchs pour mesurer les taux de victoire par classe avant chaque mise à jour d'équilibrage.

### 10.7 Opportunité B2B / Éducation (Complément aux Cosmétiques)
Au-delà des achats cosmétiques par les joueurs (B2C), l'axe « Méga Pédagogie Gamifiée++ » ouvre un marché **Écoles / IUT / Lycées / Bootcamps / Tech Recruiting** :
- **Espaces Classes Privés :** un enseignant crée une salle privée, choisit les modificateurs (ex. *« Semaine 3 : sans boucle `for`, battez le Boss Tank »*), suit la progression de ses étudiants et organise un **tournoi de fin de module** en direct sur vidéoprojecteur.
- Ce positionnement valorise énormément le projet auprès d'un jury académique (lien direct avec la réalité d'un BUT Informatique / enseignement NSI).

### 10.8 Sécurité, Modération & RGPD
- **Politique stricte de visibilité du code par mode :**
  - **Offline :** code adverse toujours visible (apprentissage, analyse des bots/Boss ou de son propre miroir).
  - **Casual :** code adverse masqué pendant le duel, puis consultable dans l'historique post-match pour apprendre par l'exemple.
  - **Ranked :** **zéro visibilité du code adverse**, ni pendant le BO3, ni dans l'historique ou les replays post-match (l'API `GET /api/matches/:id/rounds` doit filtrer/omettre le champ code de l'adversaire lorsque `match.mode === 'RANKED'`, tout en continuant à renvoyer son propre code au joueur).
- **Zéro toxicité sociale :** privilégier d'abord des **émotes visuelles et messages rapides prédéfinis** (« Bien joué ! », « Belle esquive ! », « Revanche ? ») plutôt qu'un chat texte libre qui demande une modération lourde.
- **Suppression de compte & RGPD :** si un joueur supprime son compte, anonymiser son `username` (« Joueur supprimé ») plutôt que de détruire l'historique ELO et les matchs de ses adversaires.
- **Multi-langages :** conserver un champ `language` (`python`, et potentiellement `javascript` déjà prototypé en v0) dans le schéma des scripts pour ne pas fermer la porte ultérieurement.

---

## 11. Feuille de Route Priorisée (Quick Wins vs Chantiers Structurants)

| Priorité | Lot | Impact Produit / Pédago | Effort | Notes |
|---|---|---|---|---|
| **P1 (Quick Win)** | Landing Page non connectée : Preview live 2 bots + code synchronisé + pages Qui sommes-nous / Classes / CTA | Très élevé | Faible / Moyen | Réutilise le moteur de replay existant + `GET /api/classes` & `GET /api/leaderboard` |
| **P1** | Tutoriel 5–10 niveaux avec bots statiques & templates pré-remplis | Très élevé | Moyen | Contenu JSON/scénarios côté Solo + mode training existant |
| **P1** | Game Review post-match basique + `game.log()` visible dans le replay | Très élevé | Moyen | Exploite directement les événements déjà produits par `MatchLogger` |
| **P2** | Modes **Offline / Casual / Ranked** + Inventaire de scripts + Blocage `paste` en Ranked | Élevé | Moyen | Extension des tables `script` et `match` (`mode`) |
| **P2** | Campagne Solo & Déblocage de classes par **Boss IA** | Très élevé | Moyen | Remplace/complète `mission_progression` |
| **P2** | Modificateurs de partie (HP, cartes, validation AST Python pour contraintes de code) | Élevé | Moyen | Nécessite validation AST côté backend/sandbox |
| **P3 (Chantier S6)** | Refonte Moteur **PA / PM**, cartes `14x10+`, **5 sorts par classe** (loadout 2–3), icônes & recherche équilibrage | Structurant | Élevé | Mise à jour majeure du contrat JS ↔ Python + HUD Canvas |
| **P3 (Chantier S6)** | Éléments dynamiques sur carte (Drops télégraphés + Téléporteurs) | Moyen / Élevé | Moyen | Dépend de la refonte moteur PA/PM |
| **P3 (Chantier S6)** | Anti-triche IA avancé (polymorphisme / obfuscation d'API par `map_seed` à haut ELO + télémétrie d'édition + score de suspicion + détection AST) | Critique pour Ranked | Élevé | À cadrer en S6 avec politique de modération claire |
| **P4** | Social (*Chess.com* : amis, défis, tournois, profils publics), Cosmétiques, Rétention/Purge `replay_log` | Rétention & Business | Moyen / Élevé | Déploiement progressif après stabilisation du gameplay |
