import http from 'node:http';
import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { pool } from './db/pool.js';
import authRouter from './routes/auth.js';
import arenaRouter, { classesRouter } from './routes/arena.js';
import scriptsRouter from './routes/scripts.js';
import simulationRouter from './routes/simulation.js';
import leaderboardRouter from './routes/leaderboard.js';
import metaRouter from './routes/meta.js';
import pedagogyRouter from './routes/pedagogy.js';
import anticheatRouter from './routes/anticheat.js';
import retentionRouter from './routes/retention.js';
import socialRouter from './routes/social.js';
import cosmeticsRouter from './routes/cosmetics.js';
import b2bRouter from './routes/b2b.js';
import { createCorsOptions } from './middleware/corsConfig.js';
import { createDefaultRateLimiters } from './middleware/rateLimit.js';
import { createSocketServer } from './services/socketServer.js';
import { createSocketRegistry } from './services/socketRegistry.js';
import {
  createMatchmakingQueue,
  createMatchmakingQueueController,
} from './services/matchmakingQueue.js';
import { createMatchRepository } from './services/matchRepository.js';
import { createMatchmakingService } from './services/matchmakingService.js';
import { createMatchSocketHandler } from './services/matchSocketHandler.js';
import {
  TIMER_PHASES,
  createMatchTimerManager,
} from './services/matchTimer.js';
import { createMatchSubmissionHandler } from './services/matchSubmissionHandler.js';
import { createMatchLoadoutHandler } from './services/matchLoadoutHandler.js';
import { createMatchOrchestrator } from './services/matchOrchestrator.js';
import { createEloPersistenceService } from './services/eloPersistenceService.js';
import { createMissionService } from './services/missionService.js';
import { isSandboxEnabled } from './services/sandboxConfig.js';
import { createSandboxService } from './services/sandboxService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const app = express();
const PORT = process.env.BACKEND_PORT || 3000;
const { authLimiter, simulateLimiter, apiLimiter } =
  createDefaultRateLimiters();

app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.use(cors(createCorsOptions()));
app.use(express.json({ limit: '256kb' }));

// OpenAPI documentation endpoint (désactivé par défaut en production)
const swaggerPath = path.resolve(__dirname, 'swagger.json');
let swaggerDoc = null;
if (fs.existsSync(swaggerPath)) {
  swaggerDoc = JSON.parse(fs.readFileSync(swaggerPath, 'utf8'));
}

function isSwaggerEnabled() {
  return (
    process.env.NODE_ENV !== 'production' ||
    process.env.ENABLE_SWAGGER === 'true'
  );
}

app.get('/api-docs/swagger.json', (req, res) => {
  if (!isSwaggerEnabled() || !swaggerDoc) {
    return res.status(404).json({ error: 'Documentation non trouvée' });
  }
  return res.json(swaggerDoc);
});

app.get('/api-docs', (req, res) => {
  if (!isSwaggerEnabled()) {
    return res.status(404).json({ error: 'Documentation non trouvée' });
  }
  return res.type('html').send(`<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8">
  <title>CodeArena API Docs</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
  <style>body { margin: 0; background: #0f172a; }</style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
  <script>
    window.onload = () => {
      window.ui = SwaggerUIBundle({
        url: '/api-docs/swagger.json',
        dom_id: '#swagger-ui',
      });
    };
  </script>
</body>
</html>`);
});

// Health check endpoint
app.get('/health', async (req, res) => {
  try {
    const dbRes = await pool.query('SELECT NOW()');
    res.json({
      status: 'UP',
      timestamp: dbRes.rows[0].now,
      database: 'Connected',
    });
  } catch (error) {
    const details =
      process.env.NODE_ENV === 'production' ? 'Unavailable' : error.message;
    res.status(500).json({ status: 'DOWN', database: details });
  }
});

// Application routes + rate-limiting
app.use('/auth/login', authLimiter);
app.use('/auth/register', authLimiter);
app.use('/auth', authRouter);
app.use('/classes', apiLimiter, classesRouter);
app.use('/scripts', apiLimiter, scriptsRouter);
app.use('/api/scripts', apiLimiter, scriptsRouter);
app.use('/simulate', simulateLimiter, simulationRouter);
app.use('/api/simulate', simulateLimiter, simulationRouter);
app.use('/leaderboard', apiLimiter, leaderboardRouter);
app.use('/api/leaderboard', apiLimiter, leaderboardRouter);
app.use('/api', apiLimiter, retentionRouter);
app.use('/api', apiLimiter, metaRouter);
app.use('/api', apiLimiter, socialRouter);
app.use('/api', apiLimiter, cosmeticsRouter);
app.use('/api', apiLimiter, b2bRouter);
app.use('/api', apiLimiter, pedagogyRouter);
app.use('/api', apiLimiter, anticheatRouter);
app.use('/api', apiLimiter, arenaRouter);

// Gestion propre des erreurs de parsing JSON ou de taille excessive
app.use((err, req, res, next) => {
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Corps JSON invalide.' });
  }
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Charge utile trop volumineuse.' });
  }
  return next(err);
});

