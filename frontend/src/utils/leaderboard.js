/**
 * Classement ELO (issue #104), logique pure sans Vue ni DOM :
 * podium, ligne du joueur connecté, pagination et formatage.
 */

const PODIUM_SIZE = 3;
const DEFAULT_LIMIT = 20;
const ELLIPSIS = '…';

/** Lit la réponse de GET /api/leaderboard en tolérant les champs manquants. */
export function normalizeLeaderboard(data) {
  const pagination = data?.pagination ?? {};
  return {
    rows: Array.isArray(data?.leaderboard) ? data.leaderboard : [],
    pagination: {
      page: Number(pagination.page ?? 1),
      limit: Number(pagination.limit ?? DEFAULT_LIMIT),
      total: Number(pagination.total ?? 0),
      totalPages: Number(pagination.totalPages ?? 0),
    },
    myRank: data?.myRank ?? null,
  };
}

/** Page 1 : les 3 premiers vont sur le podium, la suite dans le tableau. */
export function splitPodium(rows, page) {
  if (page !== 1) return { podium: [], table: rows };
  return {
    podium: rows.slice(0, PODIUM_SIZE),
    table: rows.slice(PODIUM_SIZE),
  };
}

/** Position du joueur à épingler sous le tableau s'il n'est pas sur la page. */
export function findPinnedRank(rows, myRank) {
  if (!myRank) return null;
  const onPage = rows.some((r) => r.player_id === myRank.player_id);
  return onPage ? null : myRank;
}

/**
 * Numéros de pagination : première et dernière page, page courante et ses
 * voisines ; une ellipse ne remplace jamais une seule page.
 */
export function pageItems(page, totalPages) {
  if (totalPages <= 0) return [];
  const pages = new Set([1, totalPages]);
  for (let p = page - 1; p <= page + 1; p += 1) {
    if (p >= 1 && p <= totalPages) pages.add(p);
  }
  const sorted = [...pages].sort((a, b) => a - b);

  const items = [];
  for (const p of sorted) {
    const previous = items.at(-1);
    if (typeof previous === 'number' && p - previous === 2) {
      items.push(previous + 1);
    } else if (typeof previous === 'number' && p - previous > 2) {
      items.push(ELLIPSIS);
    }
    items.push(p);
  }
  return items;
}

/** Page demandée dans l'adresse (?page=3), 1 si absente ou invalide. */
export function parsePageQuery(value) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return 1;
  const page = Number(value);
  return page >= 1 ? page : 1;
}

/** Taux de victoire au format français : « 62,5 % ». */
export function formatWinRate(rate) {
  if (rate === null || rate === undefined || Number.isNaN(Number(rate))) {
    return '—';
  }
  const value = Number(rate).toLocaleString('fr-FR', {
    maximumFractionDigits: 1,
  });
  return `${value} %`;
}
