import { defineConfig, globalIgnores } from 'eslint/config'
import lvceEditor from '@lvce-editor/eslint-config'

export default defineConfig([globalIgnores(['packages/e2e/.tmp/']), ...lvceEditor])
