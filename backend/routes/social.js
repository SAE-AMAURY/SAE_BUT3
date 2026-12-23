import crypto from 'node:crypto';
import { Router } from 'express';
import { pool } from '../db/pool.js';
import { authenticateToken } from '../middleware/auth.js';
import {
  createEmoteService,
  resolvePlayerPresence,
} from '../services/socialPresenceService.js';
import {
  ALLOWED_BRACKET_SIZES,
  advanceBracketWinner,
  generateSingleEliminationBracket,
} from '../services/tournamentService.js';

function parsePositiveInt(value) {
  if (value === undefined || value === null || typeof value === 'boolean') {
    return null;
  }
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0 || String(num) !== String(value)) {
    return null;
  }
  return num;
}

function generateInviteCode() {
  return crypto.randomBytes(4).toString('hex').toUpperCase();
}

const defaultEmoteService = createEmoteService();

/**
 * #188 : GET /api/friends
 */
export function createListFriendsHandler(
  db = pool,
  { registry = null, isPlayerInActiveMatch = null } = {}
) {
  return async (req, res) => {
    const playerId = Number(req.user.player_id);
    try {
      const result = await db.query(
        `SELECT f.friendship_id, f.requester_id, f.addressee_id, f.status,
                u.player_id AS friend_id, u.username, u.elo_rank
         FROM friendship f
         INNER JOIN "user" u
           ON u.player_id = CASE
             WHEN f.requester_id = $1 THEN f.addressee_id
             ELSE f.requester_id
           END
         WHERE f.requester_id = $1 OR f.addressee_id = $1
         ORDER BY f.updated_at DESC`,
        [playerId]
      );
      const friends = (result.rows || []).map((r) => ({
        friendship_id: r.friendship_id,
        status: r.status,
        direction:
          Number(r.requester_id) === playerId ? 'OUTGOING' : 'INCOMING',
        player: {
          player_id: r.friend_id,
          username: r.username,
          elo_rank: r.elo_rank,
          presence:
            r.status === 'ACCEPTED'
              ? resolvePlayerPresence(r.friend_id, {
                  registry,
                  isPlayerInActiveMatch,
                })
              : 'OFFLINE',
        },
      }));
      return res.status(200).json({ friends });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur GET /api/friends:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la récupération des amis.' });
    }
  };
}

/**
 * #188 : POST /api/friends/request
 */
