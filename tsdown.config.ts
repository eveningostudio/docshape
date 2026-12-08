import { defineConfig, type UserConfig } from 'tsdown';

const config: UserConfig = defineConfig({
  entry: [
    'src/index.ts',
    'src/anthropic.ts',
    'src/openai.ts',
    'src/testing.ts',
    'src/cli.ts',
  ],
  format: 'esm',
  platform: 'node',
  // package.json has "type": "module", so plain .js files are ESM
  fixedExtension: false,
  dts: true,
  clean: true,
});

export default config;
