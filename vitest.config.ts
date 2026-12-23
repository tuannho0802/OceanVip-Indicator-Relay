import { defineConfig } from 'vitest/config'

// Máy CI Windows chậm hơn: test giao diện (jsdom) dễ vượt 5 giây mặc định.
export default defineConfig({
  test: {
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
})