export function createFriendRequestHandler(db = pool) {
  return async (req, res) => {
    const playerId = Number(req.user.player_id);
    const username =
      typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    if (!username) {
      return res
        .status(400)
        .json({ error: 'Le pseudo cible est obligatoire.' });
    }
    try {
      const targetRes = await db.query(
        `SELECT player_id, username FROM "user" WHERE LOWER(username) = LOWER($1)`,
        [username]
      );
      const target = targetRes.rows?.[0];
      if (!target) {
        return res.status(404).json({ error: 'Joueur introuvable.' });
      }
      if (Number(target.player_id) === playerId) {
        return res
          .status(400)
          .json({ error: 'Vous ne pouvez pas vous ajouter vous-même.' });
      }
      const insertRes = await db.query(
        `INSERT INTO friendship (requester_id, addressee_id, status)
         VALUES ($1, $2, 'PENDING')
         ON CONFLICT (requester_id, addressee_id) DO UPDATE SET
           updated_at = CURRENT_TIMESTAMP
         RETURNING friendship_id, requester_id, addressee_id, status`,
        [playerId, target.player_id]
      );
      return res.status(201).json({
        friendship: insertRes.rows?.[0],
        target: { player_id: target.player_id, username: target.username },
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/friends/request:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la demande d’ami.' });
    }
  };
}

/**
 * #188 : POST /api/friends/:id/respond
 */
export function createRespondFriendHandler(db = pool) {
  return async (req, res) => {
    const friendshipId = parsePositiveInt(req.params?.id);
    const action = String(req.body?.action || '').toUpperCase();
    if (friendshipId === null || !['ACCEPT', 'DECLINE'].includes(action)) {
      return res.status(400).json({ error: 'Requête invalide.' });
    }
    const playerId = Number(req.user.player_id);
    try {
      if (action === 'DECLINE') {
        const del = await db.query(
          `DELETE FROM friendship
           WHERE friendship_id = $1 AND addressee_id = $2
           RETURNING friendship_id`,
          [friendshipId, playerId]
        );
        if (!del.rows?.[0]) {
          return res.status(404).json({ error: 'Demande introuvable.' });
        }
        return res.status(200).json({ deleted: true, friendshipId });
      }
      const upd = await db.query(
        `UPDATE friendship
         SET status = 'ACCEPTED', updated_at = CURRENT_TIMESTAMP
         WHERE friendship_id = $1 AND addressee_id = $2 AND status = 'PENDING'
         RETURNING friendship_id, requester_id, addressee_id, status`,
        [friendshipId, playerId]
      );
      if (!upd.rows?.[0]) {
        return res.status(404).json({ error: 'Demande introuvable.' });
      }
      return res.status(200).json({ friendship: upd.rows[0] });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/friends/:id/respond:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la réponse à la demande.' });
    }
  };
}

/**
 * #188 : POST /api/friends/:id/block
 */
export function createBlockFriendHandler(db = pool) {
  return async (req, res) => {
    const targetId = parsePositiveInt(req.params?.id);
    const playerId = Number(req.user.player_id);
    if (targetId === null || targetId === playerId) {
      return res.status(400).json({ error: 'Identifiant joueur invalide.' });
    }
    try {
      const upd = await db.query(
        `INSERT INTO friendship (requester_id, addressee_id, status)
         VALUES ($1, $2, 'BLOCKED')
         ON CONFLICT (requester_id, addressee_id) DO UPDATE SET
           status = 'BLOCKED', updated_at = CURRENT_TIMESTAMP
         RETURNING friendship_id, requester_id, addressee_id, status`,
        [playerId, targetId]
      );
      return res.status(200).json({ friendship: upd.rows?.[0] });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/friends/:id/block:', error);
      }
      return res.status(500).json({ error: 'Erreur lors du blocage.' });
    }
  };
}

/**
 * #189 : GET /api/challenges
 */
export function createListChallengesHandler(db = pool) {
  return async (req, res) => {
    const playerId = Number(req.user.player_id);
    try {
      const result = await db.query(
        `SELECT challenge_id, challenger_id, opponent_id, mode,
                map_config, modifiers, status, parent_match_id, match_id, created_at
         FROM friend_challenge
         WHERE challenger_id = $1 OR opponent_id = $1
         ORDER BY created_at DESC
         LIMIT 50`,
        [playerId]
      );
      return res.status(200).json({ challenges: result.rows || [] });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur GET /api/challenges:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la récupération des défis.' });
    }
  };
}

/**
 * #189 : POST /api/challenges (supporte parent_match_id pour revanche 1 clic)
 */
export function createChallengeFriendHandler(db = pool) {
  return async (req, res) => {
    const challengerId = Number(req.user.player_id);
    const opponentId = parsePositiveInt(
      req.body?.opponent_id ?? req.body?.opponentId
    );
    if (opponentId === null || opponentId === challengerId) {
      return res.status(400).json({ error: 'Adversaire invalide.' });
    }
    const mode = String(req.body?.mode || 'CASUAL').toUpperCase();
    if (!['OFFLINE', 'CASUAL'].includes(mode)) {
      return res
        .status(400)
        .json({ error: 'Mode de défi invalide (OFFLINE ou CASUAL).' });
    }
    const parentMatchId =
      req.body?.parent_match_id !== undefined &&
      req.body?.parent_match_id !== null
        ? parsePositiveInt(req.body.parent_match_id)
        : null;
    const mapConfig =
      req.body?.map_config && typeof req.body.map_config === 'object'
        ? req.body.map_config
        : {};
    const modifiers =
      req.body?.modifiers && typeof req.body.modifiers === 'object'
        ? req.body.modifiers
        : {};

    try {
      const resInsert = await db.query(
        `INSERT INTO friend_challenge (
           challenger_id, opponent_id, mode, map_config, modifiers, parent_match_id
         )
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6)
         RETURNING challenge_id, challenger_id, opponent_id, mode, map_config,
                   modifiers, status, parent_match_id, created_at`,
        [
          challengerId,
          opponentId,
          mode,
          JSON.stringify(mapConfig),
          JSON.stringify(modifiers),
          parentMatchId,
        ]
      );
      return res.status(201).json({
        challenge: resInsert.rows?.[0],
        isRematch: parentMatchId !== null,
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/challenges:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la création du défi.' });
    }
  };
}

/**
 * #189 : POST /api/challenges/:id/respond
 */
export function createRespondChallengeHandler(db = pool) {
  return async (req, res) => {
    const challengeId = parsePositiveInt(req.params?.id);
    const action = String(req.body?.action || '').toUpperCase();
    if (challengeId === null || !['ACCEPT', 'DECLINE'].includes(action)) {
      return res.status(400).json({ error: 'Requête invalide.' });
    }
    const nextStatus = action === 'ACCEPT' ? 'ACCEPTED' : 'DECLINED';
    try {
      const upd = await db.query(
        `UPDATE friend_challenge
         SET status = $1, responded_at = CURRENT_TIMESTAMP
         WHERE challenge_id = $2 AND opponent_id = $3 AND status = 'PENDING'
         RETURNING challenge_id, challenger_id, opponent_id, mode, status, parent_match_id`,
        [nextStatus, challengeId, Number(req.user.player_id)]
      );
      if (!upd.rows?.[0]) {
        return res.status(404).json({ error: 'Défi introuvable.' });
      }
      return res.status(200).json({ challenge: upd.rows[0] });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/challenges/:id/respond:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la réponse au défi.' });
    }
  };
}

/**
 * #190 (PUBLIC) : GET /api/players/:username
 * Ne retourne JAMAIS l'email ni le code source des matchs Ranked.
 */
export function createGetPublicProfileHandler(db = pool) {
  return async (req, res) => {
    const username =
      typeof req.params?.username === 'string'
        ? req.params.username.trim()
        : '';
    if (!username) {
      return res.status(400).json({ error: 'Pseudo invalide.' });
    }
    try {
      const userRes = await db.query(
        `SELECT player_id, username, elo_rank
         FROM "user"
         WHERE LOWER(username) = LOWER($1)`,
        [username]
      );
      const user = userRes.rows?.[0];
      if (!user) {
        return res.status(404).json({ error: 'Profil introuvable.' });
      }

      const [statsRes, badgesRes, pinsRes] = await Promise.all([
        db.query(
          `SELECT
             COALESCE(SUM(CASE WHEN winner_id = $1 THEN 1 ELSE 0 END), 0)::int AS wins,
             COALESCE(SUM(CASE WHEN winner_id IS NOT NULL AND winner_id <> $1 THEN 1 ELSE 0 END), 0)::int AS losses,
             COUNT(*)::int AS matches_played
           FROM match
           WHERE status = 'FINISHED'
             AND (player_1_id = $1 OR player_2_id = $1)`,
          [user.player_id]
        ),
        db.query(
          `SELECT badge_code, label, earned_at
           FROM player_badge
           WHERE player_id = $1
           ORDER BY earned_at DESC`,
          [user.player_id]
        ),
        db.query(
          `SELECT pm.match_id, pm.label, m.mode, m.engine_version,
                  m.score_p1, m.score_p2, m.winner_id, m.finished_at
           FROM pinned_match pm
           INNER JOIN match m ON m.match_id = pm.match_id
           WHERE pm.player_id = $1
           ORDER BY pm.created_at DESC
           LIMIT 5`,
          [user.player_id]
        ),
      ]);

      return res.status(200).json({
        profile: {
          player_id: user.player_id,
          username: user.username,
          elo_rank: user.elo_rank,
        },
        stats: statsRes.rows?.[0] ?? { wins: 0, losses: 0, matches_played: 0 },
        badges: badgesRes.rows || [],
        pinnedReplays: (pinsRes.rows || []).map((p) => ({
          ...p,
          codeHidden: String(p.mode || 'RANKED').toUpperCase() === 'RANKED',
        })),
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur GET /api/players/:username:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la récupération du profil public.' });
    }
  };
}

/**
 * #190 (PUBLIC) : GET /api/spectator/featured
 * Matchs de la semaine sélectionnés sans jamais exposer le code des joueurs.
 */
export function createGetFeaturedMatchesHandler(db = pool) {
  return async (req, res) => {
    try {
      const result = await db.query(
        `SELECT m.match_id, m.mode, m.engine_version, m.score_p1, m.score_p2,
                m.winner_id, m.p1_elo_before, m.p2_elo_before, m.finished_at,
                u1.username AS p1_username, u2.username AS p2_username
         FROM match m
         INNER JOIN "user" u1 ON u1.player_id = m.player_1_id
         INNER JOIN "user" u2 ON u2.player_id = m.player_2_id
         WHERE m.status = 'FINISHED'
         ORDER BY (COALESCE(m.p1_elo_before, 1000) + COALESCE(m.p2_elo_before, 1000)) DESC,
                  m.finished_at DESC
         LIMIT 10`
      );
      return res.status(200).json({
        featured: (result.rows || []).map((r) => ({
          ...r,
          codeHidden: true,
        })),
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur GET /api/spectator/featured:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la récupération des matchs vedettes.' });
    }
  };
}

/**
 * #191 : POST /api/clubs
 */
export function createClubHandler(db = pool) {
  return async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (name.length < 2 || name.length > 80) {
      return res.status(400).json({
        error: 'Le nom du club doit contenir entre 2 et 80 caractères.',
      });
    }
    const description =
      typeof req.body?.description === 'string'
        ? req.body.description.trim().slice(0, 400)
        : '';
    const ownerId = Number(req.user.player_id);
    const inviteCode = generateInviteCode();
    try {
      const clubRes = await db.query(
        `INSERT INTO club (name, description, invite_code, owner_id)
         VALUES ($1, $2, $3, $4)
         RETURNING club_id, name, description, invite_code, owner_id, created_at`,
        [name, description, inviteCode, ownerId]
      );
      const club = clubRes.rows?.[0];
      await db.query(
        `INSERT INTO club_member (club_id, player_id, role)
         VALUES ($1, $2, 'OWNER')
         ON CONFLICT DO NOTHING`,
        [club.club_id, ownerId]
      );
      return res.status(201).json({ club });
    } catch (error) {
      if (error?.code === '23505') {
        return res.status(409).json({ error: 'Ce nom de club existe déjà.' });
      }
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/clubs:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la création du club.' });
    }
  };
}

/**
 * #191 : POST /api/clubs/join
 */
export function createJoinClubHandler(db = pool) {
  return async (req, res) => {
    const code =
      typeof req.body?.invite_code === 'string'
        ? req.body.invite_code.trim().toUpperCase()
        : '';
    if (!code) {
      return res.status(400).json({ error: 'Code d’invitation requis.' });
    }
    try {
      const clubRes = await db.query(
        `SELECT club_id, name FROM club WHERE invite_code = $1`,
        [code]
      );
      const club = clubRes.rows?.[0];
      if (!club) {
        return res.status(404).json({ error: 'Club introuvable.' });
      }
      await db.query(
        `INSERT INTO club_member (club_id, player_id, role)
         VALUES ($1, $2, 'MEMBER')
         ON CONFLICT DO NOTHING`,
        [club.club_id, Number(req.user.player_id)]
      );
      return res.status(200).json({ joined: true, club });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/clubs/join:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de l’adhésion au club.' });
    }
  };
}

/**
 * #191 : GET /api/clubs/:id/leaderboard
 */
export function createClubLeaderboardHandler(db = pool) {
  return async (req, res) => {
    const clubId = parsePositiveInt(req.params?.id);
    if (clubId === null) {
      return res.status(400).json({ error: 'Identifiant de club invalide.' });
    }
    try {
      const resLb = await db.query(
        `SELECT u.player_id, u.username, u.elo_rank, cm.role, cm.joined_at
         FROM club_member cm
         INNER JOIN "user" u ON u.player_id = cm.player_id
         WHERE cm.club_id = $1
         ORDER BY u.elo_rank DESC, u.username ASC`,
        [clubId]
      );
      return res.status(200).json({
        clubId,
        leaderboard: (resLb.rows || []).map((row, idx) => ({
          rank: idx + 1,
          ...row,
        })),
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur GET /api/clubs/:id/leaderboard:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la récupération du classement club.' });
    }
  };
}

/**
 * #191 : POST /api/tournaments
 */
export function createTournamentHandler(db = pool) {
  return async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const bracketSize = Number(req.body?.bracket_size ?? 4);
    if (!name || !ALLOWED_BRACKET_SIZES.includes(bracketSize)) {
      return res.status(400).json({
        error: `Nom requis et taille de bracket parmi ${ALLOWED_BRACKET_SIZES.join(', ')}.`,
      });
    }
    const clubId =
      req.body?.club_id !== undefined && req.body?.club_id !== null
        ? parsePositiveInt(req.body.club_id)
        : null;
    try {
      const tRes = await db.query(
        `INSERT INTO tournament (name, club_id, creator_id, bracket_size)
         VALUES ($1, $2, $3, $4)
         RETURNING tournament_id, name, club_id, creator_id, bracket_size, status, created_at`,
        [name, clubId, Number(req.user.player_id), bracketSize]
      );
      return res.status(201).json({ tournament: tRes.rows?.[0] });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/tournaments:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la création du tournoi.' });
    }
  };
}

/**
 * #191 : POST /api/tournaments/:id/join
 */
export function createJoinTournamentHandler(db = pool) {
  return async (req, res) => {
    const tournamentId = parsePositiveInt(req.params?.id);
    if (tournamentId === null) {
      return res.status(400).json({ error: 'Identifiant tournoi invalide.' });
    }
    try {
      const tRes = await db.query(
        `SELECT tournament_id, bracket_size, status FROM tournament WHERE tournament_id = $1`,
        [tournamentId]
      );
      const t = tRes.rows?.[0];
      if (!t) {
        return res.status(404).json({ error: 'Tournoi introuvable.' });
      }
      if (t.status !== 'OPEN') {
        return res
          .status(409)
          .json({ error: 'Les inscriptions sont closes pour ce tournoi.' });
      }
      await db.query(
        `INSERT INTO tournament_participant (tournament_id, player_id)
         VALUES ($1, $2)
         ON CONFLICT DO NOTHING`,
        [tournamentId, Number(req.user.player_id)]
      );
      return res.status(200).json({ joined: true, tournamentId });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/tournaments/:id/join:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de l’inscription au tournoi.' });
    }
  };
}

/**
 * #191 : POST /api/tournaments/:id/start
 */
export function createStartTournamentHandler(db = pool) {
  return async (req, res) => {
    const tournamentId = parsePositiveInt(req.params?.id);
    if (tournamentId === null) {
      return res.status(400).json({ error: 'Identifiant tournoi invalide.' });
    }
    try {
      const tRes = await db.query(
        `SELECT tournament_id, bracket_size, status, creator_id FROM tournament WHERE tournament_id = $1`,
        [tournamentId]
      );
      const t = tRes.rows?.[0];
      if (!t) {
        return res.status(404).json({ error: 'Tournoi introuvable.' });
      }
      const pRes = await db.query(
        `SELECT tp.player_id, u.username
         FROM tournament_participant tp
         INNER JOIN "user" u ON u.player_id = tp.player_id
         WHERE tp.tournament_id = $1
         ORDER BY u.elo_rank DESC`,
        [tournamentId]
      );
      const bracket = generateSingleEliminationBracket(
        pRes.rows || [],
        t.bracket_size
      );
      await db.query(
        `UPDATE tournament
         SET status = 'IN_PROGRESS', bracket = $1::jsonb, started_at = CURRENT_TIMESTAMP
         WHERE tournament_id = $2`,
        [JSON.stringify(bracket), tournamentId]
      );
      return res
        .status(200)
        .json({ tournamentId, status: 'IN_PROGRESS', bracket });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/tournaments/:id/start:', error);
      }
      return res.status(400).json({ error: error.message });
    }
  };
}

/**
 * #191 : POST /api/tournaments/:id/matches/report
 */
export function createReportTournamentMatchHandler(db = pool) {
  return async (req, res) => {
    const tournamentId = parsePositiveInt(req.params?.id);
    if (tournamentId === null) {
      return res.status(400).json({ error: 'Identifiant tournoi invalide.' });
    }
    const round = parsePositiveInt(req.body?.round);
    const matchIndex = Number(req.body?.match_index ?? req.body?.matchIndex);
    const winnerId = parsePositiveInt(
      req.body?.winner_id ?? req.body?.winnerId
    );
    if (
      round === null ||
      !Number.isInteger(matchIndex) ||
      matchIndex < 0 ||
      winnerId === null
    ) {
      return res.status(400).json({ error: 'Paramètres de match invalides.' });
    }
    try {
      const tRes = await db.query(
        `SELECT tournament_id, bracket FROM tournament WHERE tournament_id = $1`,
        [tournamentId]
      );
      const t = tRes.rows?.[0];
      if (!t) {
        return res.status(404).json({ error: 'Tournoi introuvable.' });
      }
      const nextBracket = advanceBracketWinner(t.bracket, {
        round,
        matchIndex,
        winnerId,
      });
      const finished = nextBracket.championId !== null;
      await db.query(
        `UPDATE tournament
         SET bracket = $1::jsonb,
             status = $2,
             winner_id = $3,
             finished_at = CASE WHEN $2 = 'FINISHED' THEN CURRENT_TIMESTAMP ELSE finished_at END
         WHERE tournament_id = $4`,
        [
          JSON.stringify(nextBracket),
          finished ? 'FINISHED' : 'IN_PROGRESS',
          nextBracket.championId,
          tournamentId,
        ]
      );
      return res.status(200).json({
        tournamentId,
        status: finished ? 'FINISHED' : 'IN_PROGRESS',
        championId: nextBracket.championId,
        bracket: nextBracket,
      });
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
  };
}

/**
 * #192 : GET /api/emotes/catalog (PUBLIC), POST /api/emotes/send, PUT /api/emotes/mute
 */
export function createGetEmotesCatalogHandler(
  emoteService = defaultEmoteService
) {
  return (req, res) =>
    res.status(200).json({
      freeTextAllowed: false,
      emotes: emoteService.getCatalog(),
    });
}

export function createSendEmoteHandler(emoteService = defaultEmoteService) {
  return (req, res) => {
    const result = emoteService.sendEmote({
      senderId: Number(req.user.player_id),
      matchId: req.body?.match_id ?? req.body?.matchId ?? null,
      emoteId: req.body?.emote_id ?? req.body?.emoteId,
      customText: req.body?.text ?? req.body?.message ?? null,
    });
    if (!result.ok) {
      return res.status(result.statusCode).json({
        error: result.error,
        code: result.code,
        ...(result.retryAfterMs !== undefined
          ? { retryAfterMs: result.retryAfterMs }
          : {}),
      });
    }
    return res.status(200).json(result.event);
  };
}

export function createMuteEmotesHandler(emoteService = defaultEmoteService) {
  return (req, res) => {
    const muted = Boolean(req.body?.muted);
    return res
      .status(200)
      .json(emoteService.setMuted(Number(req.user.player_id), muted));
  };
}

const router = Router();

// #188 Amis (JWT par route)
router.get('/friends', authenticateToken, createListFriendsHandler());
router.post(
  '/friends/request',
  authenticateToken,
  createFriendRequestHandler()
);
router.post(
  '/friends/:id/respond',
  authenticateToken,
  createRespondFriendHandler()
);
router.post(
  '/friends/:id/block',
  authenticateToken,
  createBlockFriendHandler()
);

// #189 Défis directs & revanche
router.get('/challenges', authenticateToken, createListChallengesHandler());
router.post('/challenges', authenticateToken, createChallengeFriendHandler());
router.post(
  '/challenges/:id/respond',
  authenticateToken,
  createRespondChallengeHandler()
);

// #190 Profils publics & Spectateur (PUBLIC)
router.get('/players/:username', createGetPublicProfileHandler());
router.get('/spectator/featured', createGetFeaturedMatchesHandler());

// #191 Clubs & Tournois
router.post('/clubs', authenticateToken, createClubHandler());
router.post('/clubs/join', authenticateToken, createJoinClubHandler());
router.get(
  '/clubs/:id/leaderboard',
  authenticateToken,
  createClubLeaderboardHandler()
);
router.post('/tournaments', authenticateToken, createTournamentHandler());
router.post(
  '/tournaments/:id/join',
  authenticateToken,
  createJoinTournamentHandler()
);
router.post(
  '/tournaments/:id/start',
  authenticateToken,
  createStartTournamentHandler()
);
router.post(
  '/tournaments/:id/matches/report',
  authenticateToken,
  createReportTournamentMatchHandler()
);

// #192 Émotes tactiques (catalogue public, envoi/mute JWT)
router.get('/emotes/catalog', createGetEmotesCatalogHandler());
router.post('/emotes/send', authenticateToken, createSendEmoteHandler());
router.put('/emotes/mute', authenticateToken, createMuteEmotesHandler());

export default router;
