import { assert, describe, expect, it, vi } from 'vitest'
import { DebugFault } from '../../apps/host/src/simulation/debug/validate.ts'
import {
  EnvironmentFault,
  type EnvironmentHandle,
  type EnvironmentRequest,
} from '../../apps/host/src/simulation/environment/protocol.ts'
import {
  CreateAdmission,
  InstanceReceipts,
  StopReceiptCache,
} from '../../apps/host/src/simulation/environment/receipts.ts'

const projectId = 'project-1'
const target = { instance: 'a', generation: 1 }
const hash = 'sha256:' + '1'.repeat(64)

function ack(requestId: string, revision = 0, throughEntry = 1): EnvironmentRequest<'ack'> {
  const expected = { ...target, branch: 'main', revision, headSeq: 1, headHash: hash }
  return { projectId, requestId, method: 'ack', params: { expected, throughEntry } }
}

function writer(retain = 1) {
  const receipts = new InstanceReceipts(retain)
  const current = ack('initial').params.expected
  const reserve = vi.fn((expected: EnvironmentHandle): undefined => {
    if (expected.revision !== current.revision)
      throw new EnvironmentFault('session', 'STALE_SESSION', '/params/expected', '版本已更新')
    current.revision++
  })
  return { receipts, current, reserve }
}

function fault(code: string, pointer: string) {
  return { diagnostic: { layer: 'session', code, pointer } }
}
const conflict = fault('REQUEST_ID_CONFLICT', '/requestId')
const stale = fault('STALE_SESSION', '/params/expected')
const expired = fault('RECEIPT_EXPIRED', '/params/createSeq')
const missing = fault('INSTANCE_NOT_FOUND', '/params/target')

