import { expect, it, vi } from 'vitest'
import { useExplicitSave } from './use-explicit-save.ts'

it('joins a manual write from the shortcut or navigation, exposes rejection, and permits a corrected retry', async () => {
  const blocked = Promise.withResolvers<void>()
  const save = vi.fn().mockReturnValueOnce(blocked.promise).mockResolvedValueOnce(undefined)
  const { submit, pending } = useExplicitSave(save)
  const press = submit()
  expect(save).toHaveBeenCalledTimes(1)
  expect(pending.value).toBe(press)
  expect(submit()).toBe(press)
  blocked.reject(new Error('reader removed'))
  await expect(press).rejects.toThrow('reader removed')
  expect(pending.value).toBeUndefined()
  const retry = submit()
  expect(retry).not.toBe(press)
  await retry
  expect(pending.value).toBeUndefined()
  expect(save).toHaveBeenCalledTimes(2)
})
