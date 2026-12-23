import crypto from 'node:crypto';

/**
 * Logique métier des Espaces Classes Privés B2B (Issue #196).
 */
export function generateClassroomInviteCode() {
  return `CLS-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

export function validateWeeklyAssignment(payload = {}) {
  const title = typeof payload?.title === 'string' ? payload.title.trim() : '';
  if (title.length < 3 || title.length > 120) {
    return {
      valid: false,
      error: 'Le titre du défi doit contenir entre 3 et 120 caractères.',
    };
  }
  const weekNumber =
    payload?.week_number !== undefined && payload?.week_number !== null
      ? Number(payload.week_number)
      : 1;
  if (!Number.isInteger(weekNumber) || weekNumber < 1 || weekNumber > 52) {
    return {
      valid: false,
      error: 'Le numéro de semaine doit être compris entre 1 et 52.',
    };
  }
  const astConstraints =
    payload?.ast_constraints &&
    typeof payload.ast_constraints === 'object' &&
    !Array.isArray(payload.ast_constraints)
      ? payload.ast_constraints
      : {};

  return {
    valid: true,
    data: {
      title,
      description:
        typeof payload?.description === 'string'
          ? payload.description.trim().slice(0, 1000)
          : '',
      weekNumber,
      astConstraints,
      dueAt: payload?.due_at ?? null,
    },
  };
}

/**
 * Agrège la progression des étudiants sur les défis hebdomadaires de la classe.
 */
export function summarizeClassroomProgress({
  students = [],
  assignments = [],
  submissions = [],
} = {}) {
  const totalAssignments = assignments.length;
  const byStudent = new Map();

  for (const sub of submissions) {
    const sid = Number(sub.player_id);
    if (!byStudent.has(sid)) {
      byStudent.set(sid, []);
    }
    byStudent.get(sid).push(sub);
  }

  const rows = students.map((st) => {
    const sid = Number(st.player_id);
    const stuSubs = byStudent.get(sid) || [];
    const passedCount = stuSubs.filter((s) => s.status === 'PASSED').length;
    const submittedCount = stuSubs.length;
    const completionPercent =
      totalAssignments > 0
        ? Math.round((submittedCount / totalAssignments) * 100)
        : 0;
    return {
      player_id: sid,
      username: st.username,
      elo_rank: st.elo_rank ?? 1000,
      submittedCount,
      passedCount,
      totalAssignments,
      completionPercent,
    };
  });

  rows.sort(
    (a, b) =>
      b.passedCount - a.passedCount || b.completionPercent - a.completionPercent
  );

  return {
    totalStudents: students.length,
    totalAssignments,
    students: rows,
  };
}

/**
 * Construit une vue épurée pour vidéoprojecteur (mode tournoi fin de module),
 * sans aucune donnée personnelle sensible (email, code source).
 */
export function buildProjectorTournamentView({
  classroom,
  tournament = null,
  standings = [],
} = {}) {
  return {
    projectorMode: true,
    classroomName: classroom?.name ?? 'Classe privée',
    classroomId: classroom?.classroom_id ?? null,
    standings: standings.map((s, idx) => ({
      rank: idx + 1,
      username: s.username,
      elo_rank: s.elo_rank ?? 1000,
      passedCount: s.passedCount ?? 0,
    })),
    tournament: tournament
      ? {
          tournament_id: tournament.tournament_id,
          name: tournament.name,
          status: tournament.status,
          bracket_size: tournament.bracket_size,
          bracket: tournament.bracket,
          winner_id: tournament.winner_id ?? null,
        }
      : null,
  };
}
