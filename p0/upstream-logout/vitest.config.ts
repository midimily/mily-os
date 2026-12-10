import {defineConfig, mergeConfig} from 'vitest/config'
import base from './vite.config'

// The scratch clone shares only installed dependencies with the clean baseline.
export default defineConfig(async env => mergeConfig(await base(env), {
  server: {fs: {allow: [process.cwd(), process.env.MILY_TEST_BASELINE!]}},
}))
