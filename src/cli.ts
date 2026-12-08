#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { runCli } from './cli/run.js';

// Load API keys from a local .env file, if there is one (Node built-in, no dotenv).
if (existsSync('.env')) process.loadEnvFile('.env');

process.exitCode = await runCli(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  cwd: process.cwd(),
});
