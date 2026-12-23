import crypto from 'node:crypto';

/**
 * Détection de plagiat inter-joueurs par empreinte AST normalisée (Issue #185).
 * Alpha-renommage des identifiants utilisateurs + hachage SHA-256 + Jaccard 3-gram.
 */
export const PLAGIARISM_SIMILARITY_THRESHOLD = 0.85;
export const MIN_TOKENS_FOR_PLAGIARISM = 15;

const PYTHON_KEYWORDS = new Set([
  'False',
  'None',
  'True',
  'and',
  'as',
  'assert',
  'async',
  'await',
  'break',
  'class',
  'continue',
  'def',
  'del',
  'elif',
  'else',
  'except',
  'finally',
  'for',
  'from',
  'global',
  'if',
  'import',
  'in',
  'is',
  'lambda',
  'nonlocal',
  'not',
  'or',
  'pass',
  'raise',
  'return',
  'try',
  'while',
  'with',
  'yield',
  'on_tick',
]);

const TOKEN_REGEX =
  /("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b\d+(?:\.\d+)?\b|[A-Za-z_][A-Za-z0-9_]*|==|!=|<=|>=|\/\/|\*\*|[+\-*/%()[\]{}:,.;=<>])/g;

function buildShingles(tokens, size = 3) {
  if (!Array.isArray(tokens) || tokens.length === 0) {
    return [];
  }
  if (tokens.length < size) {
    return [tokens.join(' ')];
  }
  const set = new Set();
  for (let i = 0; i <= tokens.length - size; i += 1) {
    set.add(tokens.slice(i, i + size).join(' '));
  }
  return Array.from(set).sort();
}

/**
 * Normalise un script Python en suite de tokens structurels alpha-renommés
 * (insensible aux commentaires, espaces, valeurs littérales et noms de variables).
 */
export function normalizePythonCodeToAstFingerprint(code) {
  if (typeof code !== 'string' || !code.trim()) {
    return {
      astHash: crypto.createHash('sha256').update('').digest('hex'),
      nodeCount: 0,
      tokens: [],
      shingles: [],
    };
  }

  const idMap = new Map();
  const tokens = [];
  const indentStack = [0];

  const lines = code.split(/\r?\n/);
  for (const rawLine of lines) {
    // Retire commentaires hors chaînes simples
    const withoutComment = rawLine.replace(/#.*$/, '');
    if (!withoutComment.trim()) {
      continue;
    }

    const indent = withoutComment.match(/^\s*/)[0].length;
    const prevIndent = indentStack[indentStack.length - 1];
    if (indent > prevIndent) {
      indentStack.push(indent);
      tokens.push('INDENT');
    } else {
      while (
        indentStack.length > 1 &&
        indent < indentStack[indentStack.length - 1]
      ) {
        indentStack.pop();
        tokens.push('DEDENT');
      }
    }

    const matches = withoutComment.match(TOKEN_REGEX) || [];
    let prevRawToken = null;
    for (const raw of matches) {
      let normalized;
      if (raw.startsWith('"') || raw.startsWith("'")) {
        normalized = 'STR';
      } else if (/^\d/.test(raw)) {
        normalized = 'NUM';
      } else if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(raw)) {
        if (PYTHON_KEYWORDS.has(raw)) {
          normalized = `KW:${raw}`;
        } else if (prevRawToken === '.') {
          normalized = `ATTR:${raw}`;
        } else {
          if (!idMap.has(raw)) {
            idMap.set(raw, `ID_${idMap.size}`);
          }
          normalized = idMap.get(raw);
        }
      } else {
        normalized = raw;
      }
      tokens.push(normalized);
      prevRawToken = raw;
    }
    tokens.push('NEWLINE');
  }

  while (indentStack.length > 1) {
    indentStack.pop();
    tokens.push('DEDENT');
  }

  const astHash = crypto
    .createHash('sha256')
    .update(tokens.join('|'))
    .digest('hex');
  const shingles = buildShingles(tokens, 3);

  return {
    astHash,
    nodeCount: tokens.length,
    tokens,
    shingles,
  };
}

/**
 * Calcule la similarité exacte (SHA-256) et Jaccard (3-grams) entre deux empreintes.
 */
export function computeFingerprintSimilarity(fpA, fpB) {
  if (!fpA || !fpB) {
    return { exactMatch: false, jaccardSimilarity: 0, similarity: 0 };
  }

  const hashA = fpA.astHash ?? fpA.ast_hash;
  const hashB = fpB.astHash ?? fpB.ast_hash;
  const exactMatch = Boolean(hashA && hashB && hashA === hashB);

  const setA = new Set(Array.isArray(fpA.shingles) ? fpA.shingles : []);
  const setB = new Set(Array.isArray(fpB.shingles) ? fpB.shingles : []);

  let jaccardSimilarity = 0;
  if (setA.size === 0 && setB.size === 0) {
    jaccardSimilarity = exactMatch ? 1 : 0;
  } else if (setA.size > 0 && setB.size > 0) {
    let intersection = 0;
    for (const item of setA) {
      if (setB.has(item)) intersection += 1;
    }
    const union = setA.size + setB.size - intersection;
    jaccardSimilarity =
      union > 0 ? Number((intersection / union).toFixed(4)) : 0;
  }

  return {
    exactMatch,
    jaccardSimilarity,
    similarity: exactMatch ? 1 : jaccardSimilarity,
  };
}

/**
 * Sauvegarde l'empreinte d'une soumission et recherche des clones chez d'autres joueurs.
 * Enfile une revue modération (jamais d'auto-ban) en cas de clone détecté.
 */
export async function scanSubmissionForPlagiarism(
  db,
  {
    playerId,
    matchId = null,
    roundNumber = 1,
    mode = 'RANKED',
    code,
    threshold = PLAGIARISM_SIMILARITY_THRESHOLD,
    minTokens = MIN_TOKENS_FOR_PLAGIARISM,
  }
) {
  const safeMode = String(mode || 'RANKED').toUpperCase();
  const fingerprint = normalizePythonCodeToAstFingerprint(code);

  const insertRes = await db.query(
    `INSERT INTO submission_ast_fingerprint (
       match_id, player_id, round_number, mode,
       ast_hash, node_count, normalized_tokens, shingles
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)
     RETURNING fingerprint_id`,
    [
      matchId,
      playerId,
      roundNumber,
      safeMode,
      fingerprint.astHash,
      fingerprint.nodeCount,
      JSON.stringify(fingerprint.tokens),
      JSON.stringify(fingerprint.shingles),
    ]
  );

  const fingerprintId = insertRes.rows?.[0]?.fingerprint_id ?? null;

  if (fingerprint.nodeCount < minTokens) {
    return {
      fingerprintId,
      astHash: fingerprint.astHash,
      nodeCount: fingerprint.nodeCount,
      flagged: false,
      reviewQueued: false,
      reviewId: null,
      autoBanned: false,
      matches: [],
    };
  }

  const candidatesRes = await db.query(
    `SELECT fingerprint_id, match_id, player_id, round_number, ast_hash, node_count, shingles
     FROM submission_ast_fingerprint
     WHERE player_id <> $1
       AND node_count >= $2
     ORDER BY created_at DESC
     LIMIT 200`,
    [playerId, minTokens]
  );

  const matches = [];
  for (const row of candidatesRes.rows || []) {
    const sim = computeFingerprintSimilarity(fingerprint, {
      astHash: row.ast_hash,
      shingles: row.shingles,
    });
    if (sim.similarity >= threshold) {
      matches.push({
        fingerprintId: row.fingerprint_id,
        matchId: row.match_id,
        playerId: row.player_id,
        roundNumber: row.round_number,
        exactMatch: sim.exactMatch,
        jaccardSimilarity: sim.jaccardSimilarity,
        similarity: sim.similarity,
      });
    }
  }

  matches.sort((a, b) => b.similarity - a.similarity);

  let reviewId = null;
  const flagged = matches.length > 0;
  if (flagged) {
    const topMatch = matches[0];
    const score = Math.min(100, Math.round(topMatch.similarity * 100));
    const severity = score >= 95 ? 'HIGH' : 'MEDIUM';
    const signals = [
      {
        code: topMatch.exactMatch
          ? 'AST_EXACT_CLONE'
          : 'AST_HIGH_SIMILARITY_CLONE',
        similarity: topMatch.similarity,
        otherPlayerId: topMatch.playerId,
        otherMatchId: topMatch.matchId,
        astHash: fingerprint.astHash,
      },
    ];
    const revRes = await db.query(
      `INSERT INTO anticheat_review_queue (
         player_id, match_id, source_type, suspicion_score,
         severity, status, signals, auto_banned
       )
       VALUES ($1, $2, 'AST_PLAGIARISM', $3, $4, 'PENDING', $5::jsonb, FALSE)
       RETURNING review_id`,
      [playerId, matchId, score, severity, JSON.stringify(signals)]
    );
    reviewId = revRes.rows?.[0]?.review_id ?? null;
  }

  return {
    fingerprintId,
    astHash: fingerprint.astHash,
    nodeCount: fingerprint.nodeCount,
    flagged,
    reviewQueued: flagged,
    reviewId,
    autoBanned: false,
    matches,
  };
}