describe('InstanceReceipts', () => {
  it('同步预留前已登记在途任务，重入和完成后重试均跳过 CAS，回执副本互不影响', async () => {
    const { receipts, current, reserve } = writer()
    const gate = Promise.withResolvers<{ nested: { revision: number } }>()
    const perform = vi.fn(() => gate.promise)
    const retry = () => receipts.run(ack('a'), reserve, perform)
    let joined: ReturnType<typeof retry> | undefined
    const first = receipts.run(
      ack('a'),
      expected => {
        joined = retry()
        return reserve(expected)
      },
      perform,
    )
    expect(current.revision).toBe(1)
    expect(reserve).toHaveBeenCalledWith(ack('a').params.expected)
    expect(perform).toHaveBeenCalledOnce()
    const original = { nested: { revision: 1 } }
    gate.resolve(original)
    const result = await first
    result.nested.revision = 10
    original.nested.revision = 20
    await expect(joined).resolves.toEqual({ nested: { revision: 1 } })
    await expect(retry()).resolves.toEqual({ nested: { revision: 1 } })
    expect(reserve).toHaveBeenCalledOnce()
    expect(perform).toHaveBeenCalledOnce()
  })

  it('同号修改参数、版本或方法均在 CAS 前拒绝，原任务仍可重试', async () => {
    const { receipts, reserve } = writer()
    const gate = Promise.withResolvers<number>()
    const perform = vi.fn(() => gate.promise)
    const request = ack('a')
    const first = receipts.run(request, reserve, perform)
    await expect(receipts.run(ack('a', 0, 2), reserve, perform)).rejects.toMatchObject(conflict)
    gate.resolve(1)
    await expect(first).resolves.toBe(1)
    await expect(receipts.run(ack('a', 1), reserve, perform)).rejects.toMatchObject(conflict)
    const fork = { ...request, method: 'fork' as const, params: { expected: request.params.expected, route: 'b' } }
    await expect(receipts.run(fork, reserve, perform)).rejects.toMatchObject(conflict)
    await expect(receipts.run(request, reserve, perform)).resolves.toBe(1)
    expect(reserve).toHaveBeenCalledOnce()
    expect(perform).toHaveBeenCalledOnce()
  })

  it('只淘汰已完成的回执，淘汰后旧 expected 无法再次执行', async () => {
    const { receipts, reserve, current } = writer()
    const gate = Promise.withResolvers<number>()
    const slow = vi.fn(() => gate.promise)
    const fast = vi.fn(() => 2)
    const first = receipts.run(ack('slow'), reserve, slow)
    await receipts.run(ack('fast', 1), reserve, fast)
    await receipts.run(ack('next', 2), reserve, fast)
    const joined = receipts.run(ack('slow'), reserve, slow)
    gate.resolve(1)
    await expect(Promise.all([first, joined])).resolves.toEqual([1, 1])
    await expect(receipts.run(ack('fast', 1), reserve, fast)).rejects.toMatchObject(stale)
    expect(slow).toHaveBeenCalledOnce()
    expect(fast).toHaveBeenCalledTimes(2)
    expect(current.revision).toBe(3)
  })

  it('执行失败不回退预留版本，失败回执保留诊断且调用方改写不影响重试', async () => {
    const { receipts, current, reserve } = writer()
    const failure = new EnvironmentFault('session', 'WRITE_FAILED', '/params', '写入失败', {
      committedThroughSeq: 7,
      nextCreateSeq: 3,
      releasedThrough: 5,
    })
    const perform = vi.fn(async () => {
      throw failure
    })
    const retry = () => receipts.run(ack('fail'), reserve, perform)
    const error = await retry().catch((reason: unknown) => reason)
    assert.instanceOf(error, EnvironmentFault)
    error.diagnostic.committedThroughSeq = 99
    failure.diagnostic.committedThroughSeq = 88
    await expect(retry()).rejects.toMatchObject({
      diagnostic: {
        code: 'WRITE_FAILED',
        message: '写入失败',
        committedThroughSeq: 7,
        nextCreateSeq: 3,
        releasedThrough: 5,
      },
    })
    expect(reserve).toHaveBeenCalledOnce()
    expect(perform).toHaveBeenCalledOnce()
    await expect(receipts.run(ack('old'), reserve, perform)).rejects.toMatchObject(stale)
    expect(current.revision).toBe(1)
    await expect(receipts.run(ack('new', 1), reserve, () => 2)).resolves.toBe(2)
  })

  it('复用调试操作的失败转为独立的环境回执，只保留环境协议诊断字段', async () => {
    const { receipts, reserve } = writer()
    const failure = new DebugFault('checkpoint', 'SNAPSHOT_BUSY', '/snapshot', '快照正在使用。', {
      retryable: true,
      committedThroughSeq: 0,
      hint: '调试专用提示',
    })
    const perform = vi.fn(() => {
      throw failure
    })
    const retry = () => receipts.run(ack('busy'), reserve, perform).catch((reason: unknown) => reason)
    const diagnostic = {
      layer: 'checkpoint',
      code: 'SNAPSHOT_BUSY',
      pointer: '/snapshot',
      message: '快照正在使用。',
      retryable: true,
      committedThroughSeq: 0,
    }
    const first = await retry()
    assert.instanceOf(first, EnvironmentFault)
    expect(first.diagnostic).toStrictEqual(diagnostic)
    first.diagnostic.retryable = false
    failure.diagnostic.committedThroughSeq = 99
    const replay = await retry()
    assert.instanceOf(replay, EnvironmentFault)
    expect(replay.diagnostic).toStrictEqual(diagnostic)
    expect(perform).toHaveBeenCalledOnce()
  })

  it('销毁后不再回放或接收写入，已登记任务完成也不会重新开放', async () => {
    const { receipts, reserve } = writer()
    const gate = Promise.withResolvers<number>()
    await receipts.run(ack('done'), reserve, () => 1)
    const pending = receipts.run(ack('pending', 1), reserve, () => gate.promise)
    receipts.close()
    await expect(receipts.run(ack('done'), reserve, () => 0)).rejects.toMatchObject(missing)
    gate.resolve(2)
    await expect(pending).resolves.toBe(2)
    await expect(receipts.run(ack('pending', 1), reserve, () => 0)).rejects.toMatchObject(missing)
    await expect(receipts.run(ack('new', 2), reserve, () => 0)).rejects.toMatchObject(missing)
    expect(reserve).toHaveBeenCalledTimes(2)
  })
})

