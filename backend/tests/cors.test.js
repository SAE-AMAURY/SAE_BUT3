import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAllowedOrigins,
  createCorsOptions,
} from '../middleware/corsConfig.js';

describe('Configuration CORS dynamique (MEP v0.1 / #66)', () => {
  describe('parseAllowedOrigins', () => {
    it('retourne null si CORS_ORIGIN est absent, vide ou égal à *', () => {
      assert.equal(parseAllowedOrigins(undefined), null);
      assert.equal(parseAllowedOrigins(''), null);
      assert.equal(parseAllowedOrigins('   '), null);
      assert.equal(parseAllowedOrigins('*'), null);
      assert.equal(parseAllowedOrigins('https://codearena.fr, *'), null);
    });

    it('normalise une origine unique ou une liste séparée par des virgules', () => {
      assert.deepEqual(parseAllowedOrigins('https://codearena.fr/'), [
        'https://codearena.fr',
      ]);
      assert.deepEqual(
        parseAllowedOrigins(
          ' http://localhost:5173/ , https://arena.example.com// '
        ),
        ['http://localhost:5173', 'https://arena.example.com']
      );
    });
  });

  describe('createCorsOptions', () => {
    it('active le mode wildcard en développement si CORS_ORIGIN vaut * ou est vide', () => {
      assert.deepEqual(createCorsOptions(undefined), { origin: '*' });
      assert.deepEqual(createCorsOptions('*'), { origin: '*' });
    });

    it('filtre strictement les origines autorisées en production', () => {
      const options = createCorsOptions(
        'https://codearena.fr/, http://localhost:5173'
      );

      assert.equal(options.credentials, true);
      assert.equal(typeof options.origin, 'function');

      const results = [];
      options.origin(undefined, (err, allowed) =>
        results.push({ err, allowed })
      );
      options.origin('https://codearena.fr', (err, allowed) =>
        results.push({ err, allowed })
      );
      options.origin('http://localhost:5173/', (err, allowed) =>
        results.push({ err, allowed })
      );
      options.origin('https://evil.example.org', (err, allowed) =>
        results.push({ err, allowed })
      );

      assert.deepEqual(results, [
        { err: null, allowed: true },
        { err: null, allowed: true },
        { err: null, allowed: true },
        { err: null, allowed: false },
      ]);
    });
  });
});
