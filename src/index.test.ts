import { expect, test } from 'vitest';
import { VERSION } from './index.js';

test('exports a version string', () => {
  expect(VERSION).toMatch(/^\d+\.\d+\.\d+/);
});
