/**
 * Algorithme de ligne de vue (Line of Sight) sur grille 2D en arithmétique entière.
 * Issue #40 : Bloque les tirs lorsqu'un obstacle coupe la trajectoire.
 */

function isValidGridPoint(point) {
  return (
    Boolean(point) &&
    Number.isInteger(point.x) &&
    Number.isInteger(point.y)
  );
}

function isWithinDimensions(point, width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height)) {
    return true;
  }
  return (
    point.x >= 0 && point.x < width && point.y >= 0 && point.y < height
  );
}

/**
 * Calcule les cases intermédiaires traversées par un rayon entre posA et posB
 * ainsi que les paires de cases adjacentes formant des coins diagonaux exacts.
 *
 * @param {{ x: number, y: number }} posA
 * @param {{ x: number, y: number }} posB
 * @returns {{ cells: Array<{ x: number, y: number }>, cornerPairs: Array<Array<{ x: number, y: number }>> }}
 */
export function getLineOfSightTrace(posA, posB) {
  if (!isValidGridPoint(posA) || !isValidGridPoint(posB)) {
    throw new Error('Coordonnées de ligne de vue invalides');
  }

  const dx = posB.x - posA.x;
  const dy = posB.y - posA.y;
  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);
  const sx = Math.sign(dx);
  const sy = Math.sign(dy);

  const cells = [];
  const cornerPairs = [];

  let x = posA.x;
  let y = posA.y;
  let i = 1;
  let j = 1;

  while (x !== posB.x || y !== posB.y) {
    if (i <= absDx && j <= absDy) {
      const lhs = (2 * i - 1) * absDy;
      const rhs = (2 * j - 1) * absDx;

      if (lhs < rhs) {
        x += sx;
        i += 1;
      } else if (rhs < lhs) {
        y += sy;
        j += 1;
      } else {
        cornerPairs.push([
          { x: x + sx, y },
          { x, y: y + sy },
        ]);
        x += sx;
        y += sy;
        i += 1;
        j += 1;
      }
    } else if (i <= absDx) {
      x += sx;
      i += 1;
    } else {
      y += sy;
      j += 1;
    }

    if (x !== posB.x || y !== posB.y) {
      cells.push({ x, y });
    }
  }

  return { cells, cornerPairs };
}

/**
 * Vérifie si la ligne de vue entre posA et posB est dégagée de tout obstacle.
 *
 * @param {{ x: number, y: number }} posA
 * @param {{ x: number, y: number }} posB
 * @param {Object} [options]
 * @param {number} [options.width]
 * @param {number} [options.height]
 * @param {Function} [options.isObstacle]
 * @returns {boolean}
 */
export function hasLineOfSight(
  posA,
  posB,
  { width, height, isObstacle } = {}
) {
  if (!isValidGridPoint(posA) || !isValidGridPoint(posB)) {
    return false;
  }

  if (
    !isWithinDimensions(posA, width, height) ||
    !isWithinDimensions(posB, width, height)
  ) {
    return false;
  }

  if (posA.x === posB.x && posA.y === posB.y) {
    return true;
  }

  if (typeof isObstacle !== 'function') {
    return true;
  }

  const { cells, cornerPairs } = getLineOfSightTrace(posA, posB);

  for (const cell of cells) {
    if (isObstacle(cell.x, cell.y)) {
      return false;
    }
  }

  for (const [cornerA, cornerB] of cornerPairs) {
    if (isObstacle(cornerA.x, cornerA.y) && isObstacle(cornerB.x, cornerB.y)) {
      return false;
    }
  }

  return true;
}
