import { Router } from 'express';
import { pool } from '../db/pool.js';
import { authenticateToken } from '../middleware/auth.js';
import {
  buildProjectorTournamentView,
  generateClassroomInviteCode,
  summarizeClassroomProgress,
  validateWeeklyAssignment,
} from '../services/classroomService.js';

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

/**
 * #196 : POST /api/classrooms
 */
export function createClassroomHandler(db = pool) {
  return async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (name.length < 3 || name.length > 100) {
      return res.status(400).json({
        error: 'Le nom de la classe doit contenir entre 3 et 100 caractères.',
      });
    }
    const description =
      typeof req.body?.description === 'string'
        ? req.body.description.trim().slice(0, 500)
        : '';
    const teacherId = Number(req.user.player_id);
    const inviteCode = generateClassroomInviteCode();

    try {
      const clsRes = await db.query(
        `INSERT INTO classroom (name, description, teacher_id, invite_code)
         VALUES ($1, $2, $3, $4)
         RETURNING classroom_id, name, description, teacher_id, invite_code, created_at`,
        [name, description, teacherId, inviteCode]
      );
      const classroom = clsRes.rows?.[0];
      await db.query(
        `INSERT INTO classroom_member (classroom_id, player_id, role)
         VALUES ($1, $2, 'TEACHER')
         ON CONFLICT DO NOTHING`,
        [classroom.classroom_id, teacherId]
      );
      return res.status(201).json({ classroom });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/classrooms:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la création de la salle.' });
    }
  };
}

/**
 * #196 : POST /api/classrooms/join
 */
export function createJoinClassroomHandler(db = pool) {
  return async (req, res) => {
    const inviteCode =
      typeof req.body?.invite_code === 'string'
        ? req.body.invite_code.trim().toUpperCase()
        : '';
    if (!inviteCode) {
      return res.status(400).json({ error: 'Code d’invitation requis.' });
    }
    try {
      const clsRes = await db.query(
        `SELECT classroom_id, name, description FROM classroom WHERE invite_code = $1`,
        [inviteCode]
      );
      const classroom = clsRes.rows?.[0];
      if (!classroom) {
        return res.status(404).json({ error: 'Salle de classe introuvable.' });
      }
      await db.query(
        `INSERT INTO classroom_member (classroom_id, player_id, role)
         VALUES ($1, $2, 'STUDENT')
         ON CONFLICT DO NOTHING`,
        [classroom.classroom_id, Number(req.user.player_id)]
      );
      return res.status(200).json({ joined: true, classroom });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/classrooms/join:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de l’inscription à la salle.' });
    }
  };
}

/**
 * #196 : POST /api/classrooms/:id/assignments (enseignant uniquement)
 */
export function createAssignmentHandler(db = pool) {
  return async (req, res) => {
    const classroomId = parsePositiveInt(req.params?.id);
    if (classroomId === null) {
      return res.status(400).json({ error: 'Identifiant de salle invalide.' });
    }
    const validation = validateWeeklyAssignment(req.body);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.error });
    }

    try {
      const clsRes = await db.query(
        `SELECT classroom_id, teacher_id FROM classroom WHERE classroom_id = $1`,
        [classroomId]
      );
      const classroom = clsRes.rows?.[0];
      if (!classroom) {
        return res.status(404).json({ error: 'Salle introuvable.' });
      }
      if (Number(classroom.teacher_id) !== Number(req.user.player_id)) {
        return res
          .status(403)
          .json({ error: 'Réservé à l’enseignant de la salle.' });
      }

      const d = validation.data;
      const insRes = await db.query(
        `INSERT INTO classroom_assignment (
           classroom_id, title, description, week_number, ast_constraints, due_at
         )
         VALUES ($1, $2, $3, $4, $5::jsonb, $6)
         RETURNING assignment_id, classroom_id, title, description, week_number,
                   ast_constraints, due_at, created_at`,
        [
          classroomId,
          d.title,
          d.description,
          d.weekNumber,
          JSON.stringify(d.astConstraints),
          d.dueAt,
        ]
      );
      return res.status(201).json({ assignment: insRes.rows?.[0] });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/classrooms/:id/assignments:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la création de l’exercice.' });
    }
  };
}

/**
 * #196 : POST /api/classrooms/:id/assignments/:assignmentId/submit
 */
export function createSubmitAssignmentHandler(db = pool) {
  return async (req, res) => {
    const classroomId = parsePositiveInt(req.params?.id);
    const assignmentId = parsePositiveInt(req.params?.assignmentId);
    const code = req.body?.code_content ?? req.body?.code;
    if (classroomId === null || assignmentId === null) {
      return res.status(400).json({ error: 'Identifiants invalides.' });
    }
    if (typeof code !== 'string' || !code.trim()) {
      return res.status(400).json({ error: 'Code de soumission requis.' });
    }
    try {
      const subRes = await db.query(
        `INSERT INTO classroom_submission (assignment_id, player_id, code_content, status)
         VALUES ($1, $2, $3, 'SUBMITTED')
         ON CONFLICT (assignment_id, player_id) DO UPDATE SET
           code_content = EXCLUDED.code_content,
           status = 'SUBMITTED',
           submitted_at = CURRENT_TIMESTAMP
         RETURNING submission_id, assignment_id, player_id, status, submitted_at`,
        [assignmentId, Number(req.user.player_id), code]
      );
      return res.status(200).json({ submission: subRes.rows?.[0] });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur soumission exercice B2B:', error);
      }
      return res.status(500).json({ error: 'Erreur lors de la soumission.' });
    }
  };
}