let server = null;
let io = null;
let socketRegistry = null;
let matchmakingQueue = null;
let matchmakingService = null;
let matchSocketHandler = null;
let matchTimerManager = null;
let matchSubmissionHandler = null;
let matchLoadoutHandler = null;
let matchOrchestrator = null;
let eloPersistenceService = null;
let missionService = null;

if (process.env.NODE_ENV !== 'test') {
  server = http.createServer(app);
  socketRegistry = createSocketRegistry();
  matchmakingQueue = createMatchmakingQueue();
  const matchRepository = createMatchRepository();
  let queueController = null;

  const socketSetup = createSocketServer(server, {
    registry: socketRegistry,
    onConnection(socket, user) {
      queueController?.attachSocket(socket, user);
      matchSocketHandler?.attachSocket(socket, user);
      matchLoadoutHandler?.attachSocket(socket, user);
      matchSubmissionHandler?.attachSocket(socket, user);
    },
    onDisconnect(socket, user) {
      queueController?.handleDisconnect(socket, user);
      matchSubmissionHandler?.handleDisconnect(socket, user);
    },
  });
  io = socketSetup.io;
  matchSocketHandler = createMatchSocketHandler({
    io,
    registry: socketRegistry,
    onBothPlayersReady(session) {
      matchOrchestrator?.startMatch(session.matchId);
    },
    onPlayerReconnected(session, playerId) {
      matchSubmissionHandler?.handlePlayerReconnected(
        session.matchId,
        playerId
      );
    },
  });
  matchTimerManager = createMatchTimerManager({
    io,
    matchSocketHandler,
  });
  matchSubmissionHandler = createMatchSubmissionHandler({
    matchSocketHandler,
    matchTimerManager,
    registry: socketRegistry,
    onBothPlayersLocked(evt) {
      matchOrchestrator?.handleRoundLocked(evt);
    },
    onPlayerForfeit(evt) {
      matchOrchestrator?.handleForfeit(evt);
    },
  });
  matchLoadoutHandler = createMatchLoadoutHandler({
    matchSocketHandler,
    matchTimerManager,
    matchRepository,
    onBothLoadoutsLocked(evt) {
      matchOrchestrator?.handleLoadoutsComplete(evt);
    },
  });
  eloPersistenceService = createEloPersistenceService({ dbPool: pool });
  missionService = createMissionService({ db: pool });
  matchOrchestrator = createMatchOrchestrator({
    io,
    matchSocketHandler,
    matchTimerManager,
    matchSubmissionHandler,
    matchLoadoutHandler,
    matchRepository,
    async onMatchFinalize({ matchId, winnerId, scores, session }) {
      const eloRes = await eloPersistenceService.persistMatchResult({
        matchId,
        winnerId,
        scores,
      });

      let missionsUpdated = [];
      let unlockedClasses = [];
      if (!eloRes.alreadyFinalized) {
        try {
          const missionRes = await missionService.processMatchMissions({
            matchId,
            winnerId,
            player1Id: session.player1.playerId,
            player2Id: session.player2.playerId,
            p1ClassId: session.player1.classId,
            p2ClassId: session.player2.classId,
          });
          missionsUpdated = missionRes.missionsUpdated;
          unlockedClasses = missionRes.unlockedClasses;
        } catch (err) {
          console.error('Erreur mise à jour missions post-match:', err);
        }
      }

      return {
        elo: eloRes.elo,
        missionsUpdated,
        unlockedClasses,
        persisted: true,
      };
    },
  });
  queueController = createMatchmakingQueueController({
    io,
    registry: socketRegistry,
    queue: matchmakingQueue,
    isPlayerInActiveMatch: (playerId) =>
      matchSocketHandler?.isPlayerInActiveMatch(playerId) ?? false,
    onQueueJoined() {
      matchmakingService?.tryPair();
    },
  });
  matchmakingService = createMatchmakingService({
    queue: matchmakingQueue,
    matchRepository,
    queueController,
    registry: socketRegistry,
    onMatchCreated(event) {
      matchSocketHandler?.registerMatch(event);
    },
  });
  matchmakingService.start();

  server.on('close', () => {
    matchmakingService?.stop();
    matchLoadoutHandler?.cleanup();
    matchSubmissionHandler?.cleanup();
    matchTimerManager?.stopAll();
    matchSocketHandler?.cleanup();
  });

  server.listen(PORT, () => {
    console.log(`Backend opérationnel sur http://localhost:${PORT}`);
    if (isSandboxEnabled()) {
      createSandboxService()
        .reapOrphanContainers()
        .catch((err) => {
          console.error('Erreur reaper conteneurs sandbox:', err.message);
        });
    }
  });
}

export {
  app,
  server,
  io,
  socketRegistry,
  matchmakingQueue,
  matchmakingService,
  matchSocketHandler,
  matchTimerManager,
  matchSubmissionHandler,
  matchLoadoutHandler,
  matchOrchestrator,
  eloPersistenceService,
  missionService,
};
