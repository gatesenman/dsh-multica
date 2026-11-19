import { defineConfig } from 'tsdown'

/**
 * Two entries: the library (`index`) and the `dsh-team` executable (`bin`),
 * the latter referenced through the committed `bin.js` forwarder. Declarations
 * come from `tsc -b` (dts: false), matching every package.
 */
export default defineConfig({
  entry: ['lib/types/index.js', 'lib/types/bin.js'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
})
