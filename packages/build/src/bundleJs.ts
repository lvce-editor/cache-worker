// @ts-expect-error @babel/preset-typescript does not provide TypeScript declarations
import pluginTypeScript from '@babel/preset-typescript'
import { babel } from '@rollup/plugin-babel'
import { nodeResolve } from '@rollup/plugin-node-resolve'
import { rollup, type RollupOptions } from 'rollup'

const options: RollupOptions = {
  preserveEntrySignatures: 'strict',
  treeshake: {
    propertyReadSideEffects: false,
  },
  external: [/^electron$/, /^ws$/, /^node:/],
  plugins: [
    babel({
      babelHelpers: 'bundled',
      extensions: ['.js', '.jsx', '.ts', '.tsx'],
      presets: [pluginTypeScript],
    }),
    nodeResolve({
      browser: true,
      extensions: ['.mjs', '.js', '.json', '.node', '.ts'],
    }),
  ],
}

/**
 * Bundles one entry point and returns the ids of all modules whose code ended up in the output.
 */
export const bundleJs = async (input: string, file: string): Promise<readonly string[]> => {
  const bundle = await rollup({
    ...options,
    input,
  })

  try {
    const { output } = await bundle.write({
      file,
      format: 'es',
      freeze: false,
      generatedCode: {
        constBindings: true,
        objectShorthand: true,
      },
    })
    const moduleIds: string[] = []
    for (const item of output) {
      if (item.type === 'chunk') {
        for (const [moduleId, renderedModule] of Object.entries(item.modules)) {
          if (renderedModule.renderedLength > 0) {
            moduleIds.push(moduleId)
          }
        }
      }
    }
    return moduleIds
  } finally {
    await bundle.close()
  }
}
