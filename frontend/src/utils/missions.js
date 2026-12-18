/**
 * Logique pure des missions (issue #64) : met en forme la réponse de
 * GET /api/missions/me pour la vue (progression, statut, classe débloquée).
 */

/** Une classe débloquée depuis moins de ce délai est mise en avant. */
export const RECENT_UNLOCK_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_FORMAT = new Intl.DateTimeFormat('fr-FR', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

function toClass(raw) {
  if (!raw?.class_id) return null;
  return { id: Number(raw.class_id), name: raw.name ?? 'Classe inconnue' };
}

export function describeMission(raw, now = new Date()) {
  const required = Math.max(1, Number(raw.required_wins) || 1);
  const completed = Boolean(raw.completed);
  const current = completed
    ? required
    : Math.min(required, Math.max(0, Number(raw.current_wins) || 0));

  const serverPercent = Number(raw.progress_percent);
  const percent = completed
    ? 100
    : Math.min(
        100,
        Math.max(
          0,
          Number.isFinite(serverPercent)
            ? serverPercent
            : Math.round((current / required) * 100)
        )
      );

  const completedAt = raw.completed_at ? new Date(raw.completed_at) : null;
  const validDate = completedAt && !Number.isNaN(completedAt.getTime());
  const isRecent =
    completed &&
    validDate &&
    now.getTime() - completedAt.getTime() < RECENT_UNLOCK_DAYS * DAY_MS;

  const condition = toClass(raw.conditional_class);

  return {
    id: Number(raw.mission_id),
    description: raw.description ?? '',
    current,
    required,
    percent,
    completed,
    statusLabel: completed ? 'Complétée' : 'En cours',
    progressLabel: `${current} / ${required} victoire${required > 1 ? 's' : ''}`,
    conditionLabel: condition ? `Avec la classe ${condition.name}` : null,
    reward: toClass(raw.reward_class),
    completedAt: validDate ? completedAt : null,
    completedLabel:
      completed && validDate ? DATE_FORMAT.format(completedAt) : null,
    isRecent: Boolean(isRecent),
  };
}

export function summarizeMissions(missions) {
  return {
    completed: missions.filter((m) => m.completed).length,
    total: missions.length,
  };
}

/** Classes gagnées par des missions récentes, la plus récente en premier. */
export function recentUnlocks(missions) {
  return missions
    .filter((m) => m.isRecent && m.reward)
    .sort((a, b) => b.completedAt - a.completedAt)
    .map((m) => ({
      ...m.reward,
      missionId: m.id,
      completedLabel: m.completedLabel,
    }));
}
