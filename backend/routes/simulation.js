import { Router } from 'express';
import { pool } from '../db/pool.js';
import { authenticateToken } from '../middleware/auth.js';
import {
  createSimulationService,
  SimulationError,
} from '../services/simulationService.js';
import {
  isSandboxEnabled,
  loadSandboxConfig,
} from '../services/sandboxConfig.js';
import {
  createSandboxService,
  SandboxError,
} from '../services/sandboxService.js';

/**
 * Construit le handler Express pour lancer une simulation (sandbox Docker ou moteur interne).
 */
export function createSimulateHandler(db = pool, service = null) {
  let simulationService = service;

  if (!simulationService) {
    if (isSandboxEnabled()) {
      const sandboxConfig = loadSandboxConfig();
      const sandboxService = createSandboxService({ config: sandboxConfig });
      simulationService = createSimulationService({
        db,
        sandboxRunner: (payload) => sandboxService.runMatchInSandbox(payload),
        timeoutMs: sandboxConfig.timeoutMs + 1000,
      });
    } else {
      simulationService = createSimulationService({ db });
    }
  }

  return async (req, res) => {
    try {
      const simulation = await simulationService.runSimulation(req.body);
      return res.status(200).json(simulation);
    } catch (error) {
      if (error instanceof SandboxError) {
        return res.status(error.statusCode).json({
          error: error.message,
          code: error.code,
        });
      }

      if (error instanceof SimulationError) {
        return res.status(error.statusCode).json({ error: error.message });
      }

      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur simulation match:', error);
      }
      return res.status(500).json({
        error: 'Erreur interne lors de la simulation du match.',
      });
    }
  };
}

const router = Router();
router.use(authenticateToken);
router.post('/', createSimulateHandler());

export default router;
