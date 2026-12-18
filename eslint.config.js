import { defineConfig, globalIgnores } from 'eslint/config'
import lvceEditor from '@lvce-editor/eslint-config'

export default defineConfig([
  globalIgnores(['packages/e2e/.tmp/']),
  ...lvceEditor,
  {
    // Advisories are published independently of commits, so the bundled dependency audit needs a schedule.
    files: ['.github/workflows/audit.yml'],
    rules: {
      'github-actions/on': 'off',
    },
  },
])