/**
 * #196 : GET /api/classrooms/:id/progress (enseignant uniquement)
 */
export function createClassroomProgressHandler(db = pool) {
  return async (req, res) => {
    const classroomId = parsePositiveInt(req.params?.id);
    if (classroomId === null) {
      return res.status(400).json({ error: 'Identifiant de salle invalide.' });
    }
    try {
      const clsRes = await db.query(
        `SELECT classroom_id, name, teacher_id FROM classroom WHERE classroom_id = $1`,
        [classroomId]
      );
      const classroom = clsRes.rows?.[0];
      if (!classroom) {
        return res.status(404).json({ error: 'Salle introuvable.' });
      }
      if (Number(classroom.teacher_id) !== Number(req.user.player_id)) {
        return res
          .status(403)
          .json({ error: 'Réservé à l’enseignant de la salle.' });
      }

      const [studentsRes, assignmentsRes, submissionsRes] = await Promise.all([
        db.query(
          `SELECT u.player_id, u.username, u.elo_rank
           FROM classroom_member cm
           INNER JOIN "user" u ON u.player_id = cm.player_id
           WHERE cm.classroom_id = $1 AND cm.role = 'STUDENT'`,
          [classroomId]
        ),
        db.query(
          `SELECT assignment_id, title, week_number, due_at
           FROM classroom_assignment
           WHERE classroom_id = $1
           ORDER BY week_number ASC, assignment_id ASC`,
          [classroomId]
        ),
        db.query(
          `SELECT cs.assignment_id, cs.player_id, cs.status, cs.score
           FROM classroom_submission cs
           INNER JOIN classroom_assignment ca ON ca.assignment_id = cs.assignment_id
           WHERE ca.classroom_id = $1`,
          [classroomId]
        ),
      ]);

      return res.status(200).json({
        classroom: {
          classroom_id: classroom.classroom_id,
          name: classroom.name,
        },
        ...summarizeClassroomProgress({
          students: studentsRes.rows || [],
          assignments: assignmentsRes.rows || [],
          submissions: submissionsRes.rows || [],
        }),
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur GET /api/classrooms/:id/progress:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors du calcul de progression.' });
    }
  };
}

/**
 * #196 : GET /api/classrooms/:id/projector (mode tournoi vidéoprojecteur)
 */
export function createClassroomProjectorHandler(db = pool) {
  return async (req, res) => {
    const classroomId = parsePositiveInt(req.params?.id);
    if (classroomId === null) {
      return res.status(400).json({ error: 'Identifiant de salle invalide.' });
    }
    try {
      const clsRes = await db.query(
        `SELECT classroom_id, name, teacher_id FROM classroom WHERE classroom_id = $1`,
        [classroomId]
      );
      const classroom = clsRes.rows?.[0];
      if (!classroom) {
        return res.status(404).json({ error: 'Salle introuvable.' });
      }
      const studentsRes = await db.query(
        `SELECT u.player_id, u.username, u.elo_rank
         FROM classroom_member cm
         INNER JOIN "user" u ON u.player_id = cm.player_id
         WHERE cm.classroom_id = $1 AND cm.role = 'STUDENT'
         ORDER BY u.elo_rank DESC`,
        [classroomId]
      );
      const tourRes = await db.query(
        `SELECT tournament_id, name, status, bracket_size, bracket, winner_id
         FROM tournament
         WHERE creator_id = $1
         ORDER BY created_at DESC
         LIMIT 1`,
        [classroom.teacher_id]
      );
      return res.status(200).json(
        buildProjectorTournamentView({
          classroom,
          tournament: tourRes.rows?.[0] ?? null,
          standings: studentsRes.rows || [],
        })
      );
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur GET /api/classrooms/:id/projector:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la vue vidéoprojecteur.' });
    }
  };
}

const router = Router();

router.post('/classrooms', authenticateToken, createClassroomHandler());
router.post(
  '/classrooms/join',
  authenticateToken,
  createJoinClassroomHandler()
);
router.post(
  '/classrooms/:id/assignments',
  authenticateToken,
  createAssignmentHandler()
);
router.post(
  '/classrooms/:id/assignments/:assignmentId/submit',
  authenticateToken,
  createSubmitAssignmentHandler()
);
router.get(
  '/classrooms/:id/progress',
  authenticateToken,
  createClassroomProgressHandler()
);
router.get(
  '/classrooms/:id/projector',
  authenticateToken,
  createClassroomProjectorHandler()
);

export default router;
