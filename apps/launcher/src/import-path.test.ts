import { expect, it } from 'vitest'
import { packagePath, unquotePath } from './import-path.ts'

it('accepts quoted Explorer paths and local absolute paths unchanged', () => {
  expect(packagePath(' "D:\\测试 目录\\作品.zip" ')).toBe('D:\\测试 目录\\作品.zip')
  expect(packagePath('C:/games/foo')).toBe('C:/games/foo')
  expect(packagePath('\\\\server\\games\\demo')).toBe('\\\\server\\games\\demo')
  expect(packagePath('/tmp/project')).toBe('/tmp/project')
  expect(unquotePath(' "./local work" ')).toBe('./local work')
})
it('does not resolve a pasted relative path against the launcher directory', () => {
  for (const path of [
    '',
    '  ',
    'demo.zip',
    '../packs',
    'D:relative',
    'https://example.invalid/file.zip',
    'C:\\1\nD:\\2',
  ])
    expect(packagePath(path)).toBe('')
})
