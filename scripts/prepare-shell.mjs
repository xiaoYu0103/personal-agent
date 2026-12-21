// Production uses the pinned DSH node_modules. Ship the interpreter with dist.
import { build } from 'esbuild'
import { copyFileSync } from 'node:fs'
await build({
  entryPoints: ['src/shell-worker.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: 'dist/shell-worker.mjs',
  legalComments: 'eof',
})
copyFileSync(
  new URL('../../LICENSE', import.meta.resolve('just-bash/browser')),
  'dist/just-bash.LICENSE',
)
