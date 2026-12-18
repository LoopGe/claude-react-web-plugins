import { build } from 'esbuild'

await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/service.mjs',
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  sourcemap: false,
  legalComments: 'none',
  // The bundled Lark SDK is CommonJS and uses `require`, `__dirname` and
  // `__filename` at runtime; in an ESM bundle those need real definitions.
  banner: {
    js: [
      "import { createRequire } from 'module';",
      "import { fileURLToPath as __crwFileURLToPath } from 'node:url';",
      "import { dirname as __crwDirname } from 'node:path';",
      'const require = createRequire(import.meta.url);',
      'const __filename = __crwFileURLToPath(import.meta.url);',
      'const __dirname = __crwDirname(__filename);',
    ].join(' '),
  },
})