function create(createSeq: number, requestId = 'create-' + createSeq): EnvironmentRequest<'create'> {
  return {
    projectId,
    requestId,
    method: 'create',
    params: {
      createSeq,
      pack: {
        id: 'pack:harbor',
        version: '1.0.0',
        sourceSchemaVersion: 'worldpack-source/v5',
        packHash: hash,
        exportDigest: hash,
        engineDigest: hash,
        plugins: [],
      },
      start: {},
      determinism: {
        clock: { mode: 'virtual', epochUtc: '2030-01-01T00:00:00Z', tickMs: 1 },
        seed: '0000000000002026',
        generator: 'splitmix64/v1',
        profile: 'recorded',
      },
    },
  }
}
function created(instance: string) {
  return { status: { handle: { instance, generation: 1 } } }
}
type Created = ReturnType<typeof created>

describe('CreateAdmission', () => {
  it('重试开局时缺省、空协议和显式默认协议复用同一次开局', async () => {
    const admission = new CreateAdmission<Created>()
    const open = vi.fn(() => created('a'))
    const request = create(1)
    await admission.run(request, open)
    request.params.protocols = {}
    await expect(admission.run(request, open)).resolves.toEqual(created('a'))
    request.params.protocols = { default: 'native_multi' }
    await expect(admission.run(request, open)).resolves.toEqual(created('a'))
    request.params.protocols = { characters: { 'character:other': 'legacy_single' } }
    await expect(admission.run(request, open)).rejects.toMatchObject(fault('REQUEST_ID_CONFLICT', '/params/createSeq'))
    expect(open).toHaveBeenCalledOnce()
  })

  it('缺口不占号，补齐后同步连续登记、并发初始化，逆序完成时 drain 仍等待慢任务', async () => {
    const admission = new CreateAdmission<Created>(1)
    const gate = Promise.withResolvers<Created>()
    const drained = vi.fn()
    let barrier: Promise<void> | undefined
    const open = vi.fn(() => {
      barrier = admission.drain().then(drained)
      return gate.promise
    })
    const second = vi.fn(() => created('b'))
    await expect(admission.run(create(2), second)).rejects.toMatchObject({
      diagnostic: { code: 'CREATE_SEQ_GAP', pointer: '/params/createSeq', nextCreateSeq: 1, retryable: true },
    })
    expect(second).not.toHaveBeenCalled()
    expect(admission.nextCreateSeq).toBe(1)
    const first = admission.run(create(1), open)
    const later = admission.run(create(2), second)
    expect(admission.nextCreateSeq).toBe(3)
    expect(admission.opening).toBe(2)
    await expect(later).resolves.toEqual(created('b'))
    expect(admission.origin('a')).toBeUndefined()
    const joined = admission.run(create(1), open)
    expect(admission.opening).toBe(1)
    expect(drained).not.toHaveBeenCalled()
    gate.resolve(created('a'))
    await expect(Promise.all([first, joined])).resolves.toEqual([created('a'), created('a')])
    await barrier
    expect(drained).toHaveBeenCalledOnce()
    expect(open).toHaveBeenCalledOnce()
    expect(second).toHaveBeenCalledOnce()
    expect(admission.opening).toBe(0)
    await expect(admission.run(create(2), second)).rejects.toMatchObject(expired)
  })

  it('同一请求号换序号、同序号换请求或改参均冲突且不消耗新序号', async () => {
    const admission = new CreateAdmission<Created>()
    const gate = Promise.withResolvers<Created>()
    const open = vi.fn(() => gate.promise)
    const first = admission.run(create(1), open)
    const seqConflict = fault('REQUEST_ID_CONFLICT', '/params/createSeq')
    await expect(admission.run(create(2, 'create-1'), open)).rejects.toMatchObject(conflict)
    await expect(admission.run(create(3, 'create-1'), open)).rejects.toMatchObject(conflict)
    await expect(admission.run(create(1, 'other'), open)).rejects.toMatchObject(seqConflict)
    gate.resolve(created('a'))
    const result = await first
    result.status.handle.instance = 'tampered'
    const altered = create(1)
    altered.params.title = '变更标题'
    await expect(admission.run(altered, open)).rejects.toMatchObject(seqConflict)
    await expect(admission.run(create(1), open)).resolves.toEqual(created('a'))
    expect(open).toHaveBeenCalledOnce()
    expect(admission.nextCreateSeq).toBe(2)
  })

  it('回执淘汰后仍能按活跃来源对账，释放后解除请求号占用，旧序号永不重开', async () => {
    const admission = new CreateAdmission<Created>(1)
    const open = vi.fn(() => created('a'))
    await admission.run(create(1), open)
    await admission.run(create(2), () => created('b'))
    const origin = admission.origin('a')!
    origin.createSeq = 99
    expect(admission.origin('a')).toEqual({ projectId, requestId: 'create-1', createSeq: 1 })
    await expect(admission.run(create(1), open)).rejects.toMatchObject(expired)
    await expect(admission.run(create(3, 'create-1'), open)).rejects.toMatchObject(conflict)
    admission.release('a')
    expect(admission.origin('a')).toBeUndefined()
    await expect(admission.run(create(1), open)).rejects.toMatchObject(expired)
    expect(open).toHaveBeenCalledOnce()
    await expect(admission.run(create(3, 'create-1'), () => created('c'))).resolves.toEqual(created('c'))
  })

  it('先释放再淘汰时，重放只返回原回执，不复活实例；淘汰后仍拒绝旧序', async () => {
    const admission = new CreateAdmission<Created>(1)
    const open = vi.fn(() => created('a'))
    await admission.run(create(1), open)
    admission.release('a')
    admission.release('a')
    await expect(admission.run(create(1), open)).resolves.toEqual(created('a'))
    expect(admission.origin('a')).toBeUndefined()
    await expect(admission.run(create(2, 'create-1'), open)).rejects.toMatchObject(conflict)
    await admission.run(create(2), () => created('b'))
    await expect(admission.run(create(1), open)).rejects.toMatchObject(expired)
    expect(open).toHaveBeenCalledOnce()
  })

  it('初始化失败也占号并保留失败回执，drain 等待结束且不重复抛出', async () => {
    const admission = new CreateAdmission<Created>(1)
    const open = vi.fn(() => {
      throw new Error('open failed')
    })
    const failed = admission.run(create(1), open)
    const barrier = admission.drain()
    await expect(failed).rejects.toThrow('open failed')
    await expect(barrier).resolves.toBeUndefined()
    expect(admission.opening).toBe(0)
    await expect(admission.run(create(1), open)).rejects.toThrow('open failed')
    await admission.run(create(2), () => created('b'))
    await expect(admission.run(create(1), open)).rejects.toMatchObject(expired)
    expect(open).toHaveBeenCalledOnce()
  })
})

