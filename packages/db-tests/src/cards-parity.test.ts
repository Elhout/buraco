import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain .mjs script without types
import { SOURCE_DIR, TARGET_DIR, sourceFiles, toDeno } from '../../shared/scripts/sync-cards.mjs'

describe('the card-table Edge Function runs the same rules engine as the app', () => {
  it('supabase/functions/_shared/cards is an exact copy of packages/shared/src/cards (run pnpm cards:sync)', () => {
    const files: string[] = sourceFiles()
    expect(files).toContain('engine.ts')
    expect(fs.readdirSync(TARGET_DIR).sort()).toEqual(files)
    for (const file of files) {
      const expected = toDeno(fs.readFileSync(path.join(SOURCE_DIR, file), 'utf8'))
      expect(fs.readFileSync(path.join(TARGET_DIR, file), 'utf8'), file).toBe(expected)
    }
  })
})