describe('StopReceiptCache', () => {
  it('关闭中和移除后按实例与代次共享一次清理，重试拿到独立副本', async () => {
    const cache = new StopReceiptCache<{ cleanup: string[] }>()
    const gate = Promise.withResolvers<{ cleanup: string[] }>()
    const close = vi.fn(() => gate.promise)
    const first = cache.run(target, close)
    const again = cache.run({ ...target }, close)
    const removed = cache.run(target)
    await expect(cache.run({ ...target, generation: 2 })).rejects.toMatchObject(missing)
    await expect(cache.run({ ...target, instance: 'b' })).rejects.toMatchObject(missing)
    gate.resolve({ cleanup: ['ok'] })
    const result = await first
    result.cleanup.push('tampered')
    for (const retry of [again, removed, cache.run(target)]) await expect(retry).resolves.toEqual({ cleanup: ['ok'] })
    expect(close).toHaveBeenCalledOnce()
  })

  it('按完成顺序淘汰终止回执，不挤掉在途关闭，也不误取其他代次', async () => {
    const cache = new StopReceiptCache<number>(1)
    const gate = Promise.withResolvers<number>()
    const slow = cache.run(target, () => gate.promise)
    const next = { ...target, generation: 2 }
    await cache.run(next, () => 2)
    await cache.run({ ...target, instance: 'b' }, () => 3)
    await expect(cache.run(next)).rejects.toMatchObject(missing)
    const joined = cache.run(target)
    gate.resolve(1)
    await expect(Promise.all([slow, joined, cache.run(target)])).resolves.toEqual([1, 1, 1])
    await expect(cache.run({ ...target, instance: 'b' })).rejects.toMatchObject(missing)
  })
})
